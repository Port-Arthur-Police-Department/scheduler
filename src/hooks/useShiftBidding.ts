// src/hooks/useShiftBidding.ts
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { sortOfficersConsistently } from "@/utils/sortingUtils";
import { toast } from "sonner";

export interface ShiftBiddingRound {
  id: string;
  year: number;
  division: 'FOD' | 'CID' | 'Admin';
  status: 'setup' | 'active' | 'paused' | 'completed';
  current_turn_index: number;
  start_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface ShiftBiddingQueueItem {
  id: string;
  round_id: string;
  officer_id: string;
  turn_index: number;
  status: 'pending' | 'active' | 'completed' | 'skipped';
  selected_shift_type_id: string | null;
  selected_position_name: string | null;
  selected_at: string | null;
  created_at: string;
  profiles?: {
    id: string;
    full_name: string;
    badge_number: string | null;
    rank: string | null;
    division: string | null;
    hire_date: string | null;
    promotion_date_sergeant: string | null;
    promotion_date_lieutenant: string | null;
    service_credit_override: number | null;
    avatar_url: string | null;
  };
  shift_types?: {
    id: string;
    name: string;
    start_time: string;
    end_time: string;
  };
}

export interface ShiftTypeAllowedPosition {
  id: string;
  shift_type_id: string;
  position_name: string;
  allowed_rank: string | null;
  recurring_days: number[] | null;
  created_at: string;
}

export const useShiftBiddingRounds = () => {
  return useQuery({
    queryKey: ["shift_bidding_rounds"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shift_bidding_rounds")
        .select("*");

      if (error) throw error;
      const rounds = data as ShiftBiddingRound[];
      return rounds.sort((a, b) => {
        const aCompleted = a.status === 'completed';
        const bCompleted = b.status === 'completed';
        if (aCompleted !== bCompleted) {
          return aCompleted ? 1 : -1;
        }
        if (b.year !== a.year) {
          return b.year - a.year;
        }
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
    },
  });
};

export const useBiddingQueue = (roundId?: string) => {
  return useQuery({
    queryKey: ["shift_bidding_queue", roundId],
    queryFn: async () => {
      if (!roundId) return [];
      const { data, error } = await supabase
        .from("shift_bidding_queue")
        .select(`
          *,
          profiles:officer_id (*),
          shift_types:selected_shift_type_id (id, name, start_time, end_time)
        `)
        .eq("round_id", roundId)
        .order("turn_index", { ascending: true });

      if (error) throw error;
      return data as ShiftBiddingQueueItem[];
    },
    enabled: !!roundId,
  });
};

export const useShiftTypeAllowedPositions = (shiftTypeId?: string) => {
  return useQuery({
    queryKey: ["shift_type_allowed_positions", shiftTypeId],
    queryFn: async () => {
      if (!shiftTypeId) return [];
      const { data, error } = await supabase
        .from("shift_type_allowed_positions")
        .select("*")
        .eq("shift_type_id", shiftTypeId);

      if (error) throw error;
      return data as ShiftTypeAllowedPosition[];
    },
    enabled: !!shiftTypeId,
  });
};

export const useAllAllowedPositions = () => {
  return useQuery({
    queryKey: ["all_shift_type_allowed_positions"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("shift_type_allowed_positions")
        .select("*");

      if (error) throw error;
      return data as ShiftTypeAllowedPosition[];
    },
  });
};

export const useShiftBiddingMutations = () => {
  const queryClient = useQueryClient();

  const createRound = useMutation({
    mutationFn: async ({ year, division, startDate }: { year: number; division: 'FOD' | 'CID' | 'Admin'; startDate?: string }) => {
      const { data, error } = await supabase
        .from("shift_bidding_rounds")
        .insert({
          year,
          division,
          status: 'setup',
          current_turn_index: 0,
          start_date: startDate || `${year}-01-01`
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_rounds"] });
      toast.success("Shift bidding round created successfully");
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to create bidding round");
    },
  });

  const updateRoundStatus = useMutation({
    mutationFn: async ({ roundId, status, currentTurnIndex }: { roundId: string; status: 'setup' | 'active' | 'paused' | 'completed'; currentTurnIndex?: number }) => {
      const updateData: any = { status, updated_at: new Date().toISOString() };
      if (currentTurnIndex !== undefined) {
        updateData.current_turn_index = currentTurnIndex;
      }

      const { error } = await supabase
        .from("shift_bidding_rounds")
        .update(updateData)
        .eq("id", roundId);

      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_rounds"] });
      toast.success("Bidding round status updated");
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to update round status");
    },
  });

  const deleteRound = useMutation({
    mutationFn: async (roundId: string) => {
      await supabase
        .from("shift_bidding_queue")
        .delete()
        .eq("round_id", roundId);

      const { error } = await supabase
        .from("shift_bidding_rounds")
        .delete()
        .eq("id", roundId);

      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_rounds"] });
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_queue"] });
      toast.success("Bidding round deleted successfully");
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to delete bidding round");
    },
  });

  const generateQueue = useMutation({
    mutationFn: async ({ roundId, division }: { roundId: string; division: string }) => {
      // 1. Fetch profiles for this division
      const { data: profiles, error: profileError } = await supabase
        .from("profiles")
        .select("*")
        .eq("division", division);

      if (profileError) throw profileError;
      if (!profiles || profiles.length === 0) {
        throw new Error(`No officers found assigned to division ${division}`);
      }

      // Fetch service credit via RPC for each profile to include adjustments/overrides
      const profilesWithCredit = await Promise.all(
        profiles.map(async (profile) => {
          const { data: creditData } = await supabase.rpc("get_service_credit", {
            profile_id: profile.id,
          });
          return {
            ...profile,
            service_credit: creditData !== null ? Number(creditData) : 0,
          };
        })
      );

      // 2. Sort officers consistently using seniority sorting algorithm
      const sortedOfficers = sortOfficersConsistently(profilesWithCredit);

      // 3. Clear existing queue for this round
      await supabase
        .from("shift_bidding_queue")
        .delete()
        .eq("round_id", roundId);

      // 4. Insert sorted officers into queue
      const queueItems = sortedOfficers.map((officer, index) => ({
        round_id: roundId,
        officer_id: officer.id,
        turn_index: index,
        status: index === 0 ? 'active' : 'pending',
      }));

      const { error: insertError } = await supabase
        .from("shift_bidding_queue")
        .insert(queueItems);

      if (insertError) throw insertError;

      // 5. Update round status to active and set current turn index to 0
      const { error: roundError } = await supabase
        .from("shift_bidding_rounds")
        .update({ status: 'active', current_turn_index: 0, updated_at: new Date().toISOString() })
        .eq("id", roundId);

      if (roundError) throw roundError;

      return sortedOfficers.length;
    },
    onSuccess: (count) => {
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_queue"] });
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_rounds"] });
      toast.success(`Seniority queue generated successfully with ${count} officers`);
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to generate seniority queue");
    },
  });

  const submitSelection = useMutation({
    mutationFn: async ({
      roundId,
      queueItemId,
      shiftTypeId,
      positionName,
      nextTurnIndex,
      isLastTurn,
      isOverride,
      requestPtoDays,
      ptoStartDate1,
      ptoEndDate1,
      ptoStartDate2,
      ptoEndDate2,
    }: {
      roundId: string;
      queueItemId: string;
      shiftTypeId: string;
      positionName: string;
      nextTurnIndex: number;
      isLastTurn?: boolean;
      isOverride?: boolean;
      requestPtoDays?: boolean;
      ptoStartDate1?: string;
      ptoEndDate1?: string;
      ptoStartDate2?: string;
      ptoEndDate2?: string;
    }) => {
      // 1. Get queue item & round details (officer_id, round year, status)
      const { data: queueItem, error: queueItemError } = await supabase
        .from("shift_bidding_queue")
        .select("officer_id, round_id, status")
        .eq("id", queueItemId)
        .single();

      if (queueItemError || !queueItem) throw new Error("Queue item not found");

      const { data: round, error: roundError } = await supabase
        .from("shift_bidding_rounds")
        .select("year, start_date")
        .eq("id", roundId)
        .single();

      if (roundError || !round) throw new Error("Bidding round not found");

      const { data: shiftTypeObj } = await supabase
        .from("shift_types")
        .select("name")
        .eq("id", shiftTypeId)
        .single();

      const isNightShift = shiftTypeObj?.name?.toLowerCase().includes('night') || false;

      // 1.5. Check if this position has already been claimed by another officer in the same round (skipped for night shift)
      if (!isNightShift) {
        const { data: existingClaims, error: claimCheckError } = await supabase
          .from("shift_bidding_queue")
          .select("id")
          .eq("round_id", roundId)
          .eq("selected_shift_type_id", shiftTypeId)
          .eq("selected_position_name", positionName)
          .neq("id", queueItemId)
          .limit(1);

        if (claimCheckError) throw claimCheckError;
        if (existingClaims && existingClaims.length > 0) {
          throw new Error("This position has already been claimed by another officer. Please choose a different position.");
        }
      }

      // 2. Update queue item with selection
      const { error: updateQueueError } = await supabase
        .from("shift_bidding_queue")
        .update({
          selected_shift_type_id: shiftTypeId,
          selected_position_name: isNightShift ? null : positionName,
          status: 'completed',
          selected_at: new Date().toISOString(),
        })
        .eq("id", queueItemId);

      if (updateQueueError) throw updateQueueError;

      // Log to audit log
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session) {
          const { data: officerProfile } = await supabase
            .from("profiles")
            .select("full_name, badge_number")
            .eq("id", queueItem.officer_id)
            .single();

          const { data: shiftTypeObj } = await supabase
            .from("shift_types")
            .select("name")
            .eq("id", shiftTypeId)
            .single();

          const actionDesc = isOverride
            ? `Supervisor override shift selection for ${officerProfile?.full_name || 'Officer'} (Badge: ${officerProfile?.badge_number || 'N/A'}): ${shiftTypeObj?.name || 'Shift'} - ${positionName}`
            : `Officer ${officerProfile?.full_name || 'N/A'} selected shift: ${shiftTypeObj?.name || 'Shift'} - ${positionName}`;

          await supabase.from("audit_logs").insert({
            user_id: session.user.id,
            user_email: session.user.email,
            action_type: isOverride ? "SUPERVISOR_SHIFT_BIDDING_OVERRIDE" : "SHIFT_BIDDING_SELECTION",
            table_name: "shift_bidding_queue",
            record_id: queueItemId,
            description: actionDesc,
            new_values: {
              officer_id: queueItem.officer_id,
              officer_name: officerProfile?.full_name,
              shift_type_id: shiftTypeId,
              shift_type_name: shiftTypeObj?.name,
              position_name: positionName,
              is_override: !!isOverride
            }
          });
        }
      } catch (auditErr) {
        console.warn("Failed to record audit log for shift bidding:", auditErr);
      }

      // 3. Update the officer's profile shift_type_id to the newly selected shift
      const { error: profileUpdateError } = await supabase
        .from("profiles")
        .update({ shift_type_id: shiftTypeId })
        .eq("id", queueItem.officer_id);

      if (profileUpdateError) {
        console.error("Error updating officer profile shift_type_id:", profileUpdateError);
      } else {
        console.log(`✅ Updated officer ${queueItem.officer_id} profile shift_type_id to ${shiftTypeId}`);
      }

      // 4. Fetch allowed position configuration for recurring days & rank
      const { data: allowedPos, error: allowedPosError } = await supabase
        .from("shift_type_allowed_positions")
        .select("*")
        .eq("shift_type_id", shiftTypeId)
        .eq("position_name", positionName)
        .single();

      if (allowedPosError) {
        console.warn("No allowed position config found for", positionName, "on shift", shiftTypeId, "- will use default days. Error:", allowedPosError.message);
      }

      // 5. Create recurring schedules — use configured recurring_days if available, otherwise default to all 7 days
      const recurringDays = (allowedPos && allowedPos.recurring_days && allowedPos.recurring_days.length > 0)
        ? allowedPos.recurring_days
        : [0, 1, 2, 3, 4, 5, 6]; // Default: all days of the week

      const year = round.year;
      const startDateStr = round.start_date || `${year}-01-01`;
      const endDateStr = `${year}-12-31`;

      console.log(`📅 Creating recurring schedules for officer ${queueItem.officer_id}: shift=${shiftTypeId}, position=${positionName}, days=${JSON.stringify(recurringDays)}, range=${startDateStr} to ${endDateStr}`);

      // Find all existing schedules for this officer + shift type BEFORE trying to INSERT
      const { existingSchedules, error: fetchError } = await supabase
        .from("recurring_schedules")
        .select("*")
        .eq("officer_id", queueItem.officer_id)
        .eq("shift_type_id", shiftTypeId);

      if (fetchError) {
        console.error("Error fetching existing schedules:", fetchError);
      } else if (existingSchedules && existingSchedules.length > 0) {
        console.log(`Found ${existingSchedules.length} existing schedule(s) for officer ${queueItem.officer_id} on shift ${shiftTypeId}`);
      }

      // Delete conflicting recurring schedules only for the specific days of week and overlapping date ranges
      const { error: deleteOldError } = await supabase
        .from("recurring_schedules")
        .delete()
        .eq("officer_id", queueItem.officer_id)
        .in("day_of_week", recurringDays)
        .lte("start_date", endDateStr)
        .or(`end_date.is.null,end_date.gte.${startDateStr}`);

      if (deleteOldError) {
        console.error("Error deleting old recurring schedules for these days:", deleteOldError);
      }

      // Check if officer has a default assignment set in their profile for this start date
      const { data: defaultAssignments } = await supabase
        .from("officer_default_assignments")
        .select("*")
        .eq("officer_id", queueItem.officer_id)
        .lte("start_date", startDateStr)
        .or(`end_date.is.null,end_date.gte.${startDateStr}`)
        .order("start_date", { ascending: false })
        .limit(1);

      const activeDefaultAssignment = defaultAssignments && defaultAssignments.length > 0 ? defaultAssignments[0] : null;
      const defaultPositionName = isNightShift ? null : (activeDefaultAssignment ? activeDefaultAssignment.position_name : positionName);
      const defaultUnitNumber = isNightShift ? null : (activeDefaultAssignment ? activeDefaultAssignment.unit_number : null);

      const scheduleRecords = recurringDays.map((dayOfWeek: number) => ({
        officer_id: queueItem.officer_id,
        shift_type_id: shiftTypeId,
        day_of_week: dayOfWeek,
        start_date: startDateStr,
        end_date: endDateStr,
        position_name: defaultPositionName,
        unit_number: defaultUnitNumber,
        week_offset: null, // Every week
      }));

      const { error: scheduleInsertError } = await supabase
        .from("recurring_schedules")
        .insert(scheduleRecords);

      if (scheduleInsertError) {
        console.error("❌ Error inserting recurring schedules from shift bidding:", scheduleInsertError);
        toast.error("Selection saved but recurring schedules could not be created: " + scheduleInsertError.message);
      } else {
        console.log(`✅ Successfully created ${scheduleRecords.length} recurring schedule records for officer ${queueItem.officer_id}`);
      }

      // 5. Handle optional 8-day PTO requests (two separate 4-day work week blocks) if requested
      if (requestPtoDays) {
        try {
          if (ptoStartDate1 && ptoEndDate1) {
            const { error: ptoError1 } = await supabase
              .from("time_off_requests")
              .insert({
                officer_id: queueItem.officer_id,
                start_date: ptoStartDate1,
                end_date: ptoEndDate1,
                reason: "Requested during shift bidding (Work Week Block 1 - 4 days / 40 hours PTO)",
                status: "pending",
                pto_type: "vacation",
                hours_used: 40, // 4 days * 10 hours
              });

            if (ptoError1) {
              console.error("Error creating PTO request block 1 during bidding:", ptoError1);
            } else {
              console.log(`✅ Successfully created pending 4-day (40 hours) PTO request block 1 for officer ${queueItem.officer_id} from ${ptoStartDate1} to ${ptoEndDate1}`);
            }
          }

          if (ptoStartDate2 && ptoEndDate2) {
            const { error: ptoError2 } = await supabase
              .from("time_off_requests")
              .insert({
                officer_id: queueItem.officer_id,
                start_date: ptoStartDate2,
                end_date: ptoEndDate2,
                reason: "Requested during shift bidding (Work Week Block 2 - 4 days / 40 hours PTO)",
                status: "pending",
                pto_type: "vacation",
                hours_used: 40, // 4 days * 10 hours
              });

            if (ptoError2) {
              console.error("Error creating PTO request block 2 during bidding:", ptoError2);
            } else {
              console.log(`✅ Successfully created pending 4-day (40 hours) PTO request block 2 for officer ${queueItem.officer_id} from ${ptoStartDate2} to ${ptoEndDate2}`);
            }
          }
        } catch (ptoEx) {
          console.warn("Failed to create PTO requests during shift bidding:", ptoEx);
        }
      }

      // 6. Advance queue to next officer or complete round
      // Only advance the active turn if it's a normal selection or if we are overriding the currently active person
      const isOutOfTurnOverride = isOverride && queueItem.status !== 'active';

      if (!isOutOfTurnOverride && !requestPtoDays) {
        const { data: nextOfficer } = await supabase
          .from("shift_bidding_queue")
          .select("id")
          .eq("round_id", roundId)
          .eq("turn_index", nextTurnIndex)
          .single();

        if (nextOfficer) {
          await supabase
            .from("shift_bidding_queue")
            .update({ status: 'active' })
            .eq("id", nextOfficer.id);

          await supabase
            .from("shift_bidding_rounds")
            .update({ current_turn_index: nextTurnIndex, updated_at: new Date().toISOString() })
            .eq("id", roundId);
        } else {
          await supabase
            .from("shift_bidding_rounds")
            .update({ status: 'completed', updated_at: new Date().toISOString() })
            .eq("id", roundId);
        }
      } else if (requestPtoDays) {
        console.log(`⏸️ Bidding queue advancement paused for officer ${queueItem.officer_id} pending supervisor review of vacation requests.`);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_queue"] });
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_rounds"] });
      queryClient.invalidateQueries({ queryKey: ["bidding_queue_time_off_requests"] });
      queryClient.invalidateQueries({ queryKey: ["time-off-requests"] });
      queryClient.invalidateQueries({ queryKey: ["officer-schedules"] });
      queryClient.invalidateQueries({ queryKey: ["profiles_for_bidding_admin"] });
      queryClient.invalidateQueries({ queryKey: ["officers"] });
      queryClient.invalidateQueries({ queryKey: ["weekly-schedule"] });
      queryClient.invalidateQueries({ queryKey: ["daily-schedule"] });
      toast.success("Shift selection confirmed and recurring schedule created successfully!");
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to submit shift selection");
    },
  });

  const saveAllowedPositions = useMutation({
    mutationFn: async ({
      shiftTypeId,
      positions,
    }: {
      shiftTypeId: string;
      positions: Array<{ position_name: string; allowed_rank?: string; recurring_days?: number[] }>;
    }) => {
      // Delete existing allowed positions for this shift type
      await supabase
        .from("shift_type_allowed_positions")
        .delete()
        .eq("shift_type_id", shiftTypeId);

      if (positions.length > 0) {
        const records = positions.map((pos) => ({
          shift_type_id: shiftTypeId,
          position_name: pos.position_name.trim(),
          allowed_rank: pos.allowed_rank || 'Any',
          recurring_days: pos.recurring_days || [],
        }));

        const { error } = await supabase
          .from("shift_type_allowed_positions")
          .insert(records);

        if (error) throw error;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shift_type_allowed_positions"] });
      queryClient.invalidateQueries({ queryKey: ["all_shift_type_allowed_positions"] });
      toast.success("Allowed positions and schedule rules updated successfully");
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to update allowed positions");
    },
  });

  const removeOfficerFromQueue = useMutation({
    mutationFn: async ({ roundId, queueItemId }: { roundId: string; queueItemId: string }) => {
      try {
        // Fetch all current queue items with their profile details before deletion
        const { data: allQueueItems, error: queueError } = await supabase
          .from("shift_bidding_queue")
          .select("*, profiles:officer_id(*)")
          .eq("round_id", roundId);

        if (queueError) throw queueError;
        if (!allQueueItems || allQueueItems.length === 0) {
          throw new Error("No queue items found for this round");
        }

        // Filter out the removed item
        const remainingItems = allQueueItems.filter((item: any) => item.id !== queueItemId);

        // Clear existing queue for this round
        const { error: deleteError } = await supabase
          .from("shift_bidding_queue")
          .delete()
          .eq("round_id", roundId);

        if (deleteError) throw deleteError;

        if (remainingItems.length === 0) {
          // Empty queue case
          await supabase
            .from("shift_bidding_rounds")
            .update({ current_turn_index: 0, updated_at: new Date().toISOString() })
            .eq("id", roundId);
          return;
        }

        // Check if the removed officer was the active one, or if no active status exists anymore
        const wasActiveRemoved = allQueueItems.find((item: any) => item.id === queueItemId)?.status === 'active';
        let hasActive = remainingItems.some((item: any) => item.id !== queueItemId && item.status === 'active');

        if (wasActiveRemoved || !hasActive) {
          // If the active person was removed, the next person in line should become active
          // Reset all statuses to pending/completed except make the first non-completed active
          let activated = false;
          remainingItems.forEach((item: any, idx: number) => {
            if (!activated && item.status !== 'completed') {
              item.status = 'active';
              activated = true;
            } else if (item.status === 'active') {
              item.status = 'pending';
            }
          });
        }

        // Extract officers to sort
        const officersToSort = remainingItems.map((item: any) => {
          const prof = item.profiles;
          return {
            ...prof,
            _queueItem: item,
          };
        }).filter((o: any) => o.id);

        // Sort officers consistently using seniority rules
        const sortedOfficers = sortOfficersConsistently(officersToSort as any[]);

        // Re-verify active status after sort
        let activeFound = false;
        const newQueueItems = sortedOfficers.map((officer: any, index: number) => {
          const existingItem = officer._queueItem;
          let status = existingItem.status;

          if (!activeFound && status === 'active') {
            activeFound = true;
          } else if (status === 'active') {
            status = 'pending'; // Only 1 active allowed
          }

          return {
            round_id: roundId,
            officer_id: officer.id,
            turn_index: index,
            status: status,
            selected_shift_type_id: existingItem.selected_shift_type_id,
            selected_position_name: existingItem.selected_position_name,
            selected_at: existingItem.selected_at,
          };
        });

        // If no active item found in the sorted list, make the first non-completed active
        if (!activeFound && newQueueItems.length > 0) {
          const firstPending = newQueueItems.findIndex((i: any) => i.status !== 'completed');
          if (firstPending !== -1) {
            newQueueItems[firstPending].status = 'active';
          }
        }

        // Insert new sorted queue items
        const { error: insertError } = await supabase
          .from("shift_bidding_queue")
          .insert(newQueueItems);

        if (insertError) throw insertError;

        // Determine active turn index
        const activeIndex = newQueueItems.findIndex((i: any) => i.status === 'active');
        const targetTurnIndex = activeIndex !== -1 ? activeIndex : 0;

        // Ensure exactly one active or set the round current_turn_index correctly
        await supabase
          .from("shift_bidding_rounds")
          .update({ current_turn_index: targetTurnIndex, updated_at: new Date().toISOString() })
          .eq("id", roundId);

        console.log(`✅ Successfully removed officer and re-indexed queue with ${newQueueItems.length} items`);
      } catch (error: any) {
        console.error("Error in removeOfficerFromQueue:", error);
        throw new Error(error.message || "Failed to remove officer from queue");
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_queue"] });
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_rounds"] });
      queryClient.invalidateQueries({ queryKey: ["officer-schedules"] });
      toast.success("Officer removed from queue successfully");
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to remove officer from queue");
    },
  });

  const addOfficerToQueue = useMutation({
    mutationFn: async ({ roundId, officerId }: { roundId: string; officerId: string }) => {
      try {
        const { data: existing, error: checkError } = await supabase
          .from("shift_bidding_queue")
          .select("id")
          .eq("round_id", roundId)
          .eq("officer_id", officerId)
          .maybeSingle();

        if (existing) {
          throw new Error("Officer is already in the bidding queue for this round.");
        }

        // Fetch all current queue items with their profile details
        const { data: currentQueue, error: queueError } = await supabase
          .from("shift_bidding_queue")
          .select("*, profiles:officer_id(*)")
          .eq("round_id", roundId);

        if (queueError) throw queueError;

        // Fetch the profile for the officer being added
        const { data: newProfile, error: profileError } = await supabase
          .from("profiles")
          .select("*")
          .eq("id", officerId)
          .single();

        if (profileError || !newProfile) throw new Error("Officer profile not found");

        // Get service credit for new profile
        const { data: creditData } = await supabase.rpc("get_service_credit", {
          profile_id: newProfile.id,
        });
        const newOfficerWithCredit = {
          ...newProfile,
          service_credit: creditData !== null ? Number(creditData) : 0,
          _queueItem: null,
        };

        // Collect all profiles with service credit
        const allQueueProfiles = await Promise.all(
          (currentQueue || []).map(async (item) => {
            const prof = item.profiles;
            if (!prof) return null;
            const { data: scData } = await supabase.rpc("get_service_credit", {
              profile_id: prof.id,
            });
            return {
              ...prof,
              service_credit: scData !== null ? Number(scData) : 0,
              _queueItem: item,
            };
          })
        );

        const validQueueProfiles = allQueueProfiles.filter(Boolean);
        validQueueProfiles.push(newOfficerWithCredit);

        // Sort all officers consistently using seniority sorting algorithm
        const sortedOfficers = sortOfficersConsistently(validQueueProfiles as any[]);

        // Preserve active status if one exists, or find the right active item
        const existingActiveItem = (currentQueue || []).find((q: any) => q.status === 'active');
        let activeOfficerIdToPreserve = existingActiveItem ? existingActiveItem.officer_id : null;

        // Prepare new queue items preserving existing selections and active status
        const newQueueItems = sortedOfficers.map((officer: any, index: number) => {
          const existingItem = officer._queueItem;
          let status = existingItem ? existingItem.status : 'pending';

          if (activeOfficerIdToPreserve) {
            if (officer.id === activeOfficerIdToPreserve) {
              status = 'active';
            } else if (status === 'active') {
              status = 'pending'; // prevent multiple active
            }
          }

          return {
            round_id: roundId,
            officer_id: officer.id,
            turn_index: index,
            status: status,
            selected_shift_type_id: existingItem ? existingItem.selected_shift_type_id : null,
            selected_position_name: existingItem ? existingItem.selected_position_name : null,
            selected_at: existingItem ? existingItem.selected_at : null,
          };
        });

        // If no active officer is set or preserved, make the first non-completed officer active
        const hasActiveNow = newQueueItems.some((i: any) => i.status === 'active');
        if (!hasActiveNow && newQueueItems.length > 0) {
          const firstPending = newQueueItems.findIndex((i: any) => i.status !== 'completed');
          if (firstPending !== -1) {
            newQueueItems[firstPending].status = 'active';
          }
        }

        // Clear existing queue for this round
        const { error: deleteError } = await supabase
          .from("shift_bidding_queue")
          .delete()
          .eq("round_id", roundId);

        if (deleteError) throw deleteError;

        // Insert sorted queue items
        const { error: insertError } = await supabase
          .from("shift_bidding_queue")
          .insert(newQueueItems);

        if (insertError) throw insertError;

        // Determine active turn index (first active item, or first non-completed)
        const activeIndex = newQueueItems.findIndex((i: any) => i.status === 'active');
        const targetTurnIndex = activeIndex !== -1 ? activeIndex : 0;

        await supabase
          .from("shift_bidding_rounds")
          .update({ current_turn_index: targetTurnIndex, updated_at: new Date().toISOString() })
          .eq("id", roundId);

        console.log(`✅ Successfully added officer to queue and re-sorted ${newQueueItems.length} officers`);
      } catch (error: any) {
        console.error("Error in addOfficerToQueue:", error);
        throw new Error(error.message || "Failed to add officer to queue");
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_queue"] });
      queryClient.invalidateQueries({ queryKey: ["shift_bidding_rounds"] });
      queryClient.invalidateQueries({ queryKey: ["officer-schedules"] });
      toast.success("Officer added to queue in correct seniority position successfully");
    },
    onError: (error: any) => {
      toast.error(error.message || "Failed to add officer to queue");
    },
  });

  return {
    createRound,
    updateRoundStatus,
    deleteRound,
    generateQueue,
    submitSelection,
    saveAllowedPositions,
    removeOfficerFromQueue,
    addOfficerToQueue,
  };
};
