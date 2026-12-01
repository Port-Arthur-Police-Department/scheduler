// src/components/schedule/ShiftBiddingWeeklyView.tsx
import React, { useState, useMemo } from "react";
import { useShiftBiddingRounds, useBiddingQueue, useShiftBiddingMutations, useShiftTypeAllowedPositions, useAllAllowedPositions } from "@/hooks/useShiftBidding";
import { useUserRole } from "@/hooks/useUserRole";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Calendar, Clock, CheckCircle2, Shield, ChevronLeft, ChevronRight, CalendarDays, User, Layers } from "lucide-react";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { format, addDays, startOfWeek, isSameDay, parseISO, eachDayOfInterval } from "date-fns";
import { supabase } from "@/integrations/supabase/client";

interface ShiftBiddingWeeklyViewProps {
  currentOfficerId?: string;
  officerDivision?: string | null;
  onOpenMonthlyCalendar?: (shiftTypeId: string, dateStr: string) => void;
}

const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const ShiftBiddingWeeklyView: React.FC<ShiftBiddingWeeklyViewProps> = ({ currentOfficerId, officerDivision, onOpenMonthlyCalendar }) => {
  const { data: rounds = [], isLoading: roundsLoading } = useShiftBiddingRounds();
  const { isAdminOrSupervisor } = useUserRole(currentOfficerId);

  // Find active round
  const { data: activeRound } = useQuery({
    queryKey: ["active_round_for_weekly_bidding", currentOfficerId, officerDivision],
    queryFn: async () => {
      if (!currentOfficerId || rounds.length === 0) return null;
      const activeRounds = rounds.filter(r => r.status === 'active');
      if (activeRounds.length === 0) return null;

      // 1. Check queue membership
      const { data: queueItems } = await supabase
        .from("shift_bidding_queue")
        .select("*, shift_bidding_rounds(*)")
        .eq("officer_id", currentOfficerId)
        .in("round_id", activeRounds.map(r => r.id));

      if (queueItems && queueItems.length > 0) {
        const priorityItem = queueItems.find(q => q.status === 'active' || q.status === 'pending');
        if (priorityItem?.shift_bidding_rounds) return priorityItem.shift_bidding_rounds;
        const anyItem = queueItems.find(q => q.shift_bidding_rounds);
        if (anyItem?.shift_bidding_rounds) return anyItem.shift_bidding_rounds;
      }

      // 2. Division match
      const matchingRound = activeRounds.find(r => r.division === officerDivision);
      if (matchingRound) return matchingRound;

      return activeRounds[0];
    },
    enabled: !!currentOfficerId && rounds.length > 0,
  });

  const { data: queue = [], isLoading: queueLoading } = useBiddingQueue(activeRound?.id);
  const { data: allAllowedPositions = [] } = useAllAllowedPositions();
  const { submitSelection } = useShiftBiddingMutations();

  // Shift types
  const { data: shiftTypes = [] } = useQuery({
    queryKey: ["shift_types_for_bidding_weekly"],
    queryFn: async () => {
      const { data, error } = await supabase.from("shift_types").select("*").order("name");
      if (error) throw error;
      return data;
    },
  });

  const officerIds = useMemo(() => queue.map(q => q.officer_id), [queue]);

  const { data: timeOffRequests = [] } = useQuery({
    queryKey: ["bidding_queue_time_off_requests", officerIds],
    queryFn: async () => {
      if (officerIds.length === 0) return [];
      const { data, error } = await supabase
        .from("time_off_requests")
        .select("*")
        .in("officer_id", officerIds)
        .order("start_date", { ascending: true });

      if (error) throw error;
      return data || [];
    },
    enabled: officerIds.length > 0,
  });

  // Selection form state for officer
  const [selectedShiftTypeId, setSelectedShiftTypeId] = useState<string>("");
  const [selectedPosition, setSelectedPosition] = useState<string>("");
  const [requestPtoDays, setRequestPtoDays] = useState<boolean>(false);
  // Block 1 (4 days)
  const [ptoStartDate1, setPtoStartDate1] = useState<string>("");
  const [ptoEndDate1, setPtoEndDate1] = useState<string>("");
  // Block 2 (4 days)
  const [ptoStartDate2, setPtoStartDate2] = useState<string>("");
  const [ptoEndDate2, setPtoEndDate2] = useState<string>("");

  // Supervisor override form state
  const [overrideOfficerId, setOverrideOfficerId] = useState<string>("");
  const [overrideShiftTypeId, setOverrideShiftTypeId] = useState<string>("");
  const [overridePosition, setOverridePosition] = useState<string>("");

  const { data: allowedPositions = [] } = useShiftTypeAllowedPositions(selectedShiftTypeId);
  const { data: overrideAllowedPositions = [] } = useShiftTypeAllowedPositions(overrideShiftTypeId);

  const myQueueItem = queue.find(q => q.officer_id === currentOfficerId);
  const officerRank = myQueueItem?.profiles?.rank || "";
  const officerRankLower = officerRank.toLowerCase();

  // Initialize from myQueueItem if previously selected (e.g. vacation denial re-pick)
  React.useEffect(() => {
    if (myQueueItem) {
      if (myQueueItem.selected_shift_type_id && !selectedShiftTypeId) {
        setSelectedShiftTypeId(myQueueItem.selected_shift_type_id);
      }
      if (myQueueItem.selected_position_name && !selectedPosition) {
        setSelectedPosition(myQueueItem.selected_position_name);
      }
      if (myQueueItem.selected_shift_type_id && !requestPtoDays) {
        setRequestPtoDays(true);
      }
    }
  }, [myQueueItem?.selected_shift_type_id, myQueueItem?.selected_position_name]);

  const filteredAllowedPositions = allowedPositions.filter(ap => {
    const isClaimedByOther = queue.some(
      q => q.selected_shift_type_id === selectedShiftTypeId &&
           q.selected_position_name === ap.position_name &&
           q.officer_id !== currentOfficerId
    );
    if (isClaimedByOther) return false;
    if (!ap.allowed_rank || ap.allowed_rank === 'Any' || ap.allowed_rank === '') return true;
    return officerRankLower.includes(ap.allowed_rank.toLowerCase());
  });

  const isMyTurn = myQueueItem?.status === 'active';
  const isCompleted = myQueueItem?.status === 'completed';
  const currentlyActiveQueueItem = queue.find(q => q.status === 'active');
  const activeOfficerName = currentlyActiveQueueItem?.profiles?.full_name || "Another officer";

  const selectedOverrideQueueItem = queue.find(q => q.officer_id === (overrideOfficerId || currentlyActiveQueueItem?.officer_id)) || currentlyActiveQueueItem;
  const overrideRank = selectedOverrideQueueItem?.profiles?.rank || "";
  const overrideRankLower = overrideRank.toLowerCase();

  const filteredOverrideAllowedPositions = overrideAllowedPositions.filter(ap => {
    const isClaimedByOther = queue.some(
      q => q.selected_shift_type_id === overrideShiftTypeId &&
           q.selected_position_name === ap.position_name &&
           q.officer_id !== selectedOverrideQueueItem?.officer_id
    );
    if (isClaimedByOther) return false;
    if (!ap.allowed_rank || ap.allowed_rank === 'Any' || ap.allowed_rank === '') return true;
    return overrideRankLower.includes(ap.allowed_rank.toLowerCase());
  });

  const handleSubmitSelection = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRound || !myQueueItem) return;
    if (!selectedShiftTypeId) {
      toast.error("Please select a shift type");
      return;
    }
    if (!selectedPosition) {
      toast.error("Please select a position");
      return;
    }
    if (requestPtoDays && ((!ptoStartDate1 || !ptoEndDate1) && (!ptoStartDate2 || !ptoEndDate2))) {
      toast.error("Please provide at least one 4-day PTO work week block");
      return;
    }

    const nextTurnIndex = myQueueItem.turn_index + 1;

    submitSelection.mutate({
      roundId: activeRound.id,
      queueItemId: myQueueItem.id,
      shiftTypeId: selectedShiftTypeId,
      positionName: selectedPosition,
      nextTurnIndex,
      requestPtoDays,
      ptoStartDate1,
      ptoEndDate1,
      ptoStartDate2,
      ptoEndDate2,
    }, {
      onSuccess: () => {
        setSelectedShiftTypeId("");
        setSelectedPosition("");
        setRequestPtoDays(false);
        setPtoStartDate1("");
        setPtoEndDate1("");
        setPtoStartDate2("");
        setPtoEndDate2("");
      }
    });
  };

  const handleSupervisorOverrideSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRound || !selectedOverrideQueueItem) return;
    if (!overrideShiftTypeId) {
      toast.error("Please select a shift type");
      return;
    }
    if (!overridePosition) {
      toast.error("Please select a position");
      return;
    }

    const isCurrentTurn = selectedOverrideQueueItem.status === 'active';
    const nextTurnIndex = isCurrentTurn ? activeRound.current_turn_index + 1 : activeRound.current_turn_index;

    submitSelection.mutate({
      roundId: activeRound.id,
      queueItemId: selectedOverrideQueueItem.id,
      shiftTypeId: overrideShiftTypeId,
      positionName: overridePosition,
      nextTurnIndex,
      isOverride: true,
    }, {
      onSuccess: () => {
        setOverrideShiftTypeId("");
        setOverridePosition("");
        toast.success(`Supervisor override successful for ${selectedOverrideQueueItem.profiles?.full_name}`);
      }
    });
  };

  if (roundsLoading || queueLoading) {
    return (
      <Card className="shadow-md">
        <CardContent className="py-8 text-center text-muted-foreground text-sm">
          Loading shift bidding weekly view...
        </CardContent>
      </Card>
    );
  }

  if (!activeRound) {
    return null;
  }

  // Map allowed positions and shift details by shift_type_id
  const shiftTypeMap = new Map(shiftTypes.map(st => [st.id, st]));
  const allowedPositionsMap = new Map();
  allAllowedPositions.forEach(ap => {
    if (!allowedPositionsMap.has(ap.shift_type_id)) {
      allowedPositionsMap.set(ap.shift_type_id, []);
    }
    allowedPositionsMap.get(ap.shift_type_id).push(ap);
  });

  return (
    <div className="space-y-6">
      {/* Header & Status Card */}
      <Card className={`shadow-md border-2 ${isMyTurn ? "border-primary bg-primary/5" : "border-border"}`}>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg flex items-center gap-2">
              <Shield className="h-5 w-5 text-primary" />
              {activeRound.year} Division {activeRound.division} Shift Bidding — Weekly View
            </CardTitle>
            <Badge variant={isMyTurn ? "default" : "secondary"}>
              {isMyTurn ? "YOUR TURN TO PICK!" : isCompleted ? "SELECTION CONFIRMED" : "WAITING IN QUEUE"}
            </Badge>
          </div>
          <CardDescription className="space-y-1">
            <div>
              Seniority-based shift selection table. Review queue status and make selections formatted like The Book weekly schedule.
            </div>
            {activeRound.start_date && (
              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary pt-0.5">
                <Calendar className="h-3.5 w-3.5" />
                Effective Start Date: {activeRound.start_date} ({activeRound.year})
              </div>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Supervisor Panel if Admin/Supervisor */}
          {isAdminOrSupervisor && (
            <div className="p-4 bg-amber-500/10 border-2 border-amber-500/30 rounded-lg space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold text-amber-700 dark:text-amber-400 text-sm">
                  <Shield className="h-4 w-4" />
                  Supervisor / Admin Override & Selection Panel
                </div>
                <Badge variant="outline" className="bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/30 text-xs">
                  Supervisor Mode
                </Badge>
              </div>
              <form onSubmit={handleSupervisorOverrideSubmit} className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2">
                <Select
                  value={overrideOfficerId || currentlyActiveQueueItem?.officer_id || ""}
                  onValueChange={(val) => {
                    setOverrideOfficerId(val);
                    setOverrideShiftTypeId("");
                    setOverridePosition("");
                  }}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Select officer from queue..." />
                  </SelectTrigger>
                  <SelectContent>
                    {queue.map(q => (
                      <SelectItem key={q.id} value={q.officer_id} className="text-xs">
                        #{q.turn_index + 1} — {q.profiles?.full_name || "Officer"} {q.status === 'active' ? '⭐ [Active]' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select
                  value={overrideShiftTypeId}
                  onValueChange={(val) => {
                    setOverrideShiftTypeId(val);
                    setOverridePosition("");
                  }}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Choose shift type..." />
                  </SelectTrigger>
                  <SelectContent>
                    {shiftTypes.map(st => (
                      <SelectItem key={st.id} value={st.id} className="text-xs">
                        {st.name} ({st.start_time} - {st.end_time})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select
                  value={overridePosition}
                  onValueChange={setOverridePosition}
                >
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue placeholder="Choose position..." />
                  </SelectTrigger>
                  <SelectContent>
                    {filteredOverrideAllowedPositions.map(ap => (
                      <SelectItem key={ap.id} value={ap.position_name} className="text-xs">
                        {ap.position_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Button
                  type="submit"
                  size="sm"
                  className="bg-amber-600 hover:bg-amber-700 text-white h-9 text-xs"
                  disabled={submitSelection.isPending || !overrideShiftTypeId || !overridePosition || !selectedOverrideQueueItem}
                >
                  Override & Submit
                </Button>
              </form>
            </div>
          )}

          {/* Officer Turn Form */}
          {isCompleted ? (
            <div className="p-4 bg-muted/40 rounded-lg border space-y-2 text-center">
              <CheckCircle2 className="h-8 w-8 text-green-600 mx-auto" />
              <h3 className="font-semibold text-foreground">Shift Selection Confirmed</h3>
              <p className="text-sm text-muted-foreground">
                You successfully selected your shift for {activeRound.year}. Your recurring schedule is active.
              </p>
            </div>
          ) : isMyTurn ? (
            <form onSubmit={handleSubmitSelection} className="space-y-4 p-4 bg-card rounded-lg border shadow-sm border-primary/50">
              <div className="flex items-center gap-2 text-primary font-semibold text-sm">
                <Clock className="h-4 w-4 animate-spin" />
                It is your turn in the seniority queue! Make your selection below.
              </div>

              {myQueueItem?.selected_shift_type_id && (
                <div className="p-3 bg-blue-500/10 border border-blue-500/30 rounded-lg text-sm text-blue-800 dark:text-blue-300 space-y-1">
                  <p className="font-semibold">🔒 Shift & Position Locked In</p>
                  <p className="text-xs">Your previous shift and position selection is securely saved and locked in. Your vacation request was denied; please re-pick your vacation block dates below and re-submit.</p>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium">Select Shift Type</label>
                  <Select
                    value={selectedShiftTypeId}
                    onValueChange={(val) => {
                      setSelectedShiftTypeId(val);
                      setSelectedPosition("");
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Choose shift type..." />
                    </SelectTrigger>
                    <SelectContent>
                      {shiftTypes.map(st => (
                        <SelectItem key={st.id} value={st.id}>
                          {st.name} ({st.start_time} - {st.end_time})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <label className="text-sm font-medium">Select Position / Assignment</label>
                  <Select
                    value={selectedPosition}
                    onValueChange={setSelectedPosition}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Choose allowed position for your rank..." />
                    </SelectTrigger>
                    <SelectContent>
                      {filteredAllowedPositions.map(ap => (
                        <SelectItem key={ap.id} value={ap.position_name}>
                          {ap.position_name} {ap.allowed_rank && ap.allowed_rank !== 'Any' ? `(${ap.allowed_rank})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Optional PTO Request (Two 4-day work week blocks) */}
              <div className="pt-2 border-t space-y-3">
                <div className="flex items-center space-x-2">
                  <input
                    type="checkbox"
                    id="request-pto-checkbox-weekly"
                    checked={requestPtoDays}
                    onChange={(e) => setRequestPtoDays(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                  />
                  <label htmlFor="request-pto-checkbox-weekly" className="text-sm font-medium text-foreground cursor-pointer">
                    Request two 4-day work week PTO blocks (8 days total) with this shift selection
                  </label>
                </div>

                {requestPtoDays && (
                  <div className="p-3 bg-muted/30 rounded-lg border space-y-4">
                    <p className="text-xs text-muted-foreground">
                      This will submit two separate pending PTO requests (4 days / 40 hours each, 8 days / 80 hours total) to <b>The Book</b> for supervisor review and approval.
                    </p>

                    {/* Block 1 */}
                    <div className="space-y-1.5 p-2 bg-background rounded border">
                      <label className="text-xs font-semibold text-primary">Work Week Block 1 (4 Days)</label>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className="text-[11px] text-muted-foreground">Start Date</label>
                          <input
                            type="date"
                            value={ptoStartDate1}
                            onChange={(e) => setPtoStartDate1(e.target.value)}
                            className="w-full h-8 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground shadow-sm"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] text-muted-foreground">End Date</label>
                          <input
                            type="date"
                            value={ptoEndDate1}
                            onChange={(e) => setPtoEndDate1(e.target.value)}
                            className="w-full h-8 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground shadow-sm"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Block 2 */}
                    <div className="space-y-1.5 p-2 bg-background rounded border">
                      <label className="text-xs font-semibold text-primary">Work Week Block 2 (4 Days)</label>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className="text-[11px] text-muted-foreground">Start Date</label>
                          <input
                            type="date"
                            value={ptoStartDate2}
                            onChange={(e) => setPtoStartDate2(e.target.value)}
                            className="w-full h-8 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground shadow-sm"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] text-muted-foreground">End Date</label>
                          <input
                            type="date"
                            value={ptoEndDate2}
                            onChange={(e) => setPtoEndDate2(e.target.value)}
                            className="w-full h-8 rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground shadow-sm"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <Button type="submit" className="w-full" disabled={submitSelection.isPending || !selectedShiftTypeId || !selectedPosition}>
                Confirm & Lock Shift Selection
              </Button>
            </form>
          ) : (
            <div className="p-3 bg-muted/40 rounded-lg border text-sm flex items-center justify-between">
              <div>
                <span className="text-muted-foreground">Your Queue Position:</span>{" "}
                <span className="font-semibold">
                  {myQueueItem ? `#${myQueueItem.turn_index + 1}` : "Not in queue"}
                </span>
              </div>
              <div>
                <span className="text-muted-foreground">Currently Picking:</span>{" "}
                <span className="font-semibold text-primary">{activeOfficerName}</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Available Shift Options Grouped by Shift with Recurring vs OFF Days Weekly Matrix */}
      <div className="space-y-4">
        <div className="bg-card p-4 rounded-xl border shadow-sm space-y-1">
          <div className="text-base font-bold flex items-center gap-2">
            <Layers className="h-5 w-5 text-primary" />
            Available Shift Options & Recurring Schedule Matrix (Grouped by Shift Type)
          </div>
          <p className="text-xs text-muted-foreground">
            Review available shifts, positions, and their weekly recurring (Working) vs OFF days before making your selection.
          </p>
        </div>

        <div className="space-y-4">
          {shiftTypes.map(st => {
            const positions = allowedPositionsMap.get(st.id) || [];
            if (positions.length === 0) return null;

            return (
              <Card key={st.id} className="shadow-sm border">
                <CardHeader className="py-3 bg-muted/30 border-b">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-sm font-bold flex items-center gap-2">
                      <span className="text-primary">🕒 {st.name}</span>
                      <span className="text-xs text-muted-foreground font-normal">({st.start_time} - {st.end_time})</span>
                    </CardTitle>
                    <Badge variant="outline" className="text-xs">
                      {positions.length} Position{positions.length === 1 ? '' : 's'} Available
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse border border-border table-fixed">
                      <thead>
                        <tr className="bg-muted/50 border-b border-border text-muted-foreground">
                          <th className="p-2.5 font-semibold border-r border-border w-[140px]">Position / Assignment</th>
                          <th className="p-2.5 font-semibold border-r border-border w-[80px]">Rank Req.</th>
                          {dayNames.map(day => (
                            <th key={day} className="p-2.5 text-center font-bold text-sm border-r border-border w-[55px]">{day}</th>
                          ))}
                          <th className="p-2.5 font-semibold text-center border-l border-border w-[110px]">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {positions.map((pos: any) => {
                          const recurringDays: number[] = pos.recurring_days || [1, 2, 3, 4, 5]; // Default Mon-Fri
                          const isClaimed = queue.some(
                            q => q.selected_shift_type_id === st.id && q.selected_position_name === pos.position_name && q.status === 'completed'
                          );
                          const claimedBy = queue.find(
                            q => q.selected_shift_type_id === st.id && q.selected_position_name === pos.position_name && q.status === 'completed'
                          )?.profiles?.full_name;

                          return (
                            <tr key={pos.id} className={`border-b border-border transition-colors ${isClaimed ? "bg-muted/70 opacity-50 text-muted-foreground" : "hover:bg-muted/20"}`}>
                              <td className="p-2.5 font-medium border-r border-border w-[140px] truncate" title={pos.position_name}>
                                <div className={isClaimed ? "line-through" : ""}>{pos.position_name}</div>
                              </td>
                              <td className="p-2.5 text-muted-foreground border-r border-border w-[80px] truncate" title={pos.allowed_rank || 'Any'}>
                                {pos.allowed_rank || 'Any'}
                              </td>
                              {/* 7 Days of the week recurring vs off - Centered and evenly balanced */}
                              {[0, 1, 2, 3, 4, 5, 6].map(dayIndex => {
                                const isRecurring = recurringDays.includes(dayIndex);
                                return (
                                  <td key={dayIndex} className="p-2 text-center border-r border-border w-[55px] align-middle">
                                    {isRecurring ? (
                                      <span className={`inline-block px-1.5 py-1 rounded text-[11px] font-bold ${isClaimed ? "bg-muted text-muted-foreground/50" : "bg-primary/15 text-primary"}`} title="Recurring Working Day">
                                        WORK
                                      </span>
                                    ) : (
                                      <span className={`inline-block px-1.5 py-1 rounded text-[11px] font-medium ${isClaimed ? "bg-muted/50 text-muted-foreground/40" : "bg-muted text-muted-foreground"}`} title="OFF Day">
                                        OFF
                                      </span>
                                    )}
                                  </td>
                                );
                              })}
                              <td className="p-2.5 text-center border-l border-border w-[110px]">
                                {isClaimed ? (
                                  <Badge variant="secondary" className="bg-red-500/10 text-red-600 border-red-500/20 text-[10px] truncate max-w-full" title={claimedBy ? `Taken by ${claimedBy}` : 'Taken'}>
                                    Taken {claimedBy ? `(${claimedBy})` : ''}
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="bg-green-500/10 text-green-600 border-green-500/20 text-[10px]">
                                    Available
                                  </Badge>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Bidding Queue & Vacation Request Overview */}
      <div className="space-y-4">
        <div className="bg-card p-4 rounded-xl border shadow-sm">
          <div className="text-base font-bold flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-primary" />
            Bidding Queue & Vacation Request Overview ({activeRound.year} - {activeRound.division})
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Static overview of completed shift picks, positions, and requested 4-day vacation blocks with their approval status.
          </p>
        </div>

        <div className="mobile-scroll overflow-x-auto">
          <div className="border rounded-lg overflow-hidden bg-card shadow-sm">
            {/* Table Header */}
            <div className="grid grid-cols-4 bg-muted/50 border-b text-xs font-semibold">
              <div className="p-3 border-r w-[100px]">Empl#</div>
              <div className="p-3 border-r w-[250px]">OFFICER / STATUS</div>
              <div className="p-3 border-r">Vacation Request Block 1</div>
              <div className="p-3">Vacation Request Block 2</div>
            </div>

            {/* Queue Rows */}
            {queue.length === 0 ? (
              <div className="p-8 text-center text-muted-foreground text-sm">
                No officers in the bidding queue for this round.
              </div>
            ) : (
              queue.map(q => {
                const profile = q.profiles;
                const isItemActive = q.status === 'active';
                const isItemCompleted = q.status === 'completed';
                const shiftType = q.selected_shift_type_id ? shiftTypeMap.get(q.selected_shift_type_id) : null;
                const positionName = q.selected_position_name;

                // Find vacation requests for this officer
                const officerTor = timeOffRequests.filter((tr: any) => tr.officer_id === q.officer_id);
                const tor1 = officerTor.find((tr: any) => tr.reason?.includes("Block 1")) || officerTor[0];
                const tor2 = officerTor.find((tr: any) => tr.reason?.includes("Block 2")) || officerTor.find((tr: any) => tr !== tor1 && (tr.reason?.includes("Block 2") || tr !== officerTor[0])) || officerTor[1];

                // Get scheduled days that fall within the vacation request
                const getScheduledDaysInRange = (tor: any) => {
                  if (!tor || !tor.start_date || !tor.end_date) return [];

                  const startDate = parseISO(tor.start_date);
                  const endDate = parseISO(tor.end_date);
                  const allDays = eachDayOfInterval({ start: startDate, end: endDate });

                  // Priority 1: Get recurring days from the position they picked (if claimed)
                  // This aligns with `positions.map((pos) => ({ ...pos, recurringDays: pos.recurring_days || [1, 2, 3, 4, 5] }))`
                  const shiftType = q.selected_shift_type_id ? shiftTypeMap.get(q.selected_shift_type_id) : null;
                  const positionName = q.selected_position_name || null;
                  let workDays = [];

                  if (positionName && shiftType) {
                    const shiftPositions = allowedPositionsMap.get(shiftType.id) || [];
                    const position = shiftPositions.find((p: any) => p.position_name === positionName);
                    if (position && position.recurring_days) {
                      workDays = position.recurring_days;
                    }
                  }

                  // Priority 2: Fallback to shift's default recurring days if position not found
                  if (workDays.length === 0 && shiftType?.recurring_days) {
                    workDays = shiftType.recurring_days || [1, 2, 3, 4, 5]; // Default Mon-Fri if not specified on shift
                  }

                  // Priority 3: Fallback to all days if no recurring schedule data available
                  if (workDays.length === 0) {
                    return allDays;
                  }

                  // Only include days that match the officer's scheduled work days
                  return allDays.filter(d => workDays.includes(d.getDay()));
                };

                const renderVacationScheduledDays = (tor: any) => {
                  if (!tor || !tor.start_date || !tor.end_date) return <span className="text-muted-foreground text-xs italic">None requested</span>;

                  const scheduledDays = getScheduledDaysInRange(tor);
                  const statusColors =
                    tor.status === 'approved' ? 'bg-green-500/10 text-green-700 border-green-500/20' :
                    tor.status === 'denied' ? 'bg-red-500/10 text-red-700 border-red-500/20' :
                    'bg-yellow-500/10 text-yellow-700 border-yellow-500/20';

                  const handleClick = () => {
                    const shiftId = q.selected_shift_type_id || shiftTypes[0]?.id;
                    if (isAdminOrSupervisor && onOpenMonthlyCalendar && shiftId && tor.start_date) {
                      onOpenMonthlyCalendar(shiftId, tor.start_date);
                    }
                  };

                  return (
                    <div
                      onClick={isAdminOrSupervisor && tor.start_date ? handleClick : undefined}
                      className={`space-y-1 p-1.5 rounded transition-colors ${
                        isAdminOrSupervisor && tor.start_date ? 'cursor-pointer hover:bg-primary/5 hover:border-primary/20 border border-transparent group' : ''
                      }`}
                      title={isAdminOrSupervisor && tor.start_date ? "Click to view on Monthly Calendar and approve/deny" : undefined}
                    >
                      <div className="flex flex-wrap gap-1">
                        {scheduledDays.map(d => (
                          <span
                            key={d.toISOString()}
                            className="inline-block bg-primary/10 text-primary text-[10px] font-medium px-1.5 py-0.5 rounded border border-primary/20"
                          >
                            {format(d, "EEE M/d")}
                          </span>
                        ))}
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="outline" className={`text-[9px] px-1 py-0 ${statusColors}`}>
                            {tor.status.toUpperCase()}
                          </Badge>
                          <span className="text-[10px] text-muted-foreground">
                            {scheduledDays.length} day{scheduledDays.length !== 1 ? 's' : ''} • {scheduledDays.length * 10} hrs
                          </span>
                        </div>
                        {isAdminOrSupervisor && q.selected_shift_type_id && (
                          <span className="text-[10px] text-primary opacity-0 group-hover:opacity-100 font-medium transition-opacity">
                            View Calendar →
                          </span>
                        )}
                      </div>
                    </div>
                  );
                };

                return (
                  <div
                    key={q.id}
                    className={`grid grid-cols-4 border-b hover:bg-muted/30 items-center text-sm ${
                      isItemActive ? 'bg-primary/10 border-primary/40 font-medium' : ''
                    }`}
                  >
                    <div className="p-3 border-r font-mono text-xs w-[100px]">
                      {profile?.badge_number || '9999'}
                    </div>
                    <div className="p-3 border-r w-[250px]">
                      <div className="font-semibold flex items-center gap-1.5">
                        <span>{profile?.full_name || 'Officer'}</span>
                        {isItemActive && <span className="text-xs text-primary font-bold animate-pulse">⭐ [PICKING]</span>}
                        {isItemCompleted && <span className="text-xs text-green-600 font-semibold">✓</span>}
                      </div>
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <span>Rank: {profile?.rank || 'Officer'}</span>
                        <span>•</span>
                        <span>Queue #{q.turn_index + 1}</span>
                      </div>
                      {isItemCompleted && shiftType && (
                        <div className="text-[11px] text-primary font-medium mt-0.5 truncate">
                          {shiftType.name} : {positionName}
                        </div>
                      )}
                    </div>
                    <div className="p-3 border-r text-xs">
                      {renderVacationScheduledDays(tor1)}
                    </div>
                    <div className="p-3 text-xs">
                      {renderVacationScheduledDays(tor2)}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
