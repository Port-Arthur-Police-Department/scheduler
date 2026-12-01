import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Calendar, AlertTriangle, CheckCircle, Edit2, Save, X, Clock, Trash2, UserPlus, Download, Building, MapPin } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { PTOAssignmentDialog } from "./PTOAssignmentDialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePDFExport } from "@/hooks/usePDFExport";
import { OfficerSection } from "./OfficerSection";
import { useScheduleMutations } from "@/hooks/useScheduleMutations";
import { PREDEFINED_POSITIONS, RANK_ORDER } from "@/constants/positions";
import { auditLogger } from "@/lib/auditLogger";
import { useUser } from "@/contexts/UserContext";
import { useWebsiteSettings } from "@/hooks/useWebsiteSettings";
import { Checkbox } from "@/components/ui/checkbox";
import { useEffect } from "react";
import { DEFAULT_LAYOUT_SETTINGS } from "@/constants/pdfLayoutSettings";
import { EmergencyPartnerReassignment } from "./EmergencyPartnerReassignment";
import { PartnershipManager } from "./PartnershipManager";
import { isPPOByRank } from "@/utils/ppoUtils";
import { isSpecialAssignment } from "@/utils/scheduleUtils";
import { sortOfficersByLastName, formatOfficerNameForDropdown } from "@/utils/sortingUtils";
import {
  isShiftUnderstaffed,
  getStaffingDescription,
  getRequirementsSummary,
  getStaffingSeverity,
  formatStaffingCount
} from "@/utils/staffingUtils";
import { SpecialAssignmentWarningDialog } from "./SpecialAssignmentWarningDialog";
import { getPositionsForShift } from "@/utils/positionUtils";

const isBirthdayToday = (birthday: string | null | undefined, date: Date): boolean => {
  if (!birthday) return false;

  try {
    const birthDate = parseISO(birthday);
    const today = date;

    // Compare month and day only
    return birthDate.getMonth() === today.getMonth() &&
      birthDate.getDate() === today.getDate();
  } catch (error) {
    console.error("Error parsing birthday:", birthday, error);
    return false;
  }
};

const isAnniversaryToday = (hireDate: string | null | undefined, date: Date): boolean => {
  if (!hireDate) return false;

  try {
    const anniversaryDate = parseISO(hireDate);
    const today = date;

    // Compare month and day only
    return anniversaryDate.getMonth() === today.getMonth() &&
      anniversaryDate.getDate() === today.getDate();
  } catch (error) {
    console.error("Error parsing hire date:", hireDate, error);
    return false;
  }
};

// Add or update this helper function at the top of DailyScheduleView.tsx
const getWeekOffset = (date: Date, startDate: Date): number => {
  // Calculate the difference in days
  const diffTime = date.getTime() - startDate.getTime();
  const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

  // If date is before start date, return 0 (first week)
  if (diffDays < 0) return 0;

  // Calculate which week of the 4-week cycle (0-indexed)
  const weeksPassed = Math.floor(diffDays / 7);
  const weekOffset = weeksPassed % 4;

  console.log(`📅 Week calculation:`, {
    date: format(date, 'yyyy-MM-dd'),
    startDate: format(startDate, 'yyyy-MM-dd'),
    diffDays,
    weeksPassed,
    weekOffset
  });

  return weekOffset;
};

const calculateYearsOfService = (hireDate: string | null | undefined, date: Date): number => {
  if (!hireDate) return 0;

  try {
    const hireDateObj = parseISO(hireDate);
    const today = date;

    let years = today.getFullYear() - hireDateObj.getFullYear();

    // Adjust if anniversary hasn't occurred yet this year
    if (today.getMonth() < hireDateObj.getMonth() ||
      (today.getMonth() === hireDateObj.getMonth() && today.getDate() < hireDateObj.getDate())) {
      years--;
    }

    return Math.max(0, years);
  } catch (error) {
    console.error("Error calculating years of service:", hireDate, error);
    return 0;
  }
};

interface DailyScheduleViewProps {
  selectedDate: Date;
  filterShiftId?: string;
  isAdminOrSupervisor?: boolean;
  userRole?: 'officer' | 'supervisor' | 'admin';
  userId?: string;
}

