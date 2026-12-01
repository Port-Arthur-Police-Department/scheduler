-- Add RLS policy allowing supervisors and admins to manage all time off requests
DROP POLICY IF EXISTS "Supervisors and admins can manage all time off requests" ON public.time_off_requests;
DROP POLICY IF EXISTS "Users can insert their own time off requests" ON public.time_off_requests;
DROP POLICY IF EXISTS "Users can view their own time off requests" ON public.time_off_requests;

CREATE POLICY "Users and supervisors can manage time off requests"
  ON public.time_off_requests
  FOR ALL
  USING (
    officer_id = auth.uid()
    OR public.has_admin_or_supervisor_role(auth.uid())
  )
  With CHECK (
    officer_id = auth.uid()
    OR public.has_admin_or_supervisor_role(auth.uid())
  );
