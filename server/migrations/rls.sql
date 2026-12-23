-- Applied to EVERY project after its migrations, on every `npm run migrate` (idempotent).
--
-- Row Level Security on every table:
--  * Supabase's API roles (anon, authenticated) get no grants and no policies, so the
--    Supabase REST/GraphQL APIs expose nothing, even with the public anon key.
--  * The backend connects as cjb_backend, the only role with a policy. Give it a password per project
--    with `npm run setup-backend-role` (each project gets its own password).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cjb_backend') THEN CREATE ROLE cjb_backend NOLOGIN; END IF;
END $$;

GRANT USAGE ON SCHEMA public TO cjb_backend;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN EXECUTE 'GRANT USAGE ON SCHEMA extensions TO cjb_backend'; END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cjb_backend;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cjb_backend;
REVOKE ALL ON public.schema_migrations FROM cjb_backend;
ALTER ROLE cjb_backend SET search_path = public, extensions;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
    EXECUTE format('DROP POLICY IF EXISTS cjb_backend_all ON public.%I', t.tablename);
    IF t.tablename <> 'schema_migrations' THEN
      EXECUTE format('CREATE POLICY cjb_backend_all ON public.%I FOR ALL TO cjb_backend USING (true) WITH CHECK (true)', t.tablename);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON public.%I FROM anon', t.tablename); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t.tablename); END IF;
  END LOOP;
END $$;