export const DailyScheduleView = ({
  selectedDate,
  filterShiftId = "all",
  isAdminOrSupervisor = false,
  userRole = 'officer'
}: DailyScheduleViewProps) => {
  console.log("🔄 DailyScheduleView RENDERED - User Role:", userRole, "Filter Shift:", filterShiftId);
  const queryClient = useQueryClient();
  const { userEmail } = useUser();

  const { data: websiteSettings } = useWebsiteSettings();
  const [editingSchedule, setEditingSchedule] = useState<string | null>(null);
  const [editPosition, setEditPosition] = useState("");
  const [customPosition, setCustomPosition] = useState("");
  const [editingUnitNumber, setEditingUnitNumber] = useState<string | null>(null);
  const [editUnitValue, setEditUnitValue] = useState("");
  const [editingNotes, setEditingNotes] = useState<string | null>(null);
  const [editNotesValue, setEditNotesValue] = useState("");
  const [ptoDialogOpen, setPtoDialogOpen] = useState(false);
  const [selectedOfficer, setSelectedOfficer] = useState<{
    officerId: string;
    name: string;
    scheduleId: string;
    type: "recurring" | "exception";
    existingPTO?: {
      id: string;
      ptoType: string;
      startTime: string;
      endTime: string;
      isFullShift: boolean;
    };
  } | null>(null);
  const [selectedShift, setSelectedShift] = useState<{
    id: string;
    name: string;
    start_time: string;
    end_time: string;
  } | null>(null);
  const [addOfficerDialogOpen, setAddOfficerDialogOpen] = useState(false);
  const [selectedShiftForAdd, setSelectedShiftForAdd] = useState<any>(null);
  const [emergencyReassignment, setEmergencyReassignment] = useState<{ // ADD THIS STATE
    ppoOfficer: any;
    shift: any;
  } | null>(null);
  const { exportToPDF } = usePDFExport();

  // Determine if user can edit based on role
  const canEdit = userRole === 'supervisor' || userRole === 'admin';

  const dateStr = format(selectedDate, "yyyy-MM-dd");
  const dayOfWeek = selectedDate.getDay();

  // Use centralized constants
  const predefinedPositions = PREDEFINED_POSITIONS;

  // Use centralized mutation hook - NOW INCLUDES PARTNERSHIP MUTATION
  const {
    updateScheduleMutation,
    updatePTODetailsMutation,
    removeOfficerMutation,
    addOfficerMutation,
    removePTOMutation,
    updatePartnershipMutation // NEW: Added partnership mutation
  } = useScheduleMutations(dateStr);

  // UPDATED with claude to stop the constant data pulling
  const { data: scheduleData, isLoading, refetch: refetchSchedule } = useQuery({
    queryKey: ["daily-schedule", dateStr, filterShiftId],
    queryFn: () => getScheduleData(selectedDate, filterShiftId),
    staleTime: 5 * 60 * 1000,   // Cache for 5 minutes
    gcTime: 10 * 60 * 1000,     // Garbage collect after 10 minutes
  });

  // FIXED: Updated handlers to work with the new callback signatures
  const handleSavePosition = async (officer: any, position: string) => {
    if (!position) {
      toast.error("Please select or enter a position");
      return;
    }

    updateScheduleMutation.mutate({
      scheduleId: officer.scheduleId,
      type: officer.type,
      positionName: position,
      date: dateStr,
      officerId: officer.officerId,
      shiftTypeId: officer.shift.id,
      currentPosition: officer.position,
      unitNumber: officer.unitNumber,
      notes: officer.notes
    }, {
      onSuccess: () => {
        // Log the position change
        auditLogger.logPositionChange(
          officer.officerId,
          officer.name,
          officer.position, // old position
          position, // new position
          userEmail,
          `Changed position from "${officer.position}" to "${position}" for ${officer.name}`
        );
        // Refresh the schedule
        refetchSchedule();
      }
    });
  };

  const handleSaveUnitNumber = async (officer: any, unitNumber: string) => {
    updateScheduleMutation.mutate({
      scheduleId: officer.scheduleId,
      type: officer.type,
      positionName: officer.position,
      date: dateStr,
      officerId: officer.officerId,
      shiftTypeId: officer.shift.id,
      currentPosition: officer.position,
      unitNumber: unitNumber,
      notes: officer.notes
    }, {
      onSuccess: () => {
        // Log the unit number change
        auditLogger.logUnitNumberChange(
          officer.officerId,
          officer.name,
          officer.unitNumber, // old unit
          unitNumber, // new unit
          userEmail,
          `Changed unit from "${officer.unitNumber || 'None'}" to "${unitNumber}" for ${officer.name}`
        );
        // Refresh the schedule
        refetchSchedule();
      }
    });
  };

  const handleSaveNotes = async (officer: any, notes: string) => {
    updateScheduleMutation.mutate({
      scheduleId: officer.scheduleId,
      type: officer.type,
      positionName: officer.position,
      date: dateStr,
      officerId: officer.officerId,
      shiftTypeId: officer.shift.id,
      currentPosition: officer.position,
      unitNumber: officer.unitNumber,
      notes: notes
    }, {
      onSuccess: () => {
        // Log the notes change
        auditLogger.logNotesChange(
          officer.officerId,
          officer.name,
          userEmail,
          `Updated notes for ${officer.name}`
        );
        // Refresh the schedule
        refetchSchedule();
      }
    });
  };

  // NEW: Handle creating partnerships
  const handleCreatePartnership = (officer: any, partnerOfficerId: string) => {
    console.log("🔄 Creating partnership:", {
      officer: officer.officerId,
      officerName: officer.name,
      officerPosition: officer.position,
      officerIsPPO: isPPOByRank(officer.rank),
      partnerOfficerId: partnerOfficerId,
      scheduleId: officer.scheduleId,
      type: officer.type,
      isEmergency: !!officer.emergencyPartner
    });

    if (!officer?.scheduleId || !officer?.officerId || !partnerOfficerId) {
      toast.error("Invalid data for partnership creation");
      return;
    }

    // Check if this is an emergency partnership (PPO needing partner)
    const isEmergency = officer.isEmergencyPartnership || false;
    const isOfficerPPO = isPPOByRank(officer.rank);

    // Prepare officer data based on partnership type
    let officerData = { ...officer };

    if (isEmergency && isOfficerPPO) {
      // This is a PPO getting an emergency partner
      // The PPO should take the partner's position with "Riding with" prefix
      console.log("🚨 Setting PPO position based on emergency partner");

      // We need to find the partner's data to get their position
      // This will be handled in the mutation by fetching the partner's info
      officerData = {
        ...officer,
        // We'll update these in the mutation after fetching partner data
        needsPositionUpdate: true,
        isEmergencyPartnership: true
      };
    } else if (!isOfficerPPO) {
      // This is a regular officer (trainer) getting a PPO partner
      // The regular officer keeps their position, the PPO will take it
      console.log("👨‍🏫 Regular officer training PPO - preserving position:", officer.position);
      officerData = {
        ...officer,
        isTrainingPPO: true
      };
    }

    updatePartnershipMutation.mutate({
      officer: officerData,
      partnerOfficerId: partnerOfficerId,
      action: 'create',
      isEmergency: isEmergency,
      isOfficerPPO: isOfficerPPO
    }, {
      onSuccess: () => {
        // Log partnership creation
        auditLogger.logPartnershipChange(
          officer.officerId,
          officer.name,
          partnerOfficerId,
          'created',
          userEmail,
          isEmergency
            ? `Created EMERGENCY partnership for PPO ${officer.name}`
            : `Created partnership between ${officer.name} and partner`
        );

        // Show appropriate toast
        if (isEmergency) {
          toast.success(`Emergency partner assigned to PPO ${officer.name}`);
        } else {
          toast.success(`Partnership created successfully`);
        }

        // Refresh the schedule after partnership creation
        refetchSchedule();
      }
    });
  };
  const handleRemovePartnership = (officer: any) => {
    console.log("🔄 Removing partnership:", {
      officer: officer.officerId,
      officerName: officer.name,
      officerData: officer,
      partnerData: officer.partnerData,
      partnerOfficerId: officer.partnerOfficerId,
      suspensionReason: officer.suspensionReason
    });

    if (!officer?.scheduleId || !officer?.officerId) {
      toast.error("Invalid officer data for partnership removal");
      return;
    }

    // Try multiple ways to find the partner officer ID
    let partnerIdToRemove = null;

    // Method 1: Check partnerData first
    if (officer.partnerData?.partnerOfficerId) {
      partnerIdToRemove = officer.partnerData.partnerOfficerId;
      console.log("Found partner ID in partnerData:", partnerIdToRemove);
    }
    // Method 2: Check direct partnerOfficerId field
    else if (officer.partnerOfficerId) {
      partnerIdToRemove = officer.partnerOfficerId;
      console.log("Found partner ID in partnerOfficerId field:", partnerIdToRemove);
    }
    // Method 3: If this is a combined partnership, check the original data
    else if (officer.isCombinedPartnership && officer.originalPartnerOfficerId) {
      partnerIdToRemove = officer.originalPartnerOfficerId;
      console.log("Found partner ID in originalPartnerOfficerId:", partnerIdToRemove);
    }

    if (!partnerIdToRemove) {
      console.error("❌ No partner officer ID found for removal. Officer data:", officer);
      toast.error("Could not find partner information. Please refresh the page and try again.");
      return;
    }

    console.log("✅ Removing partnership with partner ID:", partnerIdToRemove);

    // Determine if this is a special assignment suspension
    const isSpecialAssignmentSuspension = officer.suspensionReason === 'special_assignment';
    const partnerIsPPO = officer.partnerData?.partnerIsPPO || false;

    updatePartnershipMutation.mutate({
      officer: {
        ...officer,
        date: officer.date || dateStr,
        dayOfWeek: officer.dayOfWeek || dayOfWeek,
        scheduleId: officer.scheduleId,
        officerId: officer.officerId,
        type: officer.type,
        shift: officer.shift,
        partnerOfficerId: partnerIdToRemove,
        partnerData: officer.partnerData,
        suspensionReason: officer.suspensionReason
      },
      partnerOfficerId: partnerIdToRemove,
      action: 'remove'
    }, {
      onSuccess: () => {
        console.log("✅ Partnership removal successful");

        // Show appropriate toast message
        if (isSpecialAssignmentSuspension && partnerIsPPO) {
          toast.info(
            `Partnership suspended. ${officer.partnerData?.partnerName} (PPO) now needs an emergency partner.`,
            { duration: 6000 }
          );
        } else if (isSpecialAssignmentSuspension) {
          toast.info(
            `Partnership suspended. ${officer.name} assigned to special duty.`,
            { duration: 4000 }
          );
        }

        // Refresh the schedule after partnership removal
        refetchSchedule();
      },
      onError: (error) => {
        console.error("❌ Partnership removal failed:", error);
        toast.error("Failed to remove partnership");
      }
    });
  };

  // Combined handler that routes to the correct function
  const handlePartnershipChange = async (officer: any, partnerOfficerId?: string) => {
    if (partnerOfficerId) {
      // This is a create operation
      handleCreatePartnership(officer, partnerOfficerId);

      // Log partnership creation
      auditLogger.logPartnershipChange(
        officer.officerId,
        officer.name,
        partnerOfficerId,
        'created',
        userEmail,
        `Created partnership between ${officer.name} and partner`
      );
    } else {
      // This is a remove/suspend operation  
      handleRemovePartnership(officer);

      // Log partnership removal/suspension
      auditLogger.logPartnershipChange(
        officer.officerId,
        officer.name,
        officer.partnerOfficerId,
        'removed',
        userEmail,
        officer.partnerData?.partnerIsPPO
          ? `Suspended partnership - PPO ${officer.partnerData.partnerName} needs emergency partner`
          : `Removed partnership for ${officer.name}`
      );

      // Show a toast to remind about emergency partner for PPO
      if (officer.partnerData?.partnerIsPPO) {
        toast.warning(
          `The PPO ${officer.partnerData.partnerName} now needs an emergency partner. Please assign one immediately.`,
          { duration: 8000 }
        );
      }
    }
  };

  // FIXED: Handlers for PTO
  const handleSavePTOUnitNumber = (ptoRecord: any, unitNumber: string) => {
    updatePTODetailsMutation.mutate({
      ptoId: ptoRecord.id,
      unitNumber: unitNumber,
      notes: ptoRecord.notes
    }, {
      onSuccess: () => {
        // AUDIT LOGGING: Add logging for PTO unit number change
        auditLogger.logUnitNumberChange(
          ptoRecord.officerId,
          ptoRecord.name,
          ptoRecord.unitNumber || 'None',
          unitNumber,
          userEmail,
          `Changed unit number for PTO for ${ptoRecord.name}`
        );
        // Refresh the schedule
        refetchSchedule();
      }
    });
  };

  const handleSavePTONotes = (ptoRecord: any, notes: string) => {
    updatePTODetailsMutation.mutate({
      ptoId: ptoRecord.id,
      unitNumber: ptoRecord.unitNumber,
      notes: notes
    }, {
      onSuccess: () => {
        // AUDIT LOGGING: Add logging for PTO notes change
        auditLogger.logNotesChange(
          ptoRecord.officerId,
          ptoRecord.name,
          userEmail,
          `Updated PTO notes for ${ptoRecord.name}`
        );
        // Refresh the schedule
        refetchSchedule();
      }
    });
  };

  const handleEditPTO = (ptoRecord: any) => {
    if (!canEdit) return;

    setSelectedOfficer({
      officerId: ptoRecord.officerId,
      name: ptoRecord.name, // Ensure name is passed
      scheduleId: ptoRecord.id,
      type: "exception" as const,
      existingPTO: {
        id: ptoRecord.id,
        ptoType: ptoRecord.ptoType,
        startTime: ptoRecord.startTime,
        endTime: ptoRecord.endTime,
        isFullShift: ptoRecord.isFullShift
      }
    });
    setSelectedShift({
      id: ptoRecord.shiftTypeId,
      name: "Unknown Shift",
      start_time: ptoRecord.startTime,
      end_time: ptoRecord.endTime
    });
    setPtoDialogOpen(true);
  };

  const handleAddOfficer = (shiftData: any) => {
    setSelectedShiftForAdd(shiftData.shift); // Pass the entire shift object, not just the ID
    setAddOfficerDialogOpen(true);
  };

  // ADD THIS: Handler for emergency partner reassignment
  const handleEmergencyPartner = (officer: any) => {
    setEmergencyReassignment({
      ppoOfficer: officer,
      shift: officer.shift
    });
  };

  // In DailyScheduleView.tsx, update the handleExportShiftToPDF function:
  const handleExportShiftToPDF = async (shiftData: any) => {
    try {
      toast.info("Generating PDF...");

      // Get layout settings from website settings with fallback
      let layoutSettings = websiteSettings?.pdf_layout_settings;

      // If layoutSettings is undefined or malformed, use defaults
      if (!layoutSettings || typeof layoutSettings !== 'object') {
        console.warn("⚠️ No valid layout settings found, using defaults");
        layoutSettings = DEFAULT_LAYOUT_SETTINGS;
      } else {
        // Ensure all required properties exist
        layoutSettings = {
          ...DEFAULT_LAYOUT_SETTINGS,
          ...layoutSettings,
          fontSizes: {
            ...DEFAULT_LAYOUT_SETTINGS.fontSizes,
            ...(layoutSettings.fontSizes || {})
          },
          sections: {
            ...DEFAULT_LAYOUT_SETTINGS.sections,
            ...(layoutSettings.sections || {})
          },
          tableSettings: {
            ...DEFAULT_LAYOUT_SETTINGS.tableSettings,
            ...(layoutSettings.tableSettings || {})
          },
          colorSettings: {
            ...DEFAULT_LAYOUT_SETTINGS.colorSettings,
            ...(layoutSettings.colorSettings || {})
          }
        };
      }

      const result = await exportToPDF({
        selectedDate: selectedDate,
        shiftName: shiftData.shift.name,
        shiftData: shiftData,
        layoutSettings: layoutSettings
      });

      // FIX THIS PART - Check the result properly
      if (result && result.success === true) {
        toast.success("PDF exported successfully");
      } else {
        console.error("PDF export failed:", result?.error);
        toast.error("Failed to export PDF");
      }
    } catch (error) {
      console.error("PDF Export error:", error);
      toast.error(`Error generating PDF: ${error.message}`);
    }
  };

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Calendar className="h-5 w-5" />
            Daily Schedule
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Skeleton className="h-96 w-full" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Calendar className="h-5 w-5" />
          Schedule for {format(selectedDate, "EEEE, MMMM d, yyyy")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {scheduleData?.map((shiftData) => {
          const isAnyUnderstaffed = isShiftUnderstaffed(
            shiftData.currentSupervisors,
            shiftData.minSupervisors,
            shiftData.currentOfficers,
            shiftData.minOfficers
          );
          const supervisorsUnderstaffed = shiftData.minSupervisors > 0 && shiftData.currentSupervisors < shiftData.minSupervisors;
          const officersUnderstaffed = shiftData.minOfficers > 0 && shiftData.currentOfficers < shiftData.minOfficers;
          const isFullyStaffed = !isAnyUnderstaffed;

          return (
            <div key={shiftData.shift.id} id={`shift-card-${shiftData.shift.id}`} className="border rounded-lg p-4 space-y-4">
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-lg font-semibold">{shiftData.shift.name}</h3>
                  <p className="text-sm text-muted-foreground">
                    {shiftData.shift.start_time} - {shiftData.shift.end_time}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {isAnyUnderstaffed && (
                    <Badge variant="destructive" className="gap-1">
                      <AlertTriangle className="h-3 w-3" />
                      Understaffed
                    </Badge>
                  )}
                  {isFullyStaffed && (
                    <Badge variant="default" className="gap-1 bg-green-600">
                      <CheckCircle className="h-3 w-3" />
                      Fully Staffed
                    </Badge>
                  )}
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleAddOfficer(shiftData)} // Pass shiftData, not just shiftData.shift
                      title="Add Officer"
                    >
                      <UserPlus className="h-4 w-4 mr-1" />
                      Add Officer
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleExportShiftToPDF(shiftData)}
                    title="Export to PDF"
                  >
                    <Download className="h-4 w-4 mr-1" />
                    Export PDF
                  </Button>
                </div>
              </div>

              {/* Supervisor Section */}
              <OfficerSection
                title={`Supervisors (${formatStaffingCount(shiftData.currentSupervisors, shiftData.minSupervisors, '')})`}
                officers={shiftData.supervisors}
                minCount={shiftData.minSupervisors}
                currentCount={shiftData.currentSupervisors}
                isUnderstaffed={supervisorsUnderstaffed}
                canEdit={canEdit}
                onSavePosition={handleSavePosition}
                onSaveUnitNumber={handleSaveUnitNumber}
                onSaveNotes={handleSaveNotes}
                onAssignPTO={(officer) => {
                  setSelectedOfficer({
                    officerId: officer.officerId,
                    name: officer.name,
                    scheduleId: officer.scheduleId,
                    type: officer.type,
                  });
                  setSelectedShift(officer.shift);
                  setPtoDialogOpen(true);
                }}
                onRemoveOfficer={removeOfficerMutation.mutate}
                onPartnershipChange={handlePartnershipChange}
                onEmergencyPartner={handleEmergencyPartner}
                isUpdating={updateScheduleMutation.isPending}
                sectionType="regular"
                colorSettings={websiteSettings?.color_settings}
                showSpecialOccasions={websiteSettings?.show_special_occasions_in_schedule !== false} // ADD THIS
              />

              {/* Officer Section */}
              <OfficerSection
                title={`Officers (${formatStaffingCount(shiftData.currentOfficers, shiftData.minOfficers, '')})`}
                officers={shiftData.officers}
                minCount={shiftData.minOfficers}
                currentCount={shiftData.currentOfficers}
                isUnderstaffed={officersUnderstaffed}
                canEdit={canEdit}
                onSavePosition={handleSavePosition}
                onSaveUnitNumber={handleSaveUnitNumber}
                onSaveNotes={handleSaveNotes}
                onAssignPTO={(officer) => {
                  setSelectedOfficer({
                    officerId: officer.officerId,
                    name: officer.name,
                    scheduleId: officer.scheduleId,
                    type: officer.type,
                  });
                  setSelectedShift(officer.shift);
                  setPtoDialogOpen(true);
                }}
                onRemoveOfficer={removeOfficerMutation.mutate}
                onPartnershipChange={handlePartnershipChange}
                onEmergencyPartner={handleEmergencyPartner}
                isUpdating={updateScheduleMutation.isPending}
                sectionType="regular"
                colorSettings={websiteSettings?.color_settings}
                showSpecialOccasions={websiteSettings?.show_special_occasions_in_schedule !== false} // ADD THIS
              />

              {/* Suspended Partnerships Section */}
              {shiftData.suspendedPartnershipOfficers && shiftData.suspendedPartnershipOfficers.length > 0 && (
                <OfficerSection
                  title="Partnerships (Suspended)"
                  officers={shiftData.suspendedPartnershipOfficers}
                  minCount={0}
                  currentCount={shiftData.suspendedPartnershipOfficers.length}
                  isUnderstaffed={false}
                  canEdit={canEdit}
                  onSavePosition={handleSavePosition}
                  onSaveUnitNumber={handleSaveUnitNumber}
                  onSaveNotes={handleSaveNotes}
                  onAssignPTO={(officer) => {
                    setSelectedOfficer({
                      officerId: officer.officerId,
                      name: officer.name,
                      scheduleId: officer.scheduleId,
                      type: officer.type,
                    });
                    setSelectedShift(officer.shift);
                    setPtoDialogOpen(true);
                  }}
                  onRemoveOfficer={removeOfficerMutation.mutate}
                  onPartnershipChange={handlePartnershipChange}
                  onEmergencyPartner={handleEmergencyPartner}
                  isUpdating={updateScheduleMutation.isPending}
                  sectionType="suspendedPartnership"
                  colorSettings={websiteSettings?.color_settings}
                  showSpecialOccasions={websiteSettings?.show_special_occasions_in_schedule !== false}
                />
              )}

              {/* Special Assignment Section */}
              {shiftData.specialAssignmentOfficers && shiftData.specialAssignmentOfficers.length > 0 && (
                <OfficerSection
                  title="Special Assignments"
                  officers={shiftData.specialAssignmentOfficers}
                  minCount={0}
                  currentCount={shiftData.specialAssignmentOfficers.length}
                  isUnderstaffed={false}
                  canEdit={canEdit}
                  onSavePosition={handleSavePosition}
                  onSaveUnitNumber={handleSaveUnitNumber}
                  onSaveNotes={handleSaveNotes}
                  onAssignPTO={(officer) => {
                    setSelectedOfficer({
                      officerId: officer.officerId,
                      name: officer.name,
                      scheduleId: officer.scheduleId,
                      type: officer.type,
                    });
                    setSelectedShift(officer.shift);
                    setPtoDialogOpen(true);
                  }}
                  onRemoveOfficer={removeOfficerMutation.mutate}
                  onPartnershipChange={handlePartnershipChange}
                  onEmergencyPartner={handleEmergencyPartner}
                  isUpdating={updateScheduleMutation.isPending}
                  sectionType="special"
                  colorSettings={websiteSettings?.color_settings}
                  showSpecialOccasions={websiteSettings?.show_special_occasions_in_schedule !== false}
                />
              )}

              {/* PTO Section */}
              {shiftData.ptoRecords && shiftData.ptoRecords.length > 0 && (
                <OfficerSection
                  title="Time Off"
                  ptoRecords={shiftData.ptoRecords}
                  canEdit={canEdit}
                  onSaveUnitNumber={handleSavePTOUnitNumber}
                  onSaveNotes={handleSavePTONotes}
                  onEditPTO={handleEditPTO}
                  onRemovePTO={removePTOMutation.mutate}
                  isUpdating={updatePTODetailsMutation.isPending}
                  sectionType="pto"
                  colorSettings={websiteSettings?.color_settings}
                  showSpecialOccasions={websiteSettings?.show_special_occasions_in_schedule !== false} // ADD THIS LINE
                />
              )}
            </div>
          );
        })}

        {scheduleData?.length === 0 && (
          <div className="text-center py-8 text-muted-foreground">
            No schedule data available for {format(selectedDate, "EEEE, MMMM d, yyyy")}
          </div>
        )}
      </CardContent>

      {/* PTO Assignment Dialog */}
      {selectedOfficer && selectedShift && (
        <PTOAssignmentDialog
          open={ptoDialogOpen}
          onOpenChange={setPtoDialogOpen}
          officer={selectedOfficer}
          shift={selectedShift}
          date={dateStr}
          onSuccess={() => {
            // Refresh schedule after PTO assignment
            refetchSchedule();
          }}
        />
      )}

      {/* Add Emergency Partner Reassignment Dialog */}
      {emergencyReassignment && ( // ADD THIS DIALOG
        <EmergencyPartnerReassignment
          ppoOfficer={emergencyReassignment.ppoOfficer}
          date={dateStr}
          shift={emergencyReassignment.shift}
          open={!!emergencyReassignment}
          onOpenChange={(open) => !open && setEmergencyReassignment(null)}
        />
      )}

      {/* Add Officer Dialog */}
      <Dialog open={addOfficerDialogOpen} onOpenChange={setAddOfficerDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Officer to Schedule</DialogTitle>
            <DialogDescription>
              Add an officer to the {selectedShiftForAdd?.name} shift for {format(selectedDate, "EEEE, MMMM d, yyyy")}
            </DialogDescription>
          </DialogHeader>
          <AddOfficerForm
            shiftId={selectedShiftForAdd?.id}
            shift={selectedShiftForAdd} // Pass the entire shift object
            date={dateStr}
            onSuccess={() => {
              setAddOfficerDialogOpen(false);
              setSelectedShiftForAdd(null);
            }}
            onCancel={() => {
              setAddOfficerDialogOpen(false);
              setSelectedShiftForAdd(null);
            }}
            refetchSchedule={refetchSchedule} // ADD THIS LINE - CRITICAL FOR AUTO-REFRESH
          />
        </DialogContent>
      </Dialog>
    </Card>
  );
};

