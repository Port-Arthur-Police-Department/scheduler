-- Drop the restrictive unique index on recurring_schedules that prevents multiple non-overlapping date ranges for the same officer and day of week
DROP INDEX IF EXISTS recurring_schedules_officer_shift_day_idx;
ALTER TABLE public.recurring_schedules DROP CONSTRAINT IF EXISTS recurring_schedules_officer_shift_day_idx;
