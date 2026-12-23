-- ADMIN project only, applied after rls.sql: logs are append-only for the backend.
REVOKE UPDATE, DELETE ON public.audit_logs, public.security_events FROM cjb_backend;
DROP POLICY IF EXISTS cjb_backend_all ON public.audit_logs;
DROP POLICY IF EXISTS cjb_backend_all ON public.security_events;
DROP POLICY IF EXISTS cjb_backend_read ON public.audit_logs;
DROP POLICY IF EXISTS cjb_backend_insert ON public.audit_logs;
DROP POLICY IF EXISTS cjb_backend_read ON public.security_events;
DROP POLICY IF EXISTS cjb_backend_insert ON public.security_events;
CREATE POLICY cjb_backend_read ON public.audit_logs FOR SELECT TO cjb_backend USING (true);
CREATE POLICY cjb_backend_insert ON public.audit_logs FOR INSERT TO cjb_backend WITH CHECK (true);
CREATE POLICY cjb_backend_read ON public.security_events FOR SELECT TO cjb_backend USING (true);
CREATE POLICY cjb_backend_insert ON public.security_events FOR INSERT TO cjb_backend WITH CHECK (true);