// Add Officer Form Component - NOW PROPERLY SEPARATED WITH PARTIAL SHIFT SUPPORT
const AddOfficerForm = ({ shiftId, date, onSuccess, onCancel, shift, refetchSchedule }: any) => {
  const [selectedOfficerId, setSelectedOfficerId] = useState("");
  const [position, setPosition] = useState("");
  const [unitNumber, setUnitNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [customPosition, setCustomPosition] = useState("");
  const [isPartialShift, setIsPartialShift] = useState(false);
  const [customStartTime, setCustomStartTime] = useState("");
  const [customEndTime, setCustomEndTime] = useState("");

  const predefinedPositions = PREDEFINED_POSITIONS;

  // Set default times when shift is selected
  useEffect(() => {
    if (shift) {
      setCustomStartTime(shift.start_time);
      setCustomEndTime(shift.end_time);
    }
  }, [shift]);

  const { data: officers, isLoading } = useQuery({
    queryKey: ["available-officers", shiftId, date],
    queryFn: async () => {
      // Get all profiles
      const { data: profiles, error } = await supabase
        .from("profiles")
        .select("id, full_name, badge_number, rank")
        .order("full_name");

      if (error) throw error;
      return profiles;
    },
    staleTime: 30 * 60 * 1000,   // 30 minutes - shift types rarely change
    gcTime: 60 * 60 * 1000,
  });


  // Helper function to check if a shift crosses midnight
  const doesShiftCrossMidnight = (startTime: string, endTime: string): boolean => {
    const [startHour] = startTime.split(":").map(Number);
    const [endHour] = endTime.split(":").map(Number);
    return endHour < startHour;
  };

  // Helper to format shift display with next day indicator
  const formatShiftDisplay = (startTime: string, endTime: string): string => {
    const crossesMidnight = doesShiftCrossMidnight(startTime, endTime);
    if (crossesMidnight) {
      return `${startTime} - ${endTime} (next day)`;
    }
    return `${startTime} - ${endTime}`;
  };

  // Helper function to calculate hours correctly (handles midnight crossing)
  const calculateHours = (start: string, end: string) => {
    const [startHour, startMin] = start.split(":").map(Number);
    const [endHour, endMin] = end.split(":").map(Number);

    // Convert to minutes from start of day
    const startMinutes = startHour * 60 + startMin;
    let endMinutes = endHour * 60 + endMin;

    // If end time is less than start time, it crosses midnight (add 24 hours)
    if (endMinutes < startMinutes) {
      endMinutes += 24 * 60; // Add 24 hours in minutes
    }

    return (endMinutes - startMinutes) / 60;
  };

  const addOfficerMutation = useMutation({
    mutationFn: async () => {
      const finalPosition = position === "Other (Custom)" ? customPosition : position;

      if (!finalPosition) {
        throw new Error("Please select or enter a position");
      }

      // Validate custom times if partial shift
      if (isPartialShift) {
        if (!customStartTime || !customEndTime) {
          throw new Error("Please enter both start and end times for partial shift");
        }

        // Check if shift crosses midnight
        const shiftCrossesMidnight = doesShiftCrossMidnight(shift.start_time, shift.end_time);
        const customCrossesMidnight = doesShiftCrossMidnight(customStartTime, customEndTime);

        // For shifts that don't cross midnight, end must be after start
        if (!shiftCrossesMidnight && !customCrossesMidnight && customStartTime >= customEndTime) {
          throw new Error("End time must be after start time");
        }

        // If original shift crosses midnight but custom doesn't, warn but allow
        if (shiftCrossesMidnight && !customCrossesMidnight) {
          console.log("⚠️ Original shift crosses midnight but custom times don't");
        }
      }

      // Check if officer already has a schedule exception for this date and shift
      const { data: existingExceptions, error: checkError } = await supabase
        .from("schedule_exceptions")
        .select("id")
        .eq("officer_id", selectedOfficerId)
        .eq("date", date)
        .eq("shift_type_id", shiftId);

      if (checkError) throw checkError;

      if (existingExceptions && existingExceptions.length > 0) {
        throw new Error("Officer already has a schedule for this date and shift");
      }

      // Calculate hours worked
      const startTime = isPartialShift ? customStartTime : shift.start_time;
      const endTime = isPartialShift ? customEndTime : shift.end_time;
      const hoursWorked = calculateHours(startTime, endTime);

      // Create schedule exception with custom times
      const { data, error } = await supabase
        .from("schedule_exceptions")
        .insert({
          officer_id: selectedOfficerId,
          date: date,
          shift_type_id: shiftId,
          position_name: finalPosition,
          unit_number: unitNumber,
          notes: notes || `${isPartialShift ? 'Partial' : 'Full'} overtime shift`,
          is_off: false,
          is_extra_shift: true,
          schedule_type: "exception",
          custom_start_time: isPartialShift ? customStartTime : null,
          custom_end_time: isPartialShift ? customEndTime : null,
          is_partial_shift: isPartialShift,
          hours_worked: hoursWorked
        })
        .select()
        .single();

      if (error) throw error;

      // Log to audit
      const { data: { user: currentUser } } = await supabase.auth.getUser();
      if (currentUser) {
        await supabase.from('audit_logs').insert({
          user_email: currentUser.email,
          action_type: 'extra_shift_created',
          table_name: 'schedule_exceptions',
          description: `Added ${isPartialShift ? 'partial' : 'full'} extra shift (${hoursWorked} hours)`
        });
      }

      return data;
    },
    onSuccess: () => {
      toast.success("Officer added to schedule successfully");

      // Call the refetch function to update the UI immediately
      if (refetchSchedule) {
        refetchSchedule();
      }

      onSuccess();
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to add officer to schedule");
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOfficerId) {
      toast.error("Please select an officer");
      return;
    }
    addOfficerMutation.mutate();
  };

  // Generate time options for dropdown
  const generateTimeOptions = () => {
    const options = [];
    for (let hour = 0; hour < 24; hour++) {
      for (let minute of ["00", "30"]) {
        const time = `${hour.toString().padStart(2, '0')}:${minute}`;
        options.push(time);
      }
    }
    return options;
  };

  const timeOptions = generateTimeOptions();

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="officer">Select Officer</Label>
        <Select value={selectedOfficerId} onValueChange={setSelectedOfficerId}>
          <SelectTrigger>
            <SelectValue placeholder="Choose an officer" />
          </SelectTrigger>
          <SelectContent>
            {sortOfficersByLastName(officers || []).map((officer) => (
              <SelectItem key={officer.id} value={officer.id}>
                {formatOfficerNameForDropdown(officer.full_name, officer.badge_number, officer.rank)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="position">Position</Label>
        <Select value={position} onValueChange={setPosition}>
          <SelectTrigger>
            <SelectValue placeholder="Select position" />
          </SelectTrigger>
          <SelectContent>
            {getPositionsForShift(shift?.name).map((pos) => ( // CHANGE THIS LINE
              <SelectItem key={pos} value={pos}>
                {pos}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {position === "Other (Custom)" && (
          <Input
            placeholder="Enter custom position"
            value={customPosition}
            onChange={(e) => setCustomPosition(e.target.value)}
            className="mt-2"
          />
        )}
      </div>

      {/* Shift Hours Selection */}
      <div className="space-y-2">
        <Label>Shift Hours</Label>
        <div className="space-y-3">
          {/* Full Shift Option */}
          <div className="flex items-center space-x-2">
            <Checkbox
              id="fullShift"
              checked={!isPartialShift}
              onCheckedChange={(checked) => {
                if (checked) {
                  setIsPartialShift(false);
                }
              }}
            />
            <Label htmlFor="fullShift" className="cursor-pointer">
              Full Shift {formatShiftDisplay(shift?.start_time || '??:??', shift?.end_time || '??:??')}
            </Label>
          </div>

          {/* Partial Shift Option */}
          <div className="flex items-center space-x-2">
            <Checkbox
              id="partialShift"
              checked={isPartialShift}
              onCheckedChange={(checked) => {
                setIsPartialShift(checked === true);
              }}
            />
            <Label htmlFor="partialShift" className="cursor-pointer">
              Partial/Custom Hours
            </Label>
          </div>

          {/* Warning for midnight-crossing shifts */}
          {isPartialShift && shift && doesShiftCrossMidnight(shift.start_time, shift.end_time) && (
            <div className="text-sm text-amber-600 bg-amber-50 p-2 rounded border border-amber-200 ml-6">
              ⚠️ This shift crosses midnight. For partial shifts, ensure your end time is correct.
              Example: Working 21:30 - 02:30 should be entered as 21:30 - 02:30 (it will calculate as 5 hours).
            </div>
          )}

          {isPartialShift && (
            <div className="grid grid-cols-2 gap-4 ml-6">
              <div className="space-y-2">
                <Label>Start Time</Label>
                <Select value={customStartTime} onValueChange={setCustomStartTime}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-[200px]">
                    {timeOptions.map((time) => (
                      <SelectItem key={time} value={time}>
                        {time}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>End Time</Label>
                <Select value={customEndTime} onValueChange={setCustomEndTime}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-[200px]">
                    {timeOptions.map((time) => (
                      <SelectItem key={time} value={time}>
                        {time}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {/* Display calculated hours */}
          {isPartialShift && customStartTime && customEndTime && (
            <div className="text-sm text-muted-foreground ml-6">
              Shift Duration: {calculateHours(customStartTime, customEndTime).toFixed(1)} hours
            </div>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="unitNumber">Unit Number (Optional)</Label>
        <Input
          id="unitNumber"
          placeholder="Enter unit number"
          value={unitNumber}
          onChange={(e) => setUnitNumber(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="notes">Notes (Optional)</Label>
        <Input
          id="notes"
          placeholder="Enter notes (e.g., reason for overtime)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>

      <div className="flex justify-end gap-2 pt-4">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={addOfficerMutation.isPending}>
          {addOfficerMutation.isPending ? "Adding..." : "Add Officer"}
        </Button>
      </div>
    </form>
  );
};

// Export the data fetching logic for use in Dashboard
export const getScheduleData = async (selectedDate: Date, filterShiftId: string = "all") => {
  const dateStr = format(selectedDate, "yyyy-MM-dd");
  const dayOfWeek = selectedDate.getDay();

  console.log("🔄 getScheduleData called for:", { dateStr, filterShiftId });

  // Function to sort supervisors by rank ONLY
  const sortSupervisorsByRank = (supervisors: any[]) => {
    return supervisors.sort((a, b) => {
      const rankA = a.rank || 'Officer';
      const rankB = b.rank || 'Officer';
      return (RANK_ORDER[rankA as keyof typeof RANK_ORDER] || 99) - (RANK_ORDER[rankB as keyof typeof RANK_ORDER] || 99);
    });
  };

  // Function to check if officer is a supervisor by rank
  const isSupervisorByRank = (rank: string | undefined | null) => {
    if (!rank) return false;
    const rankLower = rank.toLowerCase();
    return (
      rankLower.includes('sergeant') ||
      rankLower.includes('lieutenant') ||
      rankLower.includes('captain') ||
      rankLower.includes('chief') ||
      rankLower.includes('commander') ||
      rankLower.includes('supervisor')
    );
  };

  // Get all shift types
  const { data: shiftTypes, error: shiftError } = await supabase
    .from("shift_types")
    .select("*")
    .order("start_time");
  if (shiftError) throw shiftError;

  // Get minimum staffing
  let { data: minimumStaffing, error: minError } = await supabase
    .from("minimum_staffing")
    .select("minimum_officers, minimum_supervisors, shift_type_id")
    .eq("day_of_week", dayOfWeek);
  if (minError) {
    console.error("Minimum staffing error:", minError);
    // Use empty array as fallback - components will handle no rules gracefully
    minimumStaffing = [];
  }

  // Get default assignments for all officers for this date
  const { data: allDefaultAssignments, error: defaultAssignmentsError } = await supabase
    .from("officer_default_assignments")
    .select("*")
    .or(`end_date.is.null,end_date.gte.${dateStr}`)
    .lte("start_date", dateStr);

  if (defaultAssignmentsError) {
    console.error("Default assignments error:", defaultAssignmentsError);
  }

  // Helper function to get default assignment for an officer
  const getDefaultAssignment = (officerId: string) => {
    if (!allDefaultAssignments) return null;

    const currentDate = parseISO(dateStr);

    return allDefaultAssignments.find(da =>
      da.officer_id === officerId &&
      parseISO(da.start_date) <= currentDate &&
      (!da.end_date || parseISO(da.end_date) >= currentDate)
    );
  };

  // Get recurring schedules for this day of week that are active on the selected date
  const { data: recurringData, error: recurringError } = await supabase
    .from("recurring_schedules")
    .select(`
      *,
      profiles:profiles!recurring_schedules_officer_id_fkey (
        id, 
        full_name, 
        badge_number, 
        rank,
        birthday,
        hire_date 
      ),
      shift_types (
        id, 
        name, 
        start_time, 
        end_time
      )
    `)
    .eq("day_of_week", dayOfWeek)
    .lte("start_date", dateStr)
    .or(`end_date.is.null,end_date.gte.${dateStr}`);

  if (recurringError) {
    console.error("Recurring schedules error:", recurringError);
    throw recurringError;
  }

  // Get schedule exceptions for this specific date
  const { data: exceptionsData, error: exceptionsError } = await supabase
    .from("schedule_exceptions")
    .select("*")
    .eq("date", dateStr);

  if (exceptionsError) {
    console.error("Schedule exceptions error:", exceptionsError);
    throw exceptionsError;
  }

  // Get officer profiles separately - UPDATED TO INCLUDE BIRTHDAY AND HIRE_DATE
  const officerIds = [...new Set(exceptionsData?.map(e => e.officer_id).filter(Boolean))];
  let officerProfiles = [];

  if (officerIds.length > 0) {
    const { data: profilesData, error: profilesError } = await supabase
      .from("profiles")
      .select("id, full_name, badge_number, rank, birthday, hire_date") // ADDED birthday and hire_date
      .in("id", officerIds);

    if (profilesError) {
      console.error("❌ Profiles error:", profilesError);
    } else {
      officerProfiles = profilesData || [];
    }
  }

  // Create a map of all officer profiles for easy lookup
  const allOfficerProfilesMap = new Map();

  // Add profiles from recurring data
  recurringData?.forEach(r => {
    if (r.profiles) {
      allOfficerProfilesMap.set(r.officer_id, r.profiles);
    }
  });

  // Add profiles from officerProfiles (exceptions)
  officerProfiles?.forEach(p => {
    allOfficerProfilesMap.set(p.id, p);
  });

  // Function to get profile by officer ID
  const getOfficerProfile = (officerId: string) => {
    return allOfficerProfilesMap.get(officerId);
  };

  // Get shift types for exceptions separately
  const shiftTypeIds = [...new Set(exceptionsData?.map(e => e.shift_type_id).filter(Boolean))];
  let exceptionShiftTypes = [];

  if (shiftTypeIds.length > 0) {
    const { data: shiftTypesData, error: shiftTypesError } = await supabase
      .from("shift_types")
      .select("id, name, start_time, end_time")
      .in("id", shiftTypeIds);

    if (shiftTypesError) {
      console.error("❌ Shift types error:", shiftTypesError);
    } else {
      exceptionShiftTypes = shiftTypesData || [];
    }
  }

  // Combine the data manually
  const combinedExceptions = exceptionsData?.map(exception => ({
    ...exception,
    profiles: officerProfiles.find(p => p.id === exception.officer_id),
    shift_types: exceptionShiftTypes.find(s => s.id === exception.shift_type_id)
  })) || [];

  // Separate PTO exceptions from regular exceptions
  const ptoExceptions = combinedExceptions?.filter(e => e.is_off) || [];
  const workingExceptions = combinedExceptions?.filter(e => !e.is_off) || [];

  console.log("📊 DEBUG: Data counts", {
    recurring: recurringData?.length,
    workingExceptions: workingExceptions.length,
    ptoExceptions: ptoExceptions.length,
    defaultAssignments: allDefaultAssignments?.length
  });

  // Build schedule by shift
  const scheduleByShift = shiftTypes?.map((shift) => {
    const minStaff = minimumStaffing?.find(m => m.shift_type_id === shift.id);

    // Get ALL officers for this shift, avoiding duplicates
    const allOfficersMap = new Map();

    // Process recurring officers for this shift
    recurringData
      ?.filter(r => r.shift_types?.id === shift.id)
      .forEach(r => {
        const currentDate = parseISO(dateStr);
        const scheduleStartDate = parseISO(r.start_date);
        const scheduleEndDate = r.end_date ? parseISO(r.end_date) : null;

        if (currentDate < scheduleStartDate) return;
        if (scheduleEndDate && currentDate > scheduleEndDate) return;

        // Calculate current week offset (0,1,2,3)
        const weekOffset = getWeekOffset(currentDate, scheduleStartDate);

        // CRITICAL: Handle NULL as "every week"
        let shouldInclude = false;

        if (r.week_offset === null || r.week_offset === undefined) {
          // NULL means every week - ALWAYS include
          shouldInclude = true;
          console.log(`✅ Including ${r.profiles?.full_name}: NULL week_offset (every week)`);
        } else if (r.week_offset === weekOffset) {
          // Specific week match - include
          shouldInclude = true;
          console.log(`✅ Including ${r.profiles?.full_name}: Week offset match. Schedule week: ${r.week_offset}, Current week: ${weekOffset}`);
        } else {
          // Specific week mismatch - skip
          shouldInclude = false;
          console.log(`❌ Skipping ${r.profiles?.full_name}: Week offset mismatch. Schedule week: ${r.week_offset}, Current week: ${weekOffset}`);
        }

        if (!shouldInclude) return;

        // Continue with existing officer creation logic...
        const officerKey = `${r.officer_id}-${shift.id}`;

        // PTO check
        const ptoException = ptoExceptions?.find(e =>
          e.officer_id === r.officer_id &&
          e.shift_type_id === shift.id &&
          e.date === dateStr
        );

        const workingException = workingExceptions?.find(e =>
          e.officer_id === r.officer_id && e.shift_type_id === shift.id
        );

        const defaultAssignment = getDefaultAssignment(r.officer_id);

        const officerRank = workingException?.profiles?.rank || r.profiles?.rank;
        const isProbationary = officerRank?.toLowerCase() === 'probationary';

        let customTime = undefined;
        if (ptoException?.custom_start_time && ptoException?.custom_end_time) {
          const shiftStart = shift.start_time;
          const shiftEnd = shift.end_time;
          const ptoStart = ptoException.custom_start_time;
          const ptoEnd = ptoException.custom_end_time;

          if (ptoStart === shiftStart && ptoEnd !== shiftEnd) {
            customTime = `Working: ${ptoEnd} - ${shiftEnd}`;
          } else if (ptoStart !== shiftStart && ptoEnd === shiftEnd) {
            customTime = `Working: ${shiftStart} - ${ptoStart}`;
          } else if (ptoStart !== shiftStart && ptoEnd !== shiftEnd) {
            customTime = `Working: ${shiftStart}-${ptoStart} & ${ptoEnd}-${shiftEnd}`;
          } else {
            customTime = `Working: Check PTO`;
          }
        } else if (workingException?.custom_start_time && workingException?.custom_end_time) {
          customTime = `${workingException.custom_start_time} - ${workingException.custom_end_time}`;
        }

        // Create officer data based on whether there's a working exception
        const finalData = workingException ? {
          scheduleId: workingException.id,
          officerId: r.officer_id,
          name: workingException.profiles?.full_name || r.profiles?.full_name || "Unknown",
          badge: workingException.profiles?.badge_number || r.profiles?.badge_number,
          rank: officerRank,
          isPPO: isProbationary,
          position: workingException.position_name || r.position_name || defaultAssignment?.position_name,
          unitNumber: workingException.unit_number || r.unit_number || defaultAssignment?.unit_number,
          notes: workingException.notes,
          type: "recurring" as const,
          originalScheduleId: r.id,
          customTime: customTime,
          hasPTO: !!ptoException,
          ptoData: ptoException ? {
            id: ptoException.id,
            ptoType: ptoException.reason,
            startTime: ptoException.custom_start_time || shift.start_time,
            endTime: ptoException.custom_end_time || shift.end_time,
            isFullShift: !ptoException.custom_start_time && !ptoException.custom_end_time
          } : undefined,
          isPartnership: workingException.is_partnership || r.is_partnership,
          partnerOfficerId: workingException.partner_officer_id || r.partner_officer_id,
          partnershipSuspended: workingException.partnership_suspended || false,
          shift: shift,
          isExtraShift: false,
          date: dateStr,
          dayOfWeek: dayOfWeek,
          birthday: workingException.profiles?.birthday || r.profiles?.birthday,
          hire_date: workingException.profiles?.hire_date || r.profiles?.hire_date,
          isBirthdayToday: workingException.profiles?.birthday
            ? isBirthdayToday(workingException.profiles.birthday, selectedDate)
            : r.profiles?.birthday
              ? isBirthdayToday(r.profiles.birthday, selectedDate)
              : false,
          isAnniversaryToday: workingException.profiles?.hire_date
            ? isAnniversaryToday(workingException.profiles.hire_date, selectedDate)
            : r.profiles?.hire_date
              ? isAnniversaryToday(r.profiles.hire_date, selectedDate)
              : false,
          yearsOfService: workingException.profiles?.hire_date
            ? calculateYearsOfService(workingException.profiles.hire_date, selectedDate)
            : r.profiles?.hire_date
              ? calculateYearsOfService(r.profiles.hire_date, selectedDate)
              : 0
        } : {
          scheduleId: r.id,
          officerId: r.officer_id,
          name: r.profiles?.full_name || "Unknown",
          badge: r.profiles?.badge_number,
          rank: officerRank,
          isPPO: isProbationary,
          position: r.position_name || defaultAssignment?.position_name,
          unitNumber: r.unit_number || defaultAssignment?.unit_number,
          notes: null,
          type: "recurring" as const,
          originalScheduleId: r.id,
          customTime: customTime,
          hasPTO: !!ptoException,
          ptoData: ptoException ? {
            id: ptoException.id,
            ptoType: ptoException.reason,
            startTime: ptoException.custom_start_time || shift.start_time,
            endTime: ptoException.custom_end_time || shift.end_time,
            isFullShift: !ptoException.custom_start_time && !ptoException.custom_end_time
          } : undefined,
          isPartnership: r.is_partnership,
          partnerOfficerId: r.partner_officer_id,
          partnershipSuspended: r.partnership_suspended || false,
          shift: shift,
          isExtraShift: false,
          date: dateStr,
          dayOfWeek: dayOfWeek,
          birthday: r.profiles?.birthday,
          hire_date: r.profiles?.hire_date,
          isBirthdayToday: r.profiles?.birthday
            ? isBirthdayToday(r.profiles.birthday, selectedDate)
            : false,
          isAnniversaryToday: r.profiles?.hire_date
            ? isAnniversaryToday(r.profiles.hire_date, selectedDate)
            : false,
          yearsOfService: r.profiles?.hire_date
            ? calculateYearsOfService(r.profiles.hire_date, selectedDate)
            : 0
        };

        allOfficersMap.set(officerKey, finalData);
      });

    // Process additional officers from working exceptions
    workingExceptions
      ?.filter(e => e.shift_type_id === shift.id)
      .forEach(e => {
        const officerKey = `${e.officer_id}-${shift.id}`;

        if (allOfficersMap.has(officerKey)) {
          console.log("🔄 Skipping duplicate officer (already in recurring):", e.profiles?.full_name);
          return;
        }

        const isRegularRecurring = recurringData?.some(r =>
          r.officer_id === e.officer_id &&
          r.shift_types?.id === shift.id &&
          r.day_of_week === dayOfWeek
        );

        const ptoException = ptoExceptions?.find(p =>
          p.officer_id === e.officer_id && p.shift_type_id === shift.id
        );

        const officerRank = e.profiles?.rank;
        const isProbationary = officerRank?.toLowerCase() === 'probationary';

        const defaultAssignment = getDefaultAssignment(e.officer_id);

        let customTime = undefined;
        if (ptoException?.custom_start_time && ptoException?.custom_end_time) {
          const shiftStart = shift.start_time;
          const shiftEnd = shift.end_time;
          const ptoStart = ptoException.custom_start_time;
          const ptoEnd = ptoException.custom_end_time;

          if (ptoStart === shiftStart && ptoEnd !== shiftEnd) {
            customTime = `Working: ${ptoEnd} - ${shiftEnd}`;
          } else if (ptoStart !== shiftStart && ptoEnd === shiftEnd) {
            customTime = `Working: ${shiftStart} - ${ptoStart}`;
          } else if (ptoStart !== shiftStart && ptoEnd !== shiftEnd) {
            customTime = `Working: ${shiftStart}-${ptoStart} & ${ptoEnd}-${shiftEnd}`;
          } else {
            customTime = `Working: Check PTO`;
          }
        } else if (e.custom_start_time && e.custom_end_time) {
          customTime = `${e.custom_start_time} - ${e.custom_end_time}`;
        }

        // REPLACE this block starting at line 751:
        const officerData = {
          scheduleId: e.id,
          officerId: e.officer_id,
          name: e.profiles?.full_name || "Unknown",
          badge: e.profiles?.badge_number,
          rank: officerRank,
          isPPO: isProbationary,
          position: e.position_name || defaultAssignment?.position_name,
          unitNumber: e.unit_number || defaultAssignment?.unit_number,
          notes: e.notes,
          type: isRegularRecurring ? "recurring" : "exception" as const,
          originalScheduleId: null,
          customTime: customTime,
          hasPTO: !!ptoException,
          ptoData: ptoException ? {
            id: ptoException.id,
            ptoType: ptoException.reason,
            startTime: ptoException.custom_start_time || shift.start_time,
            endTime: ptoException.custom_end_time || shift.end_time,
            isFullShift: !ptoException.custom_start_time && !ptoException.custom_end_time
          } : undefined,
          isPartnership: e.is_partnership,
          partnerOfficerId: e.partner_officer_id,
          partnershipSuspended: e.partnership_suspended || false,
          shift: shift,
          isExtraShift: !isRegularRecurring,
          // Add for emergency partner functionality
          date: dateStr,
          dayOfWeek: dayOfWeek,
          // ADD THESE LINES FOR PARTIAL SHIFT SUPPORT:
          custom_start_time: e.custom_start_time,
          custom_end_time: e.custom_end_time,
          hours_worked: e.hours_worked,
          is_partial_shift: e.is_partial_shift,
          // 🎂🎖️ ADD BIRTHDAY/ANNIVERSARY FIELDS HERE:
          birthday: e.profiles?.birthday,
          hire_date: e.profiles?.hire_date,
          isBirthdayToday: e.profiles?.birthday
            ? isBirthdayToday(e.profiles.birthday, selectedDate)
            : false,
          isAnniversaryToday: e.profiles?.hire_date
            ? isAnniversaryToday(e.profiles.hire_date, selectedDate)
            : false,
          yearsOfService: e.profiles?.hire_date
            ? calculateYearsOfService(e.profiles.hire_date, selectedDate)
            : 0
        };

        allOfficersMap.set(officerKey, officerData);
      });

    const allOfficers = Array.from(allOfficersMap.values());

    // Process partnerships with proper handling
    const processedOfficers = [];
    const processedOfficerIds = new Set();
    const partnershipMap = new Map();

    // First pass: Build partnership map
    for (const officer of allOfficers) {
      if (officer.isPartnership && officer.partnerOfficerId) {
        const partnerOfficer = allOfficers.find(o => o.officerId === officer.partnerOfficerId);

        if (partnerOfficer) {
          partnershipMap.set(officer.officerId, officer.partnerOfficerId);
          partnershipMap.set(officer.partnerOfficerId, officer.officerId);
        }
      }
    }

    // Second pass: Process ALL officers
    for (const officer of allOfficers) {
      // Skip if already processed
      if (processedOfficerIds.has(officer.officerId)) {
        continue;
      }

      const partnerOfficerId = partnershipMap.get(officer.officerId);

      // Check if this is a valid reciprocal partnership
      if (partnerOfficerId && partnershipMap.get(partnerOfficerId) === officer.officerId) {
        const partnerOfficer = allOfficers.find(o => o.officerId === partnerOfficerId);

        if (partnerOfficer) {
          // Mark BOTH officers as processed immediately
          processedOfficerIds.add(officer.officerId);
          processedOfficerIds.add(partnerOfficer.officerId);

          // Check if either officer is on full-day PTO
          const officerOnPTO = officer.hasPTO && officer.ptoData?.isFullShift;
          const partnerOnPTO = partnerOfficer.hasPTO && partnerOfficer.ptoData?.isFullShift;

          // NEW: Check if either officer has a special assignment position (using imported function)
          const officerHasSpecialAssignment = isSpecialAssignment(officer.position);
          const partnerHasSpecialAssignment = isSpecialAssignment(partnerOfficer.position);

          // Handle PTO cases (existing logic)
          if (officerOnPTO && partnerOnPTO) {
            // Both on PTO - don't add to processedOfficers (they'll be in PTO section)
            continue;
          } else if (officerOnPTO || partnerOnPTO) {
            // One on PTO, one working
            const workingOfficer = officerOnPTO ? partnerOfficer : officer;
            const ptoOfficer = officerOnPTO ? officer : partnerOfficer;

            const isWorkingOfficerPPO = isPPOByRank(workingOfficer.rank);
            const isPtoOfficerPPO = isPPOByRank(ptoOfficer.rank);

            console.log("🔍 Partnership Suspension Check (PTO):", {
              workingOfficer: workingOfficer.name,
              workingIsPPO: isWorkingOfficerPPO,
              ptoOfficer: ptoOfficer.name,
              ptoIsPPO: isPtoOfficerPPO
            });

            if (isWorkingOfficerPPO) {
              // Working officer is a PPO - needs emergency partner button
              console.log(`⚠️ PPO ${workingOfficer.name} needs emergency partner (${ptoOfficer.name} on PTO)`);
              const suspendedOfficer = {
                ...workingOfficer,
                isPartnership: true,
                partnerOfficerId: ptoOfficer.officerId,
                partnershipSuspended: true,
                partnershipSuspensionReason: `${ptoOfficer.name} on PTO`,
                partnerData: {
                  partnerOfficerId: ptoOfficer.officerId,
                  partnerName: ptoOfficer.name,
                  partnerBadge: ptoOfficer.badge,
                  partnerRank: ptoOfficer.rank,
                  partnerIsPPO: isPtoOfficerPPO
                },
                hasPTO: false,
                ptoData: undefined,
                _suspendedPartnership: true,
                _processed: true
              };

              processedOfficers.push(suspendedOfficer);
            } else if (isPtoOfficerPPO) {
              // Working officer is regular, PPO is on PTO
              console.log(`✅ Regular officer ${workingOfficer.name} returns to regular list (PPO ${ptoOfficer.name} on PTO)`);
              processedOfficers.push({
                ...workingOfficer,
                isPartnership: false,
                partnerOfficerId: null,
                partnershipSuspended: false,
                partnerData: undefined,
                _suspendedPartnership: false,
                _processed: true
              });
            } else {
              // Both are regular officers, one on PTO
              console.log(`✅ Regular officer ${workingOfficer.name} returns to regular list (regular partner on PTO)`);
              processedOfficers.push({
                ...workingOfficer,
                isPartnership: false,
                partnerOfficerId: null,
                partnershipSuspended: false,
                partnerData: undefined,
                _suspendedPartnership: false,
                _processed: true
              });
            }
          }
          // NEW: Handle Special Assignment cases (exactly like PTO case)
          else if (officerHasSpecialAssignment || partnerHasSpecialAssignment) {
            // One on special assignment, one working regular
            const workingOfficer = officerHasSpecialAssignment ? partnerOfficer : officer;
            const specialAssignmentOfficer = officerHasSpecialAssignment ? officer : partnerOfficer;

            const isWorkingOfficerPPO = isPPOByRank(workingOfficer.rank);
            const isSpecialAssignmentOfficerPPO = isPPOByRank(specialAssignmentOfficer.rank);

            console.log("🔍 Partnership Suspension Check (Special Assignment):", {
              workingOfficer: workingOfficer.name,
              workingIsPPO: isWorkingOfficerPPO,
              specialAssignmentOfficer: specialAssignmentOfficer.name,
              specialAssignmentIsPPO: isSpecialAssignmentOfficerPPO,
              specialAssignmentPosition: specialAssignmentOfficer.position
            });

            // ALWAYS add the special assignment officer to processedOfficers
            // They will be picked up by the specialAssignmentOfficers filter
            const specialAssignmentProcessed = {
              ...specialAssignmentOfficer,
              // Clear partnership flags so they don't get picked up elsewhere
              isPartnership: false,
              partnerOfficerId: null,
              partnershipSuspended: false,
              partnerData: undefined,
              _processed: true
            };
            processedOfficers.push(specialAssignmentProcessed);
            console.log(`✅ Added special assignment officer to list: ${specialAssignmentOfficer.name} with position ${specialAssignmentOfficer.position}`);

            if (isWorkingOfficerPPO) {
              // Working officer is a PPO - needs emergency partner button
              console.log(`⚠️ PPO ${workingOfficer.name} needs emergency partner (${specialAssignmentOfficer.name} on Special Assignment)`);

              // Add the suspended PPO (will go to Partnerships Suspended section)
              const suspendedOfficer = {
                ...workingOfficer,
                isPartnership: true,
                partnerOfficerId: specialAssignmentOfficer.officerId,
                partnershipSuspended: true,
                partnershipSuspensionReason: `${specialAssignmentOfficer.name} on Special Assignment`,
                partnerData: {
                  partnerOfficerId: specialAssignmentOfficer.officerId,
                  partnerName: specialAssignmentOfficer.name,
                  partnerBadge: specialAssignmentOfficer.badge,
                  partnerRank: specialAssignmentOfficer.rank,
                  partnerIsPPO: isSpecialAssignmentOfficerPPO
                },
                hasPTO: false,
                ptoData: undefined,
                _suspendedPartnership: true,
                _processed: true
              };
              processedOfficers.push(suspendedOfficer);

            } else if (isSpecialAssignmentOfficerPPO) {
              // Working officer is regular, PPO is on special assignment
              console.log(`✅ Regular officer ${workingOfficer.name} returns to regular list (PPO ${specialAssignmentOfficer.name} on Special Assignment)`);
              processedOfficers.push({
                ...workingOfficer,
                isPartnership: false,
                partnerOfficerId: null,
                partnershipSuspended: false,
                partnerData: undefined,
                _suspendedPartnership: false,
                _processed: true
              });
            } else {
              // Both are regular officers, one on special assignment
              console.log(`✅ Regular officer ${workingOfficer.name} returns to regular list (regular partner on Special Assignment)`);
              processedOfficers.push({
                ...workingOfficer,
                isPartnership: false,
                partnerOfficerId: null,
                partnershipSuspended: false,
                partnerData: undefined,
                _suspendedPartnership: false,
                _processed: true
              });
            }
          }
          else {
            // Normal active partnership - combine them
            console.log(`🤝 Active partnership: ${officer.name} + ${partnerOfficer.name}`);

            // Determine primary officer (regular officers should be primary)
            let primaryOfficer = officer;
            let secondaryOfficer = partnerOfficer;

            if (isPPOByRank(officer.rank) && !isPPOByRank(partnerOfficer.rank)) {
              // Officer is PPO, partner is regular - make regular officer primary
              primaryOfficer = partnerOfficer;
              secondaryOfficer = officer;
            } else if (isPPOByRank(partnerOfficer.rank) && !isPPOByRank(officer.rank)) {
              // Partner is PPO, officer is regular - already correct
            } else {
              // Both same type, sort by name for consistency
              primaryOfficer = officer.name.localeCompare(partnerOfficer.name) < 0 ? officer : partnerOfficer;
              secondaryOfficer = officer.name.localeCompare(partnerOfficer.name) < 0 ? partnerOfficer : officer;
            }

            const combinedOfficer = {
              ...primaryOfficer,
              isCombinedPartnership: true,
              partnerData: {
                partnerOfficerId: secondaryOfficer.officerId,
                partnerName: secondaryOfficer.name,
                partnerBadge: secondaryOfficer.badge,
                partnerRank: secondaryOfficer.rank,
                partnerIsPPO: isPPOByRank(secondaryOfficer.rank),
                partnerPosition: secondaryOfficer.position,
                partnerUnitNumber: secondaryOfficer.unitNumber,
                partnerScheduleId: secondaryOfficer.scheduleId,
                partnerType: secondaryOfficer.type
              },
              partnerOfficerId: secondaryOfficer.officerId,
              originalPartnerOfficerId: secondaryOfficer.officerId,
              position: primaryOfficer.position || secondaryOfficer.position,
              unitNumber: primaryOfficer.unitNumber || secondaryOfficer.unitNumber,
              notes: primaryOfficer.notes || secondaryOfficer.notes ?
                `${primaryOfficer.notes || ''}${primaryOfficer.notes && secondaryOfficer.notes ? ' / ' : ''}${secondaryOfficer.notes || ''}`.trim()
                : null,
              isPartnership: true,
              partnershipSuspended: false,
              hasPTO: false,
              ptoData: undefined,
              _suspendedPartnership: false,
              _processed: true
            };

            console.log(`✅ Combined partnership created: ${combinedOfficer.name} + ${combinedOfficer.partnerData.partnerName}`);
            processedOfficers.push(combinedOfficer);
          }
        } else {
          // Partner not found - treat as regular officer
          processedOfficers.push({
            ...officer,
            isPartnership: false,
            partnerOfficerId: null,
            partnershipSuspended: false
          });
          processedOfficerIds.add(officer.officerId);
        }
      } else {
        // No valid partnership - process as individual officer
        // Check if officer is on full-day PTO
        if (officer.hasPTO && officer.ptoData?.isFullShift) {
          // Don't add to processedOfficers - they'll appear in PTO section
          processedOfficerIds.add(officer.officerId);
        } else {
          // Regular officer (no partnership or invalid partnership)
          const finalOfficer = { ...officer };
          // Clear any orphaned partnership flags
          if (finalOfficer.isPartnership && !finalOfficer.partnerOfficerId) {
            finalOfficer.isPartnership = false;
            finalOfficer.partnershipSuspended = false;
          }
          processedOfficers.push(finalOfficer);
          processedOfficerIds.add(officer.officerId);
        }
      }
    }

    // FIXED: FIRST: Get all officers with full day PTO for the PTO section
    // REPLACE this block starting at line 810:
    const shiftPTORecords = ptoExceptions?.filter(e =>
      e.shift_type_id === shift.id
    ).map(e => {
      // Get the officer's profile
      const profile = getOfficerProfile(e.officer_id);

      return {
        id: e.id,
        officerId: e.officer_id,
        name: profile?.full_name || "Unknown",
        badge: profile?.badge_number,
        rank: profile?.rank,
        ptoType: e.reason || "PTO",
        startTime: e.custom_start_time || shift.start_time,
        endTime: e.custom_end_time || shift.end_time,
        isFullShift: !e.custom_start_time && !e.custom_end_time,
        shiftTypeId: shift.id,
        unitNumber: e.unit_number,
        notes: e.notes,
        // 🎂🎖️ FIXED: Properly add birthday/anniversary fields for PTO records - ADD RAW DATE FIELDS
        birthday: profile?.birthday,  // ADD THIS LINE - CRITICAL FOR PDF EXPORT
        hire_date: profile?.hire_date, // ADD THIS LINE - CRITICAL FOR PDF EXPORT
        isBirthdayToday: profile?.birthday
          ? isBirthdayToday(profile.birthday, selectedDate)
          : false,
        isAnniversaryToday: profile?.hire_date
          ? isAnniversaryToday(profile.hire_date, selectedDate)
          : false,
        yearsOfService: profile?.hire_date
          ? calculateYearsOfService(profile.hire_date, selectedDate)
          : 0
      };
    }) || [];

    // Function to check if officer is in a partnership
    const isInPartnership = (officer: any) => {
      return officer.isPartnership;
    };

    // Function to check if partnership is active (not suspended)
    const isActivePartnership = (officer: any) => {
      return officer.isPartnership && !officer.partnershipSuspended;
    };

    // Function to check if position is "Riding with partner" or similar
    const isRidingWithPartnerPosition = (position: string | undefined | null): boolean => {
      if (!position) return false;
      const positionLower = position.toLowerCase();
      return (
        positionLower.includes('riding with') ||
        positionLower.includes('riding partner') ||
        positionLower.includes('emergency partner') ||
        positionLower === 'other'
      );
    };

    // Helper to check if position is a district/beat/patrol assignment
    const isDistrictAssignment = (position: string | undefined | null): boolean => {
      if (!position) return false;
      const positionLower = position.toLowerCase();
      return (
        positionLower.includes('district') ||
        positionLower.includes('beat') ||
        positionLower.includes('patrol') ||
        positionLower.includes('city-wide') ||
        positionLower.includes('citywide') ||
        positionLower.match(/^\d+/) !== null
      );
    };

    // SECOND: Identify special assignment officers (including those whose partnerships were just suspended)
    const specialAssignmentOfficers = processedOfficers.filter(officer => {
      // Use the imported function to check if this is a special assignment
      const hasSpecialAssignment = isSpecialAssignment(officer.position);

      // Include if they have a special assignment, regardless of partnership status
      // The partnership processing above has already cleared their partnership flags
      if (hasSpecialAssignment) {
        console.log(`📋 Including in special assignments: ${officer.name}`, {
          position: officer.position,
          isPartnership: officer.isPartnership,
          partnershipSuspended: officer.partnershipSuspended,
          hasPartnerData: !!officer.partnerData
        });
        return true;
      }

      return false;
    }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    // THIRD: Identify supervisors (excluding those with special assignments, partnerships, or assigned to district/beat/patrol positions)
    const supervisors = sortSupervisorsByRank(
      processedOfficers.filter(o => {
        // Skip special assignment officers
        const position = o.position?.toLowerCase() || '';
        const isSpecialAssignment = position.includes('other') ||
          (o.position && !PREDEFINED_POSITIONS.includes(o.position));
        if (isSpecialAssignment) return false;

        // Skip officers in ANY partnership
        if (isInPartnership(o)) return false;

        // Check by position OR by rank
        const hasSupervisorPosition = position.includes('supervisor');
        const hasSupervisorRank = isSupervisorByRank(o.rank);

        if (!hasSupervisorPosition && !hasSupervisorRank) return false;

        // If they have supervisor rank/position, but are assigned to a district/beat/patrol position, count as officer instead of supervisor
        if (isDistrictAssignment(o.position)) return false;

        return true;
      })
    );

    // FOURTH: Regular officers (everyone else who's not in the above categories, PLUS supervisors assigned to district/beat/patrol positions)
    const regularOfficers = processedOfficers.filter(o => {
      // Skip officers with full day PTO
      if (o.hasPTO && o.ptoData?.isFullShift) return false;

      // Skip special assignment officers (EXCEPT "Riding with partner" positions)
      const position = o.position?.toLowerCase() || '';
      const isSpecialAssignment = (position.includes('other') && !isRidingWithPartnerPosition(o.position)) ||
        (o.position && !PREDEFINED_POSITIONS.includes(o.position) && !isRidingWithPartnerPosition(o.position));
      if (isSpecialAssignment) return false;

      // If they are a supervisor assigned to a district/beat/patrol position, INCLUDE them in regular officers!
      const hasSupervisorPosition = position.includes('supervisor');
      const hasSupervisorRank = isSupervisorByRank(o.rank);
      const isSupervisorAssignedToDistrict = (hasSupervisorPosition || hasSupervisorRank) && isDistrictAssignment(o.position);

      if (isSupervisorAssignedToDistrict) {
        return true;
      }

      // Skip other supervisors
      if (hasSupervisorPosition || hasSupervisorRank) return false;

      // CRITICAL FIX: Include active partnerships in regular officers
      // Only exclude suspended partnerships
      if (o.partnershipSuspended) {
        console.log(`❌ Excluding from regular officers (suspended partnership): ${o.name}`);
        return false;
      }

      return true;
    }).sort((a, b) => {
      // Function to normalize position for sorting
      const normalizePosition = (position: string) => {
        if (!position) return { sortKey: '9999', display: position };

        const positionLower = position.toLowerCase();

        // City-Wide should be first
        if (positionLower.includes('city-wide') || positionLower.includes('citywide')) {
          return { sortKey: '0000', display: position };
        }

        // Extract numbers from position
        const numbers = position.match(/\d+/g) || [];

        if (numbers.length === 0) {
          // No numbers found - use position string for sorting
          return { sortKey: '9999' + positionLower, display: position };
        }

        // Create a sortable key from numbers
        // For single districts: pad to 4 digits (e.g., 1 -> 0001)
        // For combined districts: pad each and separate (e.g., 1/2 -> 0001.0002)
        const paddedNumbers = numbers.map(num =>
          num.padStart(4, '0')
        ).join('.');

        return { sortKey: paddedNumbers, display: position };
      };

      const aNorm = normalizePosition(a.position);
      const bNorm = normalizePosition(b.position);

      // Compare the sort keys
      const keyComparison = aNorm.sortKey.localeCompare(bNorm.sortKey);
      if (keyComparison !== 0) {
        return keyComparison;
      }

      // If sort keys are the same, fall back to alphabetical by position
      return (a.position || '').localeCompare(b.position || '');
    });

    // FIFTH: Suspended partnerships - PPOs whose trainers are on special assignment or PTO
    const suspendedPartnershipOfficers = processedOfficers.filter(o => {
      const shouldBeSuspended = o.partnershipSuspended === true || o.needsEmergencyPartner === true;

      if (shouldBeSuspended) {
        console.log(`✅ Adding to suspended partnerships: ${o.name}`, {
          reason: o.partnershipSuspensionReason || 'Trainer on special assignment',
          needsEmergencyPartner: o.needsEmergencyPartner
        });
      }

      return shouldBeSuspended;
    });

    // Calculate staffing counts (exclude PPOs from officer count)
    const countedSupervisors = supervisors.filter(supervisor => {
      const hasFullDayPTO = supervisor.hasPTO && supervisor.ptoData?.isFullShift;
      return !hasFullDayPTO;
    });

    const countedOfficers = regularOfficers.filter(officer => {
      const isPPO = officer.isPPO;
      const hasFullDayPTO = officer.hasPTO && officer.ptoData?.isFullShift;
      return !isPPO && !hasFullDayPTO;
    });

    console.log(`📊 Staffing counts for ${shift.name}:`, {
      totalSupervisors: supervisors.length,
      countedSupervisors: countedSupervisors.length,
      totalOfficers: regularOfficers.length,
      countedOfficers: countedOfficers.length,
      ppos: regularOfficers.filter(o => o.isPPO).length,
      fullDayPTOs: shiftPTORecords.filter(p => p.isFullShift).length,
      // activePartnerships: 0, // Hardcode 0 since we're not tracking this
      suspendedPartnerships: suspendedPartnershipOfficers.length,
      specialAssignments: specialAssignmentOfficers.length
    });

    return {
      shift,
      minSupervisors: minStaff?.minimum_supervisors || 0,  // Changed from 1 to 0
      minOfficers: minStaff?.minimum_officers || 0,       // Changed from 0 to explicit 0
      currentSupervisors: countedSupervisors.length,
      currentOfficers: countedOfficers.length,
      supervisors,
      officers: regularOfficers,
      suspendedPartnershipOfficers,
      specialAssignmentOfficers,
      ptoRecords: shiftPTORecords,
    };
  });

  // Filter by shift if needed
  let filteredSchedule = scheduleByShift;
  if (filterShiftId && filterShiftId !== "all") {
    filteredSchedule = scheduleByShift?.filter(
      shiftData => shiftData.shift.id === filterShiftId
    ) || [];

    console.log("🎯 Filtered schedule:", {
      beforeFilter: scheduleByShift?.length,
      afterFilter: filteredSchedule?.length,
      filterShiftId
    });
  }

  return filteredSchedule;
};
