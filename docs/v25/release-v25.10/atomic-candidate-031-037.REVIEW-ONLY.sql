-- V25.10 REVIEW ONLY: atomic migration candidate. NOT AUTHORIZED FOR PRODUCTION.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path=pg_catalog;
SET LOCAL createrole_self_grant='';
DO $v2510$ BEGIN IF current_setting('ketso.v2510_release_approved',true) IS DISTINCT FROM 'confirmed-change-window' OR current_setting('ketso.v2510_target_database',true) IS DISTINCT FROM current_database() OR current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND NOT rolsuper AND rolcreaterole AND has_database_privilege(current_user,current_database(),'CREATE')) THEN RAISE EXCEPTION 'V25.10 review-only migration: approval, target or restricted administrator not verified'; END IF; END $v2510$;
DO $v2510$ BEGIN IF EXISTS(SELECT 1 FROM (
-- V25.10 SAFE READ-ONLY, single SELECT, no business record contents or secrets.
-- Run on intended Aiven database in Beekeeper. Do not execute migration files.
WITH
proposed(name) AS (VALUES ('ketso_academy_app'),('ketso_academy_identity_operator'),
 ('ketso_academy_identity_owner'),('ketso_academy_assessment_owner'),('ketso_monitor_reader')),
pilot_schema(name) AS (VALUES ('ketso_academy_security_v25'),('ketso_academy_assessment_v255')),
ns AS (SELECT * FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'),
ns_acl AS (
 SELECT n.oid,n.nspname,a.privilege_type FROM ns n
 CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE a.grantee=0
),
open_ns AS (SELECT oid FROM ns_acl WHERE privilege_type='USAGE'),
rel AS (SELECT c.*,n.nspname FROM pg_class c JOIN ns n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f','S')),
public_rel AS (
 SELECT r.nspname||'.'||r.relname AS obj,a.privilege_type
 FROM rel r JOIN open_ns n ON n.oid=r.relnamespace
 CROSS JOIN LATERAL aclexplode(coalesce(r.relacl,acldefault(CASE WHEN r.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,r.relowner))) a
 WHERE a.grantee=0
 UNION
 SELECT r.nspname||'.'||r.relname||'.'||t.attname,a.privilege_type
 FROM rel r JOIN open_ns n ON n.oid=r.relnamespace JOIN pg_attribute t ON t.attrelid=r.oid
 CROSS JOIN LATERAL aclexplode(t.attacl) a WHERE t.attnum>0 AND NOT t.attisdropped AND a.grantee=0
),
public_routines AS (
 SELECT n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' AS obj,p.prosecdef
 FROM pg_proc p JOIN ns n ON n.oid=p.pronamespace JOIN open_ns o ON o.oid=n.oid
 CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
),
findings(severity,check_name,object_name) AS (
 SELECT 'BLOCK','proposed_role_already_exists',rolname::text FROM pg_roles WHERE rolname IN (SELECT name FROM proposed)
 UNION ALL SELECT 'REVIEW','backup_role_already_exists',rolname::text FROM pg_roles WHERE rolname='ketso_backup_reader'
 UNION ALL SELECT 'BLOCK','proposed_schema_already_exists',nspname::text FROM ns WHERE nspname IN (SELECT name FROM pilot_schema)
 UNION ALL SELECT 'BLOCK','PUBLIC_schema_create',nspname::text FROM ns_acl WHERE privilege_type='CREATE'
 UNION ALL SELECT 'BLOCK','PUBLIC_relation_or_column_or_sequence_access',obj||' ['||privilege_type||']' FROM public_rel
 UNION ALL SELECT CASE WHEN prosecdef THEN 'BLOCK' ELSE 'REVIEW' END,'PUBLIC_routine_execute',obj FROM public_routines
 UNION ALL SELECT 'BLOCK','PUBLIC_database_create',current_database()::text FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CREATE'
 UNION ALL SELECT 'REVIEW','PUBLIC_database_temp',current_database()::text FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='TEMPORARY'
 UNION ALL SELECT 'REVIEW','PUBLIC_explicit_default_acl',pg_get_userbyid(d.defaclrole)||':'||coalesce(n.nspname,'all schemas')||':'||d.defaclobjtype::text||':'||a.privilege_type FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE a.grantee=0
 UNION ALL SELECT 'REVIEW','RLS_requires_complete_backup_review',nspname||'.'||relname FROM rel WHERE relrowsecurity
 UNION ALL SELECT 'REVIEW','foreign_table_or_large_object_backup_review',nspname||'.'||relname FROM rel WHERE relkind='f'
 UNION ALL SELECT 'REVIEW','foreign_table_or_large_object_backup_review','large objects exist (content not queried)' WHERE EXISTS(SELECT 1 FROM pg_largeobject_metadata)
 UNION ALL SELECT 'REVIEW','migration_executor_needs_createrole_and_database_create',current_user::text FROM pg_roles WHERE rolname=current_user AND NOT (rolsuper OR rolcreaterole AND has_database_privilege(current_user,current_database(),'CREATE'))
),
grouped AS (
 SELECT severity,check_name,count(*)::int AS finding_count,(array_agg(DISTINCT object_name ORDER BY object_name))[1:20] AS examples FROM findings GROUP BY severity,check_name
)
SELECT severity,check_name,finding_count,examples FROM grouped
UNION ALL SELECT 'INFO','database_and_version',1,ARRAY[current_database()::text,current_setting('server_version')]
UNION ALL SELECT 'INFO','current_executor',1,ARRAY[current_user::text,'createrole='||rolcreaterole,'superuser='||rolsuper,'database_create='||has_database_privilege(current_user,current_database(),'CREATE')] FROM pg_roles WHERE rolname=current_user
UNION ALL SELECT 'INFO','non_system_relation_inventory',count(*)::int,ARRAY['tables, views, foreign tables and sequences; contents not queried'] FROM rel
UNION ALL SELECT 'INFO','legacy_runtime_role_flags',count(*)::int,coalesce(array_agg(rolname||': login='||rolcanlogin||', super='||rolsuper||', createrole='||rolcreaterole||', bypassrls='||rolbypassrls ORDER BY rolname),ARRAY[]::text[]) FROM pg_roles WHERE rolname IN ('web_ro','web_rw','zapier_user','avnadmin')
UNION ALL SELECT 'INFO','legacy_effective_relation_privileges:'||r.rolname,count(*)::int,ARRAY['readable objects='||count(*) FILTER(WHERE has_schema_privilege(r.oid,t.relnamespace,'USAGE') AND has_any_column_privilege(r.oid,t.oid,'SELECT')),'writable objects='||count(*) FILTER(WHERE has_schema_privilege(r.oid,t.relnamespace,'USAGE') AND (has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE') OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE')))] FROM pg_roles r CROSS JOIN rel t WHERE r.rolname IN ('web_ro','web_rw','zapier_user') AND t.relkind IN ('r','p','v','m','f') GROUP BY r.rolname
UNION ALL SELECT 'INFO','legacy_role_memberships',count(*)::int,coalesce(array_agg(pg_get_userbyid(m.member)||' -> '||pg_get_userbyid(m.roleid)||' [admin='||m.admin_option||', inherit='||m.inherit_option||', set='||m.set_option||']' ORDER BY pg_get_userbyid(m.member),pg_get_userbyid(m.roleid)),ARRAY[]::text[]) FROM pg_auth_members m WHERE pg_get_userbyid(m.member) IN ('web_ro','web_rw','zapier_user','avnadmin')
UNION ALL SELECT 'INFO','extension_inventory',count(*)::int,coalesce(array_agg(extname||':'||extversion ORDER BY extname),ARRAY[]::text[]) FROM pg_extension
ORDER BY severity,check_name
) audit WHERE severity='BLOCK') THEN RAISE EXCEPTION 'V25.10 pre-migration permission audit blocked'; END IF; END $v2510$;

-- 031_ketso_staff_pilot_security_v25.sql
-- V25.1 LOCAL REVIEW ONLY. Deliberately separate security metadata from existing
-- public and V23 registries. No live execution/provisioning without approval.
-- A fresh migration fails if either the schema or role already exists.
CREATE ROLE ketso_academy_app NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
CREATE SCHEMA ketso_academy_security_v25;
REVOKE ALL ON SCHEMA ketso_academy_security_v25 FROM PUBLIC;
CREATE TABLE ketso_academy_security_v25.staff_account (
  id uuid PRIMARY KEY,
  organisation_key text NOT NULL CHECK (organisation_key = 'plant_n_boom'),
  staff_registry_ref text NOT NULL CHECK (length(staff_registry_ref) BETWEEN 1 AND 128),
  login_name text NOT NULL UNIQUE CHECK (login_name = lower(trim(login_name)) AND length(login_name) BETWEEN 1 AND 254),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('learner','tutor','admin')),
  enabled boolean NOT NULL DEFAULT false,
  UNIQUE (organisation_key, staff_registry_ref)
);
CREATE TABLE ketso_academy_security_v25.staff_session (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  account_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON ketso_academy_security_v25.staff_session (account_id, expires_at);
CREATE TABLE ketso_academy_security_v25.audit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  event_type text NOT NULL CHECK (event_type IN ('login','logout','ai_request')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
-- Application can read only; an authorised operator may turn off the AI
-- without restarting the shared Render service.
CREATE TABLE ketso_academy_security_v25.pilot_control (
  singleton boolean PRIMARY KEY CHECK (singleton),
  ai_enabled boolean NOT NULL DEFAULT false
);
INSERT INTO ketso_academy_security_v25.pilot_control (singleton) VALUES (true);
CREATE TABLE ketso_academy_security_v25.ai_daily_usage (
  usage_day date NOT NULL,
  scope text NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  PRIMARY KEY (usage_day, scope)
);
REVOKE ALL ON ALL TABLES IN SCHEMA ketso_academy_security_v25 FROM PUBLIC;
GRANT USAGE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_app;
GRANT SELECT ON ketso_academy_security_v25.staff_account, ketso_academy_security_v25.pilot_control TO ketso_academy_app;
GRANT SELECT, INSERT, DELETE ON ketso_academy_security_v25.staff_session TO ketso_academy_app;
GRANT INSERT ON ketso_academy_security_v25.audit_event TO ketso_academy_app;
GRANT SELECT, INSERT, UPDATE ON ketso_academy_security_v25.ai_daily_usage TO ketso_academy_app;
-- Before enabling LOGIN, inspect PUBLIC/inherited grants and accessible
-- SECURITY DEFINER functions in the existing schemas. This migration cannot
-- guarantee isolation from permissions granted to PUBLIC elsewhere.


-- 032_ketso_staff_pilot_monitoring_v25_3.sql
-- V25.3 LOCAL REVIEW ONLY. Prerequisite: 031 V25.1 security migration.
-- No live execution/provisioning until approved. New objects only in pilot schema.
CREATE ROLE ketso_monitor_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
CREATE TABLE ketso_academy_security_v25.ai_budget_policy (
  singleton boolean PRIMARY KEY CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  model text NOT NULL DEFAULT '',
  max_input_tokens integer NOT NULL DEFAULT 1 CHECK (max_input_tokens BETWEEN 1 AND 1000000),
  max_output_tokens integer NOT NULL DEFAULT 1 CHECK (max_output_tokens BETWEEN 1 AND 4000),
  input_micro_usd_per_million bigint NOT NULL DEFAULT 1 CHECK (input_micro_usd_per_million BETWEEN 1 AND 1000000000),
  output_micro_usd_per_million bigint NOT NULL DEFAULT 1 CHECK (output_micro_usd_per_million BETWEEN 1 AND 1000000000),
  account_daily_micro_usd bigint NOT NULL DEFAULT 1 CHECK (account_daily_micro_usd BETWEEN 1 AND 1000000000),
  global_daily_micro_usd bigint NOT NULL DEFAULT 1 CHECK (global_daily_micro_usd BETWEEN 1 AND 1000000000),
  global_monthly_micro_usd bigint NOT NULL DEFAULT 1 CHECK (global_monthly_micro_usd BETWEEN 1 AND 10000000000),
  CHECK (NOT enabled OR model ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  CHECK (account_daily_micro_usd <= global_daily_micro_usd AND global_daily_micro_usd <= global_monthly_micro_usd)
);
INSERT INTO ketso_academy_security_v25.ai_budget_policy(singleton) VALUES (true);
CREATE TABLE ketso_academy_security_v25.ai_budget_usage (
  period_kind text NOT NULL CHECK(period_kind IN ('day','month')),
  period_start date NOT NULL,
  scope text NOT NULL CHECK(scope='global' OR scope ~ '^account:[a-f0-9-]{36}$'),
  reserved_micro_usd bigint NOT NULL CHECK(reserved_micro_usd > 0),
  PRIMARY KEY(period_kind,period_start,scope),
  CHECK(period_kind='day' OR (scope='global' AND extract(day from period_start)=1))
);
REVOKE ALL ON ketso_academy_security_v25.ai_budget_policy,ketso_academy_security_v25.ai_budget_usage FROM PUBLIC;
GRANT SELECT ON ketso_academy_security_v25.ai_budget_policy TO ketso_academy_app;
GRANT SELECT,INSERT,UPDATE ON ketso_academy_security_v25.ai_budget_usage TO ketso_academy_app;
-- Fixed, aggregate-only view. No identities, prompts, keys, or document data.
-- Owner is the reviewed migration operator; monitor role receives only SELECT on view.
CREATE VIEW ketso_academy_security_v25.pilot_monitor_summary WITH (security_barrier=true) AS
SELECT c.ai_enabled AS ai_switch_enabled, p.enabled AS budget_config_enabled,
       COALESCE(d.request_count,0)::integer AS daily_requests,
       COALESCE(b.reserved_micro_usd,0)::bigint AS daily_reserved_micro_usd,
       p.global_daily_micro_usd AS daily_limit_micro_usd,
       COALESCE(m.reserved_micro_usd,0)::bigint AS monthly_reserved_micro_usd,
       p.global_monthly_micro_usd AS monthly_limit_micro_usd
FROM ketso_academy_security_v25.pilot_control c
JOIN ketso_academy_security_v25.ai_budget_policy p USING(singleton)
LEFT JOIN ketso_academy_security_v25.ai_daily_usage d ON d.scope='global' AND d.usage_day=(now() AT TIME ZONE 'UTC')::date
LEFT JOIN ketso_academy_security_v25.ai_budget_usage b ON b.scope='global' AND b.period_kind='day' AND b.period_start=(now() AT TIME ZONE 'UTC')::date
LEFT JOIN ketso_academy_security_v25.ai_budget_usage m ON m.scope='global' AND m.period_kind='month' AND m.period_start=date_trunc('month',now() AT TIME ZONE 'UTC')::date
WHERE c.singleton=true;
REVOKE ALL ON ketso_academy_security_v25.pilot_monitor_summary FROM PUBLIC;
GRANT USAGE ON SCHEMA ketso_academy_security_v25 TO ketso_monitor_reader;
GRANT SELECT ON ketso_academy_security_v25.pilot_monitor_summary TO ketso_monitor_reader;
-- Do not grant pg_monitor or pg_read_all_data; audit inherited/PUBLIC relation,
-- column, sequence, routine, schema and database access before enabling LOGIN.


-- 033_ketso_staff_access_v25_4.sql
-- LOCAL REVIEW ONLY. Apply after 031 and 032 to an approved isolated staging/fixture.
CREATE ROLE ketso_academy_identity_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT ketso_academy_identity_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
CREATE ROLE ketso_academy_identity_operator NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
CREATE TABLE ketso_academy_security_v25.staff_identity_approval (
  account_id uuid PRIMARY KEY REFERENCES ketso_academy_security_v25.staff_account(id),
  approved_role text NOT NULL CHECK (approved_role IN ('learner','tutor','admin')),
  verification_ref text NOT NULL CHECK (length(verification_ref) BETWEEN 1 AND 128),
  approved boolean NOT NULL DEFAULT false,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_security_v25.staff_access_code (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  account_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  kind text NOT NULL CHECK (kind IN ('invite','reset')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  cancelled_at timestamptz
);
CREATE UNIQUE INDEX staff_access_one_pending ON ketso_academy_security_v25.staff_access_code(account_id)
  WHERE used_at IS NULL AND cancelled_at IS NULL;
CREATE TABLE ketso_academy_security_v25.staff_access_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  event_type text NOT NULL CHECK (event_type IN ('identity_approved','invite_issued','reset_issued','credential_claimed','account_disabled','sessions_revoked','tutor_assigned','tutor_unassigned')),
  actor_db_role text NOT NULL DEFAULT session_user,
  related_account_id uuid REFERENCES ketso_academy_security_v25.staff_account(id),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_security_v25.staff_tutor_assignment (
  tutor_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  learner_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
  PRIMARY KEY (tutor_id,learner_id),
  CHECK (tutor_id<>learner_id)
);
REVOKE ALL ON ketso_academy_security_v25.staff_identity_approval,ketso_academy_security_v25.staff_access_code,ketso_academy_security_v25.staff_access_audit,ketso_academy_security_v25.staff_tutor_assignment FROM PUBLIC;
-- New identities require explicit approval; no legacy enabled account is grandfathered.
UPDATE ketso_academy_security_v25.staff_account SET enabled=false;
DELETE FROM ketso_academy_security_v25.staff_session;
GRANT USAGE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_identity_operator;
GRANT SELECT(account_id,approved_role,approved) ON ketso_academy_security_v25.staff_identity_approval TO ketso_academy_app;
GRANT SELECT ON ketso_academy_security_v25.staff_tutor_assignment TO ketso_academy_app;
REVOKE SELECT,INSERT,DELETE ON ketso_academy_security_v25.staff_session FROM ketso_academy_app;
ALTER TABLE ketso_academy_security_v25.staff_session ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();

CREATE FUNCTION ketso_academy_security_v25.approve_staff_identity(p_ref text,p_login text,p_role text,p_verification text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE aid uuid;
BEGIN
  IF p_ref IS NULL OR length(p_ref) NOT BETWEEN 1 AND 128 OR p_ref<>btrim(p_ref) OR p_ref ~ '[[:cntrl:]]'
     OR p_login IS NULL OR length(p_login)>254 OR p_login !~ '^([a-z0-9][a-z0-9._-]{2,63}|[a-z0-9][a-z0-9._+%-]{0,63}@[a-z0-9][a-z0-9.-]{0,184}[.][a-z]{2,63})$'
     OR p_role IS NULL OR p_role NOT IN ('learner','tutor','admin')
     OR p_verification IS NULL OR length(p_verification) NOT BETWEEN 1 AND 128 OR p_verification ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid identity approval' USING ERRCODE='22023';
  END IF;
  -- Explicit reapproval also invalidates credentials, assignments and sessions.
  INSERT INTO ketso_academy_security_v25.staff_account AS a(id,organisation_key,staff_registry_ref,login_name,password_hash,role,enabled)
    VALUES(gen_random_uuid(),'plant_n_boom',p_ref,p_login,'disabled',p_role,false)
    ON CONFLICT(organisation_key,staff_registry_ref) DO UPDATE SET login_name=EXCLUDED.login_name,role=EXCLUDED.role,enabled=false,password_hash='disabled'
    RETURNING a.id INTO aid;
  INSERT INTO ketso_academy_security_v25.staff_identity_approval(account_id,approved_role,verification_ref,approved)
    VALUES(aid,p_role,p_verification,true)
    ON CONFLICT(account_id) DO UPDATE SET approved_role=EXCLUDED.approved_role,verification_ref=EXCLUDED.verification_ref,approved=true,verified_at=now();
  DELETE FROM ketso_academy_security_v25.staff_session WHERE account_id=aid;
  UPDATE ketso_academy_security_v25.staff_access_code SET cancelled_at=clock_timestamp() WHERE account_id=aid AND used_at IS NULL AND cancelled_at IS NULL;
  DELETE FROM ketso_academy_security_v25.staff_tutor_assignment WHERE tutor_id=aid OR learner_id=aid;
  INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type) VALUES(aid,'identity_approved');
  RETURN aid;
END $$;

CREATE FUNCTION ketso_academy_security_v25.issue_staff_code(p_ref text,p_kind text,p_hash text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a ketso_academy_security_v25.staff_account%ROWTYPE; expiry timestamptz;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('invite','reset') OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid issuance' USING ERRCODE='22023'; END IF;
  SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE organisation_key='plant_n_boom' AND staff_registry_ref=p_ref FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_identity_approval WHERE account_id=a.id AND approved AND approved_role=a.role) THEN
    RAISE EXCEPTION 'Identity not approved' USING ERRCODE='22023';
  END IF;
  -- Invite for a newly approved identity; reset for a previously activated one.
  IF (p_kind='invite' AND a.password_hash<>'disabled') OR (p_kind='reset' AND a.password_hash='disabled') THEN
    RAISE EXCEPTION 'Choose the correct credential workflow' USING ERRCODE='22023';
  END IF;
  expiry:=clock_timestamp()+CASE WHEN p_kind='invite' THEN interval '72 hours' ELSE interval '1 hour' END;
  UPDATE ketso_academy_security_v25.staff_account SET enabled=false WHERE id=a.id;
  DELETE FROM ketso_academy_security_v25.staff_session WHERE account_id=a.id;
  UPDATE ketso_academy_security_v25.staff_access_code SET cancelled_at=clock_timestamp() WHERE account_id=a.id AND used_at IS NULL AND cancelled_at IS NULL;
  INSERT INTO ketso_academy_security_v25.staff_access_code(code_hash,account_id,kind,expires_at) VALUES(p_hash,a.id,p_kind,expiry);
  INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type) VALUES(a.id,p_kind||'_issued');
  RETURN expiry;
END $$;

CREATE FUNCTION ketso_academy_security_v25.claim_staff_code(p_hash text,p_password_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE aid uuid; a ketso_academy_security_v25.staff_account%ROWTYPE; claim ketso_academy_security_v25.staff_access_code%ROWTYPE;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' OR p_password_hash IS NULL OR p_password_hash !~ '^scrypt-v1\$[0-9a-f]{32}\$[0-9a-f]{64}$' THEN RETURN false; END IF;
  SELECT account_id INTO aid FROM ketso_academy_security_v25.staff_access_code WHERE code_hash=p_hash;
  IF NOT FOUND THEN RETURN false; END IF;
  -- All lifecycle operations lock account first, then inspect/revoke code/session.
  SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE id=aid FOR UPDATE;
  SELECT * INTO claim FROM ketso_academy_security_v25.staff_access_code WHERE code_hash=p_hash FOR UPDATE;
  IF NOT FOUND OR claim.used_at IS NOT NULL OR claim.cancelled_at IS NOT NULL OR claim.expires_at<=clock_timestamp()
     OR a.enabled OR NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_identity_approval WHERE account_id=aid AND approved AND approved_role=a.role) THEN RETURN false; END IF;
  UPDATE ketso_academy_security_v25.staff_account SET password_hash=p_password_hash,enabled=true WHERE id=aid;
  UPDATE ketso_academy_security_v25.staff_access_code SET used_at=clock_timestamp() WHERE code_hash=p_hash;
  DELETE FROM ketso_academy_security_v25.staff_session WHERE account_id=aid;
  INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type) VALUES(aid,'credential_claimed');
  RETURN true;
END $$;

CREATE FUNCTION ketso_academy_security_v25.open_staff_session(p_id uuid,p_verified_hash text,p_session_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a ketso_academy_security_v25.staff_account%ROWTYPE;
BEGIN
  IF p_session_hash IS NULL OR p_session_hash !~ '^[0-9a-f]{64}$' OR p_verified_hash IS NULL THEN RETURN false; END IF;
  SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR NOT a.enabled OR a.password_hash<>p_verified_hash OR a.password_hash !~ '^scrypt-v1\$[0-9a-f]{32}\$[0-9a-f]{64}$'
     OR NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_identity_approval WHERE account_id=p_id AND approved AND approved_role=a.role) THEN RETURN false; END IF;
  -- At most one active session per identity. Login on another device signs out the first.
  DELETE FROM ketso_academy_security_v25.staff_session WHERE account_id=p_id;
  INSERT INTO ketso_academy_security_v25.staff_session(token_hash,account_id,expires_at) VALUES(p_session_hash,p_id,clock_timestamp()+interval '8 hours');
  INSERT INTO ketso_academy_security_v25.audit_event(account_id,event_type) VALUES(p_id,'login');
  RETURN true;
END $$;

-- Read identity and renew only the 30-minute idle window, never absolute expiry.
CREATE FUNCTION ketso_academy_security_v25.read_staff_session(p_hash text)
RETURNS TABLE(id uuid,staff_registry_ref text,organisation_key text,role text,enabled boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  UPDATE ketso_academy_security_v25.staff_session s SET last_seen_at=clock_timestamp()
  FROM ketso_academy_security_v25.staff_account a JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id
  WHERE s.token_hash=p_hash AND s.account_id=a.id AND s.expires_at>clock_timestamp()
    AND s.last_seen_at>clock_timestamp()-interval '30 minutes'
    AND a.enabled AND i.approved AND i.approved_role=a.role
  RETURNING a.id,a.staff_registry_ref,a.organisation_key,a.role,a.enabled
$$;

CREATE FUNCTION ketso_academy_security_v25.close_staff_session(p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE aid uuid;
BEGIN
  DELETE FROM ketso_academy_security_v25.staff_session WHERE token_hash=p_hash RETURNING account_id INTO aid;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO ketso_academy_security_v25.audit_event(account_id,event_type) VALUES(aid,'logout');
  RETURN true;
END $$;

CREATE FUNCTION ketso_academy_security_v25.revoke_staff_access(p_ref text,p_disable boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE aid uuid;
BEGIN
  IF p_disable IS NULL THEN RETURN false; END IF;
  SELECT id INTO aid FROM ketso_academy_security_v25.staff_account WHERE organisation_key='plant_n_boom' AND staff_registry_ref=p_ref FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM ketso_academy_security_v25.staff_session WHERE account_id=aid;
  IF p_disable THEN
    UPDATE ketso_academy_security_v25.staff_account SET enabled=false,password_hash='disabled' WHERE id=aid;
    UPDATE ketso_academy_security_v25.staff_identity_approval SET approved=false WHERE account_id=aid;
    UPDATE ketso_academy_security_v25.staff_access_code SET cancelled_at=clock_timestamp() WHERE account_id=aid AND used_at IS NULL AND cancelled_at IS NULL;
    DELETE FROM ketso_academy_security_v25.staff_tutor_assignment WHERE tutor_id=aid OR learner_id=aid;
  END IF;
  INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type) VALUES(aid,CASE WHEN p_disable THEN 'account_disabled' ELSE 'sessions_revoked' END);
  RETURN true;
END $$;

CREATE FUNCTION ketso_academy_security_v25.set_staff_tutor_assignment(p_tutor_ref text,p_learner_ref text,p_active boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE tid uuid; lid uuid;
BEGIN
  IF p_active IS NULL THEN RETURN false; END IF;
  -- Same ordering for all assignments; lifecycle operations lock the same accounts.
  PERFORM id FROM ketso_academy_security_v25.staff_account WHERE staff_registry_ref IN (p_tutor_ref,p_learner_ref) ORDER BY id FOR UPDATE;
  SELECT a.id INTO tid FROM ketso_academy_security_v25.staff_account a JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id WHERE a.staff_registry_ref=p_tutor_ref AND a.role IN ('tutor','admin') AND i.approved AND i.approved_role=a.role;
  SELECT a.id INTO lid FROM ketso_academy_security_v25.staff_account a JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id WHERE a.staff_registry_ref=p_learner_ref AND a.role='learner' AND i.approved AND i.approved_role=a.role;
  IF tid IS NULL OR lid IS NULL OR tid=lid THEN RETURN false; END IF;
  IF p_active THEN INSERT INTO ketso_academy_security_v25.staff_tutor_assignment VALUES(tid,lid) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM ketso_academy_security_v25.staff_tutor_assignment WHERE tutor_id=tid AND learner_id=lid; END IF;
  INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type,related_account_id) VALUES(tid,CASE WHEN p_active THEN 'tutor_assigned' ELSE 'tutor_unassigned' END,lid);
  RETURN true;
END $$;

CREATE FUNCTION ketso_academy_security_v25.list_staff_identities()
RETURNS TABLE(staff_registry_ref text,login_name text,role text,approved boolean,enabled boolean,assigned_learners bigint)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT a.staff_registry_ref,a.login_name,a.role,coalesce(i.approved AND i.approved_role=a.role,false),a.enabled,
    (SELECT count(*) FROM ketso_academy_security_v25.staff_tutor_assignment t WHERE t.tutor_id=a.id)
  FROM ketso_academy_security_v25.staff_account a LEFT JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id ORDER BY a.login_name
$$;

REVOKE ALL ON FUNCTION ketso_academy_security_v25.approve_staff_identity(text,text,text,text),ketso_academy_security_v25.issue_staff_code(text,text,text),ketso_academy_security_v25.revoke_staff_access(text,boolean),ketso_academy_security_v25.set_staff_tutor_assignment(text,text,boolean),ketso_academy_security_v25.list_staff_identities(),ketso_academy_security_v25.claim_staff_code(text,text),ketso_academy_security_v25.open_staff_session(uuid,text,text),ketso_academy_security_v25.read_staff_session(text),ketso_academy_security_v25.close_staff_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ketso_academy_security_v25.approve_staff_identity(text,text,text,text),ketso_academy_security_v25.issue_staff_code(text,text,text),ketso_academy_security_v25.revoke_staff_access(text,boolean),ketso_academy_security_v25.set_staff_tutor_assignment(text,text,boolean),ketso_academy_security_v25.list_staff_identities() TO ketso_academy_identity_operator;
GRANT EXECUTE ON FUNCTION ketso_academy_security_v25.claim_staff_code(text,text),ketso_academy_security_v25.open_staff_session(uuid,text,text),ketso_academy_security_v25.read_staff_session(text),ketso_academy_security_v25.close_staff_session(text) TO ketso_academy_app;
-- Narrow non-login definer owner, not the database administrator. Transfer is
-- intentionally a release gate on managed Aiven: migration executor needs SET
-- membership/ownership transfer rights. Reject partial application.
GRANT USAGE,CREATE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_identity_owner;
GRANT SELECT,INSERT,UPDATE ON ketso_academy_security_v25.staff_account,ketso_academy_security_v25.staff_identity_approval,ketso_academy_security_v25.staff_access_code TO ketso_academy_identity_owner;
GRANT SELECT,INSERT,UPDATE,DELETE ON ketso_academy_security_v25.staff_session TO ketso_academy_identity_owner;
GRANT SELECT,INSERT,DELETE ON ketso_academy_security_v25.staff_tutor_assignment TO ketso_academy_identity_owner;
GRANT INSERT ON ketso_academy_security_v25.staff_access_audit,ketso_academy_security_v25.audit_event TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.approve_staff_identity(text,text,text,text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.issue_staff_code(text,text,text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.claim_staff_code(text,text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.open_staff_session(uuid,text,text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.read_staff_session(text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.close_staff_session(text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.revoke_staff_access(text,boolean) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.set_staff_tutor_assignment(text,text,boolean) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.list_staff_identities() OWNER TO ketso_academy_identity_owner;
REVOKE CREATE ON SCHEMA ketso_academy_security_v25 FROM ketso_academy_identity_owner;


-- 034_ketso_checklist_assessment_v25_5.sql
-- V25.5 LOCAL ONLY. Requires 031-033, never run in production without approval.
CREATE ROLE ketso_academy_assessment_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT ketso_academy_assessment_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
CREATE SCHEMA ketso_academy_assessment_v255;
REVOKE ALL ON SCHEMA ketso_academy_assessment_v255 FROM PUBLIC;
CREATE TABLE ketso_academy_assessment_v255.checklist (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE NOT NULL, owner_id uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.checklist_version (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), checklist_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.checklist(id), version int NOT NULL CHECK(version>0),
 title text NOT NULL, criteria jsonb NOT NULL, learning jsonb NOT NULL DEFAULT '{"materials":[],"questions":[]}',
 source jsonb NOT NULL DEFAULT '{}', state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','published')),
 published_at timestamptz, published_by uuid, UNIQUE(checklist_id,version)
);
CREATE UNIQUE INDEX one_checklist_draft ON ketso_academy_assessment_v255.checklist_version(checklist_id) WHERE state='draft';
CREATE TABLE ketso_academy_assessment_v255.asset (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid, kind text NOT NULL CHECK(kind IN ('material','document','reference')),
 filename text NOT NULL, media_type text NOT NULL CHECK(media_type IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
 content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 2097152), sha256 text NOT NULL,
 extraction jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.assignment (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tutor_id uuid NOT NULL, version_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.checklist_version(id), title text NOT NULL,
 reference_asset_id uuid REFERENCES ketso_academy_assessment_v255.asset(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.participant (
 assignment_id uuid REFERENCES ketso_academy_assessment_v255.assignment(id), learner_id uuid NOT NULL, PRIMARY KEY(assignment_id,learner_id)
);
CREATE TABLE ketso_academy_assessment_v255.submission (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), assignment_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.assignment(id), revision int NOT NULL CHECK(revision BETWEEN 1 AND 4),
 asset_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.asset(id), uploaded_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 ai_entries jsonb NOT NULL DEFAULT '{}', tutor_entries jsonb NOT NULL DEFAULT '{}', finalized_at timestamptz, finalized_by uuid,
 UNIQUE(assignment_id,revision)
);
CREATE TABLE ketso_academy_assessment_v255.self_assessment (
 submission_id uuid REFERENCES ketso_academy_assessment_v255.submission(id), learner_id uuid NOT NULL, entries jsonb NOT NULL DEFAULT '{}', submitted_at timestamptz,
 PRIMARY KEY(submission_id,learner_id)
);
CREATE TABLE ketso_academy_assessment_v255.quiz_attempt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), assignment_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.assignment(id), learner_id uuid NOT NULL,
 answers jsonb NOT NULL, automatic_feedback jsonb NOT NULL, tutor_feedback jsonb, submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ketso_academy_assessment_v255.improvement_action (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), submission_id uuid NOT NULL REFERENCES ketso_academy_assessment_v255.submission(id), criterion int NOT NULL,
 learner_id uuid NOT NULL, instruction text NOT NULL, due_on date NOT NULL, state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','submitted','closed')),
 reflection text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz
);
CREATE TABLE ketso_academy_assessment_v255.audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL, action text NOT NULL, target_id uuid, occurred_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ALL TABLES IN SCHEMA ketso_academy_assessment_v255 FROM PUBLIC;

-- Internal helpers. All functions use fixed schema names and pg_catalog search_path.
CREATE FUNCTION ketso_academy_assessment_v255.fail(msg text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION '%',msg USING ERRCODE='P0001'; END $$;
CREATE FUNCTION ketso_academy_assessment_v255.is_tutor(p_role text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT p_role IN ('admin','tutor')
$$;
CREATE FUNCTION ketso_academy_assessment_v255.assigned(p_tutor uuid,p_learner uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(
 SELECT 1 FROM ketso_academy_security_v25.staff_tutor_assignment t
 JOIN ketso_academy_security_v25.staff_account a ON a.id=t.learner_id
 JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id AND i.approved AND i.approved_role=a.role
 JOIN ketso_academy_security_v25.staff_account b ON b.id=t.tutor_id
 JOIN ketso_academy_security_v25.staff_identity_approval j ON j.account_id=b.id AND j.approved AND j.approved_role=b.role
 WHERE t.tutor_id=p_tutor AND t.learner_id=p_learner AND a.enabled AND a.role='learner' AND b.enabled AND b.role IN ('tutor','admin') AND a.organisation_key='plant_n_boom' AND b.organisation_key='plant_n_boom')
$$;
CREATE FUNCTION ketso_academy_assessment_v255.can_access(p_actor uuid,p_role text,p_assignment uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.assignment a WHERE a.id=p_assignment
 AND ((a.tutor_id=p_actor AND ketso_academy_assessment_v255.is_tutor(p_role)
       AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=a.id AND NOT ketso_academy_assessment_v255.assigned(a.tutor_id,p.learner_id)))
 OR (p_role='learner' AND EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=a.id AND p.learner_id=p_actor)
       AND ketso_academy_assessment_v255.assigned(a.tutor_id,p_actor))))
$$;
CREATE FUNCTION ketso_academy_assessment_v255.all_submitted(p_submission uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.submission s WHERE s.id=p_submission
 AND EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=s.assignment_id)
 AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant p WHERE p.assignment_id=s.assignment_id AND NOT EXISTS(
 SELECT 1 FROM ketso_academy_assessment_v255.self_assessment m WHERE m.submission_id=s.id AND m.learner_id=p.learner_id AND m.submitted_at IS NOT NULL)))
$$;
CREATE FUNCTION ketso_academy_assessment_v255.complete(p_criteria jsonb,p_entries jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_criteria) c WHERE (c->>'active')::boolean AND NOT (p_entries ? (c->>'number')))
$$;
CREATE FUNCTION ketso_academy_assessment_v255.validate_version(p_criteria jsonb,p_learning jsonb,p_prior jsonb) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE c jsonb; q jsonb; m jsonb; prev jsonb; n int; seen int[]:='{}'; ids text[]:='{}'; maximum int:=0;
BEGIN
 IF jsonb_typeof(p_criteria) IS DISTINCT FROM 'array' OR jsonb_typeof(p_learning) IS DISTINCT FROM 'object' OR octet_length(p_criteria::text)>100000 OR octet_length(p_learning::text)>100000 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid checklist'); END IF;
 IF jsonb_array_length(p_criteria) NOT BETWEEN 1 AND 100 OR jsonb_typeof(p_learning->'questions') IS DISTINCT FROM 'array' OR jsonb_typeof(p_learning->'materials') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid checklist'); END IF;
 IF jsonb_array_length(p_learning->'questions')>40 OR jsonb_array_length(p_learning->'materials')>40 THEN PERFORM ketso_academy_assessment_v255.fail('Too many learning items'); END IF;
 SELECT coalesce(max((z->>'number')::int),0) INTO maximum FROM jsonb_array_elements(p_prior) z;
 FOR c IN SELECT value FROM jsonb_array_elements(p_criteria) LOOP
   IF jsonb_typeof(c->'number') IS DISTINCT FROM 'number' OR coalesce(c->>'number','') !~ '^[1-9][0-9]{0,3}$' OR jsonb_typeof(c->'active') IS DISTINCT FROM 'boolean'
      OR length(btrim(coalesce(c->>'chapter',''))) NOT BETWEEN 1 AND 200 OR length(btrim(coalesce(c->>'wording',''))) NOT BETWEEN 1 AND 1500 OR length(coalesce(c->>'instructions',''))>1500 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid criterion'); END IF;
   n:=(c->>'number')::int;
   IF n=ANY(seen) OR (n<=maximum AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_prior) z WHERE (z->>'number')::int=n)) THEN PERFORM ketso_academy_assessment_v255.fail('Permanent criterion numbers cannot be reused'); END IF;
   seen:=array_append(seen,n);
 END LOOP;
 FOR prev IN SELECT value FROM jsonb_array_elements(p_prior) LOOP
   IF NOT (prev->>'number')::int=ANY(seen) THEN PERFORM ketso_academy_assessment_v255.fail('Deactivate criteria instead of deleting them'); END IF;
 END LOOP;
 FOR q IN SELECT value FROM jsonb_array_elements(p_learning->'questions') LOOP
   IF coalesce(q->>'id','') !~ '^[a-zA-Z0-9_-]{1,60}$' OR (q->>'id')=ANY(ids) OR coalesce(q->>'type','') NOT IN ('multiple_choice','true_false','short_answer','scenario')
      OR length(btrim(coalesce(q->>'prompt',''))) NOT BETWEEN 1 AND 2000 OR length(btrim(coalesce(q->>'explanation',''))) NOT BETWEEN 1 AND 2000
      OR jsonb_typeof(q->'approved') IS DISTINCT FROM 'boolean' OR coalesce(q->>'origin','') NOT IN ('tutor','source_draft','ai_draft') THEN PERFORM ketso_academy_assessment_v255.fail('Invalid quiz question'); END IF;
   ids:=array_append(ids,q->>'id');
   IF q->>'type' IN ('multiple_choice','true_false') THEN
     IF jsonb_typeof(q->'options') IS DISTINCT FROM 'array' OR jsonb_typeof(q->'answer') IS DISTINCT FROM 'string' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid objective question'); END IF;
     IF jsonb_array_length(q->'options') NOT BETWEEN 2 AND 6 OR NOT (q->'options' @> jsonb_build_array(q->'answer')) OR EXISTS(SELECT 1 FROM jsonb_array_elements(q->'options') o WHERE jsonb_typeof(o)<>'string' OR length(o#>>'{}') NOT BETWEEN 1 AND 500) THEN PERFORM ketso_academy_assessment_v255.fail('Invalid answer options'); END IF;
     IF q->>'type'='true_false' AND (q->'options'<> '["True","False"]'::jsonb) THEN PERFORM ketso_academy_assessment_v255.fail('True/false options required'); END IF;
   ELSE
     IF length(btrim(coalesce(q->>'answer',''))) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Written answer needs review guidance'); END IF;
   END IF;
 END LOOP;
 FOR m IN SELECT value FROM jsonb_array_elements(p_learning->'materials') LOOP
   IF length(btrim(coalesce(m->>'title',''))) NOT BETWEEN 1 AND 200 OR coalesce(m->>'kind','') NOT IN ('link','video','text','file') OR jsonb_typeof(m->'enabled') IS DISTINCT FROM 'boolean' OR jsonb_typeof(m->'approved') IS DISTINCT FROM 'boolean' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid learning material'); END IF;
   IF m->>'kind' IN ('link','video') AND (coalesce(m->>'url','') !~ '^https://[^[:space:]<>]+$' OR length(m->>'url')>1008) THEN PERFORM ketso_academy_assessment_v255.fail('HTTPS links required'); END IF;
   IF m->>'kind'='text' AND length(btrim(coalesce(m->>'text',''))) NOT BETWEEN 1 AND 20000 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid learning text'); END IF;
   IF m->>'kind'='file' AND coalesce(m->>'asset_id','') !~ '^[a-f0-9-]{36}$' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid file reference'); END IF;
 END LOOP;
END $$;
CREATE FUNCTION ketso_academy_assessment_v255.validate_entry(p_entry jsonb,p_criteria jsonb,p_ai boolean DEFAULT false) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF jsonb_typeof(p_entry) IS DISTINCT FROM 'object' OR octet_length(p_entry::text)>16000 OR coalesce(p_entry->>'number','') !~ '^[1-9][0-9]{0,3}$'
 OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_criteria) c WHERE c->>'number'=p_entry->>'number' AND (c->>'active')::boolean)
 OR coalesce(p_entry->>'status','') NOT IN ('meets','partly_meets','missing')
 OR length(btrim(coalesce(p_entry->>'explanation',''))) NOT BETWEEN 1 AND 2000
 OR length(coalesce(p_entry->>'evidence',''))>2000 OR length(coalesce(p_entry->>'locator',''))>200
 OR length(coalesce(p_entry->>'improvement',''))>2000 OR length(coalesce(p_entry->>'question',''))>1000 OR length(coalesce(p_entry->>'uncertainty',''))>1000
 OR (p_entry->>'status'='meets' AND length(btrim(coalesce(p_entry->>'evidence','')))=0)
 OR (p_entry->>'status'<>'meets' AND length(btrim(coalesce(p_entry->>'improvement','')))=0) THEN PERFORM ketso_academy_assessment_v255.fail('Invalid assessment entry'); END IF;
 IF p_ai AND (coalesce(p_entry->>'verification','') NOT IN ('document_evidence','not_verified','not_found','unreadable') OR (p_entry->>'status'='meets' AND coalesce(p_entry->>'verification','')<>'document_evidence')
 OR (p_entry->>'status'='missing' AND coalesce(p_entry->>'verification','')<>'not_found')
 OR (p_entry->>'verification' IN ('not_verified','unreadable') AND length(btrim(coalesce(p_entry->>'uncertainty','')))=0)) THEN PERFORM ketso_academy_assessment_v255.fail('Invalid AI evidence status'); END IF;
END $$;

-- Binary assets. The app cannot read tables directly. Auth is bound to the hashed
-- live session, organisation, active role and assignment on every operation.
CREATE FUNCTION ketso_academy_assessment_v255.upload(p_hash text,p_kind text,p_assignment uuid,p_filename text,p_media text,p_bytes bytea,p_sha text,p_extraction jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; a ketso_academy_assessment_v255.assignment%ROWTYPE; latest ketso_academy_assessment_v255.submission%ROWTYPE; aid uuid; sid uuid; n int;
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 IF actor.organisation_key<>'plant_n_boom' THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 IF p_kind NOT IN ('material','document','reference') OR p_kind IS NULL OR length(p_filename) NOT BETWEEN 1 AND 180 OR p_filename ~ '[[:cntrl:]/\\]' OR p_media NOT IN ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document') OR octet_length(p_bytes) NOT BETWEEN 1 AND 2097152 OR p_sha !~ '^[0-9a-f]{64}$' OR p_sha<>encode(sha256(p_bytes),'hex') OR octet_length(p_extraction::text)>180000 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid document'); END IF;
 IF p_kind='material' THEN
   IF NOT ketso_academy_assessment_v255.is_tutor(actor.role) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 ELSE
   SELECT * INTO a FROM ketso_academy_assessment_v255.assignment WHERE id=p_assignment FOR UPDATE;
   IF NOT FOUND OR NOT ketso_academy_assessment_v255.can_access(actor.id,actor.role,p_assignment) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   IF p_kind='reference' AND actor.id<>a.tutor_id THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   IF p_kind='document' THEN
     SELECT * INTO latest FROM ketso_academy_assessment_v255.submission WHERE assignment_id=a.id ORDER BY revision DESC LIMIT 1;
     IF FOUND AND (latest.finalized_at IS NULL OR latest.revision>=4) THEN PERFORM ketso_academy_assessment_v255.fail('Previous assessment must be approved; maximum four versions'); END IF;
     n:=coalesce(latest.revision,0)+1;
     IF jsonb_typeof(p_extraction->'segments') IS DISTINCT FROM 'array' OR jsonb_typeof(p_extraction->'warnings') IS DISTINCT FROM 'array' OR jsonb_typeof(p_extraction->'complete') IS DISTINCT FROM 'boolean' THEN PERFORM ketso_academy_assessment_v255.fail('Document extraction required'); END IF;
   END IF;
 END IF;
 -- One shared pilot binary budget, serialized across assignments.
 PERFORM pg_advisory_xact_lock(255,34);
 IF (SELECT coalesce(sum(octet_length(content)),0) FROM ketso_academy_assessment_v255.asset)+octet_length(p_bytes)>15728640 THEN PERFORM ketso_academy_assessment_v255.fail('Pilot storage limit reached'); END IF;
 INSERT INTO ketso_academy_assessment_v255.asset(owner_id,kind,filename,media_type,content,sha256,extraction)
 VALUES(actor.id,p_kind,p_filename,p_media,p_bytes,p_sha,CASE WHEN p_kind='document' THEN p_extraction ELSE '{}'::jsonb END) RETURNING id INTO aid;
 IF p_kind='document' THEN
   INSERT INTO ketso_academy_assessment_v255.submission(assignment_id,revision,asset_id,uploaded_by) VALUES(a.id,n,aid,actor.id) RETURNING id INTO sid;
 ELSIF p_kind='reference' THEN UPDATE ketso_academy_assessment_v255.assignment SET reference_asset_id=aid WHERE id=a.id; END IF;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,'upload_'||p_kind,aid);
 RETURN jsonb_build_object('asset_id',aid,'submission_id',sid,'revision',n);
END $$;

CREATE FUNCTION ketso_academy_assessment_v255.download(p_hash text,p_asset uuid)
RETURNS TABLE(filename text,media_type text,content bytea) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; f ketso_academy_assessment_v255.asset%ROWTYPE; allowed boolean:=false;
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 SELECT * INTO f FROM ketso_academy_assessment_v255.asset WHERE id=p_asset;
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 IF f.kind='document' THEN
   allowed:=EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.submission s WHERE s.asset_id=f.id AND ketso_academy_assessment_v255.can_access(actor.id,actor.role,s.assignment_id));
 ELSIF f.kind='reference' THEN
   allowed:=EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.assignment a WHERE a.reference_asset_id=f.id AND a.tutor_id=actor.id AND ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id));
 ELSE
   allowed:=(ketso_academy_assessment_v255.is_tutor(actor.role) AND (f.owner_id=actor.id OR f.owner_id IS NULL))
   OR EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.assignment a JOIN ketso_academy_assessment_v255.checklist_version v ON v.id=a.version_id
   CROSS JOIN LATERAL jsonb_array_elements(v.learning->'materials') m WHERE m->>'asset_id'=f.id::text AND m->>'enabled'='true' AND m->>'approved'='true' AND ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id));
 END IF;
 IF NOT coalesce(allowed,false) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,'download_'||f.kind,f.id);
 RETURN QUERY SELECT f.filename,f.media_type,f.content;
END $$;

-- One narrowly scoped RPC for the browser. Actions are fixed, JSON is data, never SQL.
CREATE FUNCTION ketso_academy_assessment_v255.api(p_hash text,p_action text,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; tutor boolean; a ketso_academy_assessment_v255.assignment%ROWTYPE; v ketso_academy_assessment_v255.checklist_version%ROWTYPE; k ketso_academy_assessment_v255.checklist%ROWTYPE;
 s ketso_academy_assessment_v255.submission%ROWTYPE; sa ketso_academy_assessment_v255.self_assessment%ROWTYPE; qa ketso_academy_assessment_v255.quiz_attempt%ROWTYPE; act ketso_academy_assessment_v255.improvement_action%ROWTYPE;
 e jsonb; q jsonb; m jsonb; ans jsonb; result jsonb; merged_entries jsonb; feedback jsonb:='{}'; learners jsonb; questions jsonb; materials jsonb; barrier boolean; target uuid; learner uuid; n int;
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 IF actor.organisation_key<>'plant_n_boom' OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>180000 THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 tutor:=ketso_academy_assessment_v255.is_tutor(actor.role);
 IF p_action='list' THEN
   RETURN jsonb_build_object('assignments',coalesce((SELECT jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'version_id',x.version_id) ORDER BY x.created_at DESC) FROM ketso_academy_assessment_v255.assignment x WHERE ketso_academy_assessment_v255.can_access(actor.id,actor.role,x.id)),'[]'),
   'versions',CASE WHEN tutor THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',cv.id,'checklist_id',cv.checklist_id,'title',cv.title,'version',cv.version,'state',cv.state,'editable',coalesce(c.owner_id=actor.id OR (c.owner_id IS NULL AND actor.role='admin'),false)) ORDER BY cv.title,cv.version DESC)
     FROM ketso_academy_assessment_v255.checklist_version cv JOIN ketso_academy_assessment_v255.checklist c ON c.id=cv.checklist_id WHERE (c.owner_id=actor.id OR (c.owner_id IS NULL AND (cv.state='published' OR actor.role='admin')))),'[]') ELSE '[]'::jsonb END,
   'materials',CASE WHEN tutor THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'filename',f.filename) ORDER BY f.created_at) FROM ketso_academy_assessment_v255.asset f WHERE f.kind='material' AND (f.owner_id=actor.id OR f.owner_id IS NULL)),'[]') ELSE '[]'::jsonb END);
 END IF;
 IF p_action IN ('create_checklist','new_version','version_detail','save_draft','publish') THEN
   IF NOT tutor THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   IF p_action='create_checklist' THEN
     IF coalesce(p->>'key','') !~ '^[a-z0-9-]{3,80}$' OR length(btrim(coalesce(p->>'title',''))) NOT BETWEEN 1 AND 200 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid checklist'); END IF;
     PERFORM ketso_academy_assessment_v255.validate_version(p->'criteria',p->'learning','[]');
     INSERT INTO ketso_academy_assessment_v255.checklist(key,owner_id) VALUES(p->>'key',actor.id) RETURNING id INTO target;
     INSERT INTO ketso_academy_assessment_v255.checklist_version(checklist_id,version,title,criteria,learning) VALUES(target,1,p->>'title',p->'criteria',p->'learning') RETURNING id INTO target;
   ELSE
     SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=(p->>'version_id')::uuid;
     IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
     SELECT * INTO k FROM ketso_academy_assessment_v255.checklist WHERE id=v.checklist_id FOR UPDATE;
     IF p_action='version_detail' AND k.owner_id IS NULL AND v.state='published' THEN RETURN to_jsonb(v); END IF;
     IF NOT coalesce(k.owner_id=actor.id OR (k.owner_id IS NULL AND actor.role='admin'),false) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
     SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=v.id FOR UPDATE;
     target:=v.id;
     IF p_action='version_detail' THEN RETURN to_jsonb(v); END IF;
     IF p_action='new_version' THEN
       IF v.state<>'published' OR EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.checklist_version cv WHERE cv.checklist_id=k.id AND (cv.state='draft' OR cv.version>v.version)) THEN PERFORM ketso_academy_assessment_v255.fail('Create a draft from the latest published version'); END IF;
       INSERT INTO ketso_academy_assessment_v255.checklist_version(checklist_id,version,title,criteria,learning,source) VALUES(k.id,v.version+1,v.title,v.criteria,v.learning,v.source) RETURNING id INTO target;
     ELSE
       IF v.state<>'draft' THEN PERFORM ketso_academy_assessment_v255.fail('Published versions are immutable'); END IF;
       IF p_action='save_draft' THEN
         IF length(btrim(coalesce(p->>'title',''))) NOT BETWEEN 1 AND 200 THEN PERFORM ketso_academy_assessment_v255.fail('Invalid title'); END IF;
         PERFORM ketso_academy_assessment_v255.validate_version(p->'criteria',p->'learning',v.criteria);
         UPDATE ketso_academy_assessment_v255.checklist_version SET title=p->>'title',criteria=p->'criteria',learning=p->'learning' WHERE id=v.id;
       ELSE
         PERFORM ketso_academy_assessment_v255.validate_version(v.criteria,v.learning,v.criteria);
         IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.criteria) c WHERE c->>'active'='true') OR EXISTS(SELECT 1 FROM jsonb_array_elements(v.learning->'questions') x WHERE x->>'approved'<>'true')
         OR EXISTS(SELECT 1 FROM jsonb_array_elements(v.learning->'materials') x WHERE x->>'enabled'='true' AND (x->>'approved'<>'true' OR (x->>'kind'='file' AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.asset f WHERE f.id=(x->>'asset_id')::uuid AND f.kind='material' AND (f.owner_id=actor.id OR f.owner_id IS NULL))))) THEN PERFORM ketso_academy_assessment_v255.fail('Review and approve all enabled materials and draft questions'); END IF;
         UPDATE ketso_academy_assessment_v255.checklist_version SET state='published',published_at=now(),published_by=actor.id WHERE id=v.id;
       END IF;
     END IF;
   END IF;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,target);
   RETURN jsonb_build_object('id',target);
 END IF;
 IF p_action='create_assignment' THEN
   IF NOT tutor OR length(btrim(coalesce(p->>'title',''))) NOT BETWEEN 1 AND 200 OR jsonb_typeof(p->'learners') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid assignment'); END IF;
   IF jsonb_array_length(p->'learners') NOT BETWEEN 1 AND 8 THEN PERFORM ketso_academy_assessment_v255.fail('Choose one to eight assigned learners'); END IF;
   SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=(p->>'version_id')::uuid AND state='published';
   IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.checklist c WHERE c.id=v.checklist_id AND (c.owner_id=actor.id OR c.owner_id IS NULL)) THEN PERFORM ketso_academy_assessment_v255.fail('Published checklist required'); END IF;
   INSERT INTO ketso_academy_assessment_v255.assignment(tutor_id,version_id,title) VALUES(actor.id,v.id,p->>'title') RETURNING id INTO target;
   FOR learner IN SELECT value::uuid FROM jsonb_array_elements_text(p->'learners') LOOP
     IF NOT ketso_academy_assessment_v255.assigned(actor.id,learner) THEN PERFORM ketso_academy_assessment_v255.fail('Learner must be explicitly assigned'); END IF;
     INSERT INTO ketso_academy_assessment_v255.participant VALUES(target,learner);
   END LOOP;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,target);
   RETURN jsonb_build_object('id',target);
 END IF;
 -- All remaining actions require an explicit current assignment and pinned version.
 SELECT * INTO a FROM ketso_academy_assessment_v255.assignment WHERE id=(p->>'assignment_id')::uuid FOR UPDATE;
 IF NOT FOUND OR NOT ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 tutor:=actor.id=a.tutor_id;
 SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=a.version_id;
 IF p_action='quiz_submit' THEN
   IF tutor OR jsonb_typeof(p->'answers') IS DISTINCT FROM 'object' OR jsonb_array_length(v.learning->'questions')=0 THEN PERFORM ketso_academy_assessment_v255.fail('Quiz not available'); END IF;
   IF (SELECT count(*) FROM ketso_academy_assessment_v255.quiz_attempt z WHERE z.assignment_id=a.id AND z.learner_id=actor.id)>=20 THEN PERFORM ketso_academy_assessment_v255.fail('Attempt limit reached'); END IF;
   FOR q IN SELECT value FROM jsonb_array_elements(v.learning->'questions') LOOP
     ans:=p->'answers'->(q->>'id');
     IF jsonb_typeof(ans) IS DISTINCT FROM 'string' OR length(btrim(ans#>>'{}')) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Answer every question'); END IF;
     IF q->>'type' IN ('multiple_choice','true_false') THEN
       IF NOT q->'options' @> jsonb_build_array(ans) THEN PERFORM ketso_academy_assessment_v255.fail('Choose a listed answer'); END IF;
       feedback:=feedback||jsonb_build_object(q->>'id',jsonb_build_object('correct',ans=q->'answer','answer',q->'answer','explanation',q->>'explanation'));
     ELSE feedback:=feedback||jsonb_build_object(q->>'id',jsonb_build_object('review_required',true)); END IF;
   END LOOP;
   INSERT INTO ketso_academy_assessment_v255.quiz_attempt(assignment_id,learner_id,answers,automatic_feedback) VALUES(a.id,actor.id,p->'answers',feedback) RETURNING id INTO target;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,target);
   RETURN jsonb_build_object('id',target,'feedback',feedback);
 ELSIF p_action='quiz_review' THEN
   IF NOT tutor OR jsonb_typeof(p->'feedback') IS DISTINCT FROM 'object' THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
   SELECT * INTO qa FROM ketso_academy_assessment_v255.quiz_attempt WHERE id=(p->>'attempt_id')::uuid AND assignment_id=a.id FOR UPDATE;
   IF NOT FOUND OR qa.tutor_feedback IS NOT NULL THEN PERFORM ketso_academy_assessment_v255.fail('Attempt unavailable or already reviewed'); END IF;
   FOR q IN SELECT value FROM jsonb_array_elements(v.learning->'questions') WHERE value->>'type' IN ('short_answer','scenario') LOOP
     e:=p->'feedback'->(q->>'id');
     IF coalesce(e->>'status','') NOT IN ('meets','partly_meets','missing') OR length(btrim(coalesce(e->>'explanation',''))) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Review all written answers'); END IF;
   END LOOP;
   UPDATE ketso_academy_assessment_v255.quiz_attempt SET tutor_feedback=p->'feedback' WHERE id=qa.id;
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,qa.id);
   RETURN jsonb_build_object('id',qa.id);
 END IF;
 IF p_action='detail' THEN
   SELECT * INTO s FROM ketso_academy_assessment_v255.submission WHERE assignment_id=a.id AND (p->>'submission_id' IS NULL OR id=(p->>'submission_id')::uuid) ORDER BY revision DESC LIMIT 1;
   barrier:=coalesce(ketso_academy_assessment_v255.all_submitted(s.id),false);
   SELECT coalesce(jsonb_agg(CASE WHEN tutor THEN x ELSE x-'answer'-'explanation' END ORDER BY ord),'[]') INTO questions FROM jsonb_array_elements(v.learning->'questions') WITH ORDINALITY t(x,ord);
   SELECT coalesce(jsonb_agg(x ORDER BY ord),'[]') INTO materials FROM jsonb_array_elements(v.learning->'materials') WITH ORDINALITY t(x,ord) WHERE x->>'enabled'='true' AND x->>'approved'='true';
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',z.learner_id,'login',b.login_name,'submitted',EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.self_assessment self WHERE self.submission_id=s.id AND self.learner_id=z.learner_id AND self.submitted_at IS NOT NULL))),'[]') INTO learners
   FROM ketso_academy_assessment_v255.participant z JOIN ketso_academy_security_v25.staff_account b ON b.id=z.learner_id WHERE z.assignment_id=a.id AND (tutor OR z.learner_id=actor.id);
   RETURN jsonb_build_object('assignment',jsonb_build_object('id',a.id,'title',a.title,'tutor',tutor,'reference_asset_id',CASE WHEN tutor THEN a.reference_asset_id ELSE NULL END),'version',jsonb_build_object('id',v.id,'version',v.version,'title',v.title,'criteria',v.criteria),
     'learning',jsonb_build_object('questions',questions,'materials',materials),
     'participants',learners,'quiz_attempts',coalesce((SELECT jsonb_agg(to_jsonb(z) ORDER BY z.submitted_at DESC) FROM ketso_academy_assessment_v255.quiz_attempt z WHERE z.assignment_id=a.id AND (tutor OR z.learner_id=actor.id)),'[]'),
     'revisions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',z.id,'revision',z.revision,'finalized_at',z.finalized_at,'created_at',z.created_at) ORDER BY z.revision) FROM ketso_academy_assessment_v255.submission z WHERE z.assignment_id=a.id),'[]'),
     'submission',CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('id',s.id,'revision',s.revision,'asset_id',s.asset_id,'finalized_at',s.finalized_at,'extraction',(SELECT f.extraction FROM ketso_academy_assessment_v255.asset f WHERE f.id=s.asset_id),'filename',(SELECT f.filename FROM ketso_academy_assessment_v255.asset f WHERE f.id=s.asset_id),'all_submitted',barrier,
     'self',coalesce((SELECT jsonb_agg(to_jsonb(z)) FROM ketso_academy_assessment_v255.self_assessment z WHERE z.submission_id=s.id AND (z.learner_id=actor.id OR (tutor AND barrier))),'[]'),
     'ai',CASE WHEN barrier THEN s.ai_entries ELSE '{}'::jsonb END,
     'tutor_entries',CASE WHEN tutor AND barrier OR s.finalized_at IS NOT NULL THEN s.tutor_entries ELSE '{}'::jsonb END,
     'actions',coalesce((SELECT jsonb_agg(to_jsonb(i)) FROM ketso_academy_assessment_v255.improvement_action i JOIN ketso_academy_assessment_v255.submission z ON z.id=i.submission_id WHERE z.assignment_id=a.id AND (tutor OR i.learner_id=actor.id)),'[]'),
     'comparison',coalesce((SELECT jsonb_agg(jsonb_build_object('revision',z.revision,'entries',z.tutor_entries) ORDER BY z.revision) FROM ketso_academy_assessment_v255.submission z WHERE z.assignment_id=a.id AND z.finalized_at IS NOT NULL),'[]')) END);
 END IF;
 SELECT * INTO s FROM ketso_academy_assessment_v255.submission WHERE assignment_id=a.id AND id=(p->>'submission_id')::uuid FOR UPDATE;
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Submission unavailable'); END IF;
 barrier:=ketso_academy_assessment_v255.all_submitted(s.id);
 IF p_action IN ('save_self','submit_self') THEN
   IF tutor OR s.finalized_at IS NOT NULL OR (jsonb_array_length(v.learning->'questions')>0 AND NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.quiz_attempt WHERE assignment_id=a.id AND learner_id=actor.id)) THEN PERFORM ketso_academy_assessment_v255.fail('Complete the quiz first'); END IF;
   INSERT INTO ketso_academy_assessment_v255.self_assessment(submission_id,learner_id) VALUES(s.id,actor.id) ON CONFLICT DO NOTHING;
   SELECT * INTO sa FROM ketso_academy_assessment_v255.self_assessment WHERE submission_id=s.id AND learner_id=actor.id FOR UPDATE;
   IF sa.submitted_at IS NOT NULL THEN PERFORM ketso_academy_assessment_v255.fail('Submitted assessments cannot be changed'); END IF;
   IF p_action='save_self' THEN
     IF jsonb_typeof(p->'entries') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid entries'); END IF;
     merged_entries:=sa.entries;
     FOR e IN SELECT value FROM jsonb_array_elements(p->'entries') LOOP
       PERFORM ketso_academy_assessment_v255.validate_entry(e,v.criteria,false);
       merged_entries:=merged_entries||jsonb_build_object(e->>'number',e);
     END LOOP;
     UPDATE ketso_academy_assessment_v255.self_assessment SET entries=merged_entries WHERE submission_id=s.id AND learner_id=actor.id;
   ELSE
     IF NOT ketso_academy_assessment_v255.complete(v.criteria,sa.entries) THEN PERFORM ketso_academy_assessment_v255.fail('Assess every active criterion before submitting'); END IF;
     UPDATE ketso_academy_assessment_v255.self_assessment SET submitted_at=now() WHERE submission_id=s.id AND learner_id=actor.id;
   END IF;
 ELSIF p_action='save_tutor' THEN
   IF NOT tutor OR NOT barrier OR s.finalized_at IS NOT NULL OR jsonb_typeof(p->'entries') IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Independent assessments must be submitted first'); END IF;
   merged_entries:=s.tutor_entries;
   FOR e IN SELECT value FROM jsonb_array_elements(p->'entries') LOOP
     PERFORM ketso_academy_assessment_v255.validate_entry(e,v.criteria,false);
     merged_entries:=merged_entries||jsonb_build_object(e->>'number',e);
   END LOOP;
   UPDATE ketso_academy_assessment_v255.submission SET tutor_entries=merged_entries WHERE id=s.id;
 ELSIF p_action='finalize' THEN
   IF NOT tutor OR NOT barrier OR s.finalized_at IS NOT NULL OR NOT ketso_academy_assessment_v255.complete(v.criteria,s.tutor_entries) THEN PERFORM ketso_academy_assessment_v255.fail('Complete the independent tutor assessment'); END IF;
   UPDATE ketso_academy_assessment_v255.submission SET finalized_at=now(),finalized_by=actor.id WHERE id=s.id;
 ELSIF p_action='add_action' THEN
   learner:=(p->>'learner_id')::uuid;
   IF NOT tutor OR NOT barrier OR NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.participant WHERE assignment_id=a.id AND learner_id=learner)
      OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.criteria) c WHERE c->>'number'=p->>'number' AND c->>'active'='true')
      OR length(btrim(coalesce(p->>'instruction',''))) NOT BETWEEN 1 AND 2000 OR (p->>'due_on')::date IS NULL THEN PERFORM ketso_academy_assessment_v255.fail('Invalid improvement action'); END IF;
   INSERT INTO ketso_academy_assessment_v255.improvement_action(submission_id,criterion,learner_id,instruction,due_on) VALUES(s.id,(p->>'number')::int,learner,p->>'instruction',(p->>'due_on')::date) RETURNING id INTO target;
 ELSIF p_action IN ('reflect_action','close_action') THEN
   SELECT * INTO act FROM ketso_academy_assessment_v255.improvement_action WHERE id=(p->>'action_id')::uuid AND submission_id=s.id FOR UPDATE;
   IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Action unavailable'); END IF;
   IF p_action='reflect_action' THEN
     IF tutor OR act.learner_id<>actor.id OR act.state='closed' OR length(btrim(coalesce(p->>'reflection',''))) NOT BETWEEN 1 AND 2000 THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
     UPDATE ketso_academy_assessment_v255.improvement_action SET reflection=p->>'reflection',state='submitted' WHERE id=act.id;
   ELSE
     IF NOT tutor OR act.state<>'submitted' THEN PERFORM ketso_academy_assessment_v255.fail('Review the learner reflection first'); END IF;
     UPDATE ketso_academy_assessment_v255.improvement_action SET state='closed',closed_at=now() WHERE id=act.id;
   END IF;
   target:=act.id;
 ELSE PERFORM ketso_academy_assessment_v255.fail('Unknown action'); END IF;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,p_action,coalesce(target,s.id));
 RETURN jsonb_build_object('id',coalesce(target,s.id));
END $$;

-- AI ONLY: callable from trusted server adapter; never part of browser RPC.
-- Select and store a batch only once both learners' self-assessments are locked.
CREATE FUNCTION ketso_academy_assessment_v255.ai_batch(p_hash text,p_assignment uuid,p_submission uuid,p_entries jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; a ketso_academy_assessment_v255.assignment%ROWTYPE; s ketso_academy_assessment_v255.submission%ROWTYPE; v ketso_academy_assessment_v255.checklist_version%ROWTYPE;
 batch jsonb; extraction jsonb; e jsonb; saved jsonb; expected int; ids text[]:='{}';
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 SELECT * INTO a FROM ketso_academy_assessment_v255.assignment WHERE id=p_assignment FOR UPDATE;
 IF NOT FOUND OR actor.id<>a.tutor_id OR NOT ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 SELECT * INTO s FROM ketso_academy_assessment_v255.submission WHERE id=p_submission AND assignment_id=a.id FOR UPDATE;
 IF NOT FOUND OR s.finalized_at IS NOT NULL OR NOT ketso_academy_assessment_v255.all_submitted(s.id) THEN PERFORM ketso_academy_assessment_v255.fail('Independent assessments must be submitted first'); END IF;
 SELECT * INTO v FROM ketso_academy_assessment_v255.checklist_version WHERE id=a.version_id;
 SELECT f.extraction INTO extraction FROM ketso_academy_assessment_v255.asset f WHERE f.id=s.asset_id;
 SELECT coalesce(jsonb_agg(x ORDER BY ord),'[]') INTO batch FROM (SELECT x,ord FROM jsonb_array_elements(v.criteria) WITH ORDINALITY z(x,ord) WHERE x->>'active'='true' AND NOT (s.ai_entries ? (x->>'number')) ORDER BY ord LIMIT 10) b;
 expected:=jsonb_array_length(batch);
 IF p_entries IS NULL THEN RETURN jsonb_build_object('criteria',batch,'extraction',extraction); END IF;
 IF jsonb_typeof(p_entries) IS DISTINCT FROM 'array' THEN PERFORM ketso_academy_assessment_v255.fail('Invalid AI output'); END IF;
 IF expected=0 OR expected<>jsonb_array_length(p_entries) THEN PERFORM ketso_academy_assessment_v255.fail('AI batch already recorded or incomplete'); END IF;
 saved:=s.ai_entries;
 FOR e IN SELECT value FROM jsonb_array_elements(p_entries) LOOP
   PERFORM ketso_academy_assessment_v255.validate_entry(e,batch,true);
   IF (e->>'number')=ANY(ids) THEN PERFORM ketso_academy_assessment_v255.fail('Duplicate AI criterion'); END IF;
   ids:=array_append(ids,e->>'number');
   IF e->>'verification'='not_found' AND extraction->>'complete'<>'true' THEN PERFORM ketso_academy_assessment_v255.fail('Incomplete extraction cannot prove absence'); END IF;
   IF length(btrim(coalesce(e->>'evidence','')))>0 THEN
     IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(extraction->'segments') x WHERE x->>'locator'=e->>'locator' AND strpos(x->>'text',e->>'evidence')>0) THEN PERFORM ketso_academy_assessment_v255.fail('Evidence quote not found in document'); END IF;
   ELSIF e->>'verification'='document_evidence' THEN PERFORM ketso_academy_assessment_v255.fail('Evidence quote required'); END IF;
   saved:=saved||jsonb_build_object(e->>'number',e);
 END LOOP;
 UPDATE ketso_academy_assessment_v255.submission SET ai_entries=saved WHERE id=s.id;
 INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,'ai_batch_saved',s.id);
 RETURN jsonb_build_object('saved',expected,'complete',ketso_academy_assessment_v255.complete(v.criteria,saved));
END $$;

GRANT USAGE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_assessment_owner;
GRANT EXECUTE ON FUNCTION ketso_academy_security_v25.read_staff_session(text) TO ketso_academy_assessment_owner;
GRANT SELECT(id,login_name,organisation_key,role,enabled) ON ketso_academy_security_v25.staff_account TO ketso_academy_assessment_owner;
GRANT SELECT(account_id,approved,approved_role) ON ketso_academy_security_v25.staff_identity_approval TO ketso_academy_assessment_owner;
GRANT SELECT ON ketso_academy_security_v25.staff_tutor_assignment TO ketso_academy_assessment_owner;
GRANT USAGE,CREATE ON SCHEMA ketso_academy_assessment_v255 TO ketso_academy_assessment_owner;
GRANT USAGE ON SCHEMA ketso_academy_assessment_v255 TO ketso_academy_app;
GRANT SELECT,INSERT,UPDATE ON ketso_academy_assessment_v255.checklist,ketso_academy_assessment_v255.checklist_version,ketso_academy_assessment_v255.asset,ketso_academy_assessment_v255.assignment,ketso_academy_assessment_v255.participant,ketso_academy_assessment_v255.submission,ketso_academy_assessment_v255.self_assessment,ketso_academy_assessment_v255.quiz_attempt,ketso_academy_assessment_v255.improvement_action TO ketso_academy_assessment_owner;
GRANT INSERT ON ketso_academy_assessment_v255.audit TO ketso_academy_assessment_owner;
GRANT USAGE ON SEQUENCE ketso_academy_assessment_v255.audit_id_seq TO ketso_academy_assessment_owner;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ketso_academy_assessment_v255 FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ketso_academy_assessment_v255 TO ketso_academy_assessment_owner;
GRANT EXECUTE ON FUNCTION ketso_academy_assessment_v255.api(text,text,jsonb),ketso_academy_assessment_v255.upload(text,text,uuid,text,text,bytea,text,jsonb),ketso_academy_assessment_v255.download(text,uuid),ketso_academy_assessment_v255.ai_batch(text,uuid,uuid,jsonb) TO ketso_academy_app;
ALTER FUNCTION ketso_academy_assessment_v255.api(text,text,jsonb) OWNER TO ketso_academy_assessment_owner;
ALTER FUNCTION ketso_academy_assessment_v255.upload(text,text,uuid,text,text,bytea,text,jsonb) OWNER TO ketso_academy_assessment_owner;
ALTER FUNCTION ketso_academy_assessment_v255.download(text,uuid) OWNER TO ketso_academy_assessment_owner;
ALTER FUNCTION ketso_academy_assessment_v255.ai_batch(text,uuid,uuid,jsonb) OWNER TO ketso_academy_assessment_owner;
REVOKE CREATE ON SCHEMA ketso_academy_assessment_v255 FROM ketso_academy_assessment_owner;


-- 035_ketso_secure_ai_pilot_v25_6.sql
-- LOCAL REVIEW ONLY. Additive migration after 031-034. Verify staging target.
CREATE TABLE ketso_academy_security_v25.staff_factor (
 account_id uuid PRIMARY KEY REFERENCES ketso_academy_security_v25.staff_account(id),
 factor_id uuid UNIQUE NOT NULL, ciphertext text NOT NULL CHECK(ciphertext ~ '^[a-f0-9]{96}$'),
 approval_at timestamptz NOT NULL, enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_step bigint NOT NULL DEFAULT -1
);
CREATE TABLE ketso_academy_security_v25.staff_factor_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES ketso_academy_security_v25.staff_account(id),
 action text NOT NULL CHECK(action IN ('factor_enrolled','mfa_login')), occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE ketso_academy_security_v25.staff_session ADD COLUMN factor_id uuid;
REVOKE ALL ON ketso_academy_security_v25.staff_factor,ketso_academy_security_v25.staff_factor_audit FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON ketso_academy_security_v25.staff_factor TO ketso_academy_identity_owner;
GRANT INSERT ON ketso_academy_security_v25.staff_factor_audit TO ketso_academy_identity_owner;
GRANT CREATE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_identity_owner;

CREATE FUNCTION ketso_academy_security_v25.factor_target(p_ref text) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT a.id FROM ketso_academy_security_v25.staff_account a JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id
 WHERE a.organisation_key='plant_n_boom' AND a.staff_registry_ref=p_ref AND i.approved AND i.approved_role=a.role
$$;
CREATE FUNCTION ketso_academy_security_v25.enrol_staff_factor(p_id uuid,p_factor uuid,p_cipher text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a ketso_academy_security_v25.staff_account%ROWTYPE; verification timestamptz;
BEGIN
 IF p_factor IS NULL OR coalesce(p_cipher,'') !~ '^[a-f0-9]{96}$' THEN RETURN false; END IF;
 SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR a.organisation_key<>'plant_n_boom' THEN RETURN false; END IF;
 SELECT verified_at INTO verification FROM ketso_academy_security_v25.staff_identity_approval WHERE account_id=p_id AND approved AND approved_role=a.role;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO ketso_academy_security_v25.staff_factor(account_id,factor_id,ciphertext,approval_at)
 VALUES(p_id,p_factor,p_cipher,verification)
 ON CONFLICT(account_id) DO UPDATE SET factor_id=EXCLUDED.factor_id,ciphertext=EXCLUDED.ciphertext,approval_at=EXCLUDED.approval_at,enrolled_at=clock_timestamp(),last_step=-1;
 INSERT INTO ketso_academy_security_v25.staff_factor_audit(account_id,action) VALUES(p_id,'factor_enrolled');
 RETURN true;
END $$;
CREATE FUNCTION ketso_academy_security_v25.read_staff_factor(p_id uuid,p_password_hash text)
RETURNS TABLE(factor_id uuid,ciphertext text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT f.factor_id,f.ciphertext FROM ketso_academy_security_v25.staff_factor f
 JOIN ketso_academy_security_v25.staff_account a ON a.id=f.account_id
 JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id
 WHERE f.account_id=p_id AND a.enabled AND a.organisation_key='plant_n_boom' AND a.password_hash=p_password_hash
 AND i.approved AND i.approved_role=a.role AND i.verified_at=f.approval_at
$$;
CREATE FUNCTION ketso_academy_security_v25.open_staff_mfa_session(p_id uuid,p_password_hash text,p_token_hash text,p_factor uuid,p_step bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a ketso_academy_security_v25.staff_account%ROWTYPE; f ketso_academy_security_v25.staff_factor%ROWTYPE; current_step bigint;
BEGIN
 SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR NOT a.enabled OR a.password_hash IS DISTINCT FROM p_password_hash THEN RETURN false; END IF;
 SELECT * INTO f FROM ketso_academy_security_v25.staff_factor WHERE account_id=p_id FOR UPDATE;
 current_step:=floor(extract(epoch FROM clock_timestamp())/30)::bigint;
 IF NOT FOUND OR f.factor_id IS DISTINCT FROM p_factor OR p_step IS NULL OR p_step<=f.last_step OR p_step NOT BETWEEN current_step-1 AND current_step+1
 OR NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_identity_approval i WHERE i.account_id=p_id AND i.approved AND i.approved_role=a.role AND i.verified_at=f.approval_at) THEN RETURN false; END IF;
 IF NOT ketso_academy_security_v25.open_staff_session(p_id,p_password_hash,p_token_hash) THEN RETURN false; END IF;
 UPDATE ketso_academy_security_v25.staff_session SET factor_id=p_factor WHERE token_hash=p_token_hash;
 UPDATE ketso_academy_security_v25.staff_factor SET last_step=p_step WHERE account_id=p_id;
 INSERT INTO ketso_academy_security_v25.staff_factor_audit(account_id,action) VALUES(p_id,'mfa_login');
 RETURN true;
END $$;
-- Upgrade is fail-closed for every earlier password-only session, without deleting any data.
CREATE OR REPLACE FUNCTION ketso_academy_security_v25.read_staff_session(p_hash text)
RETURNS TABLE(id uuid,staff_registry_ref text,organisation_key text,role text,enabled boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE ketso_academy_security_v25.staff_session s SET last_seen_at=clock_timestamp()
 FROM ketso_academy_security_v25.staff_account a
 JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id
 JOIN ketso_academy_security_v25.staff_factor f ON f.account_id=a.id AND f.approval_at=i.verified_at
 WHERE s.token_hash=p_hash AND s.account_id=a.id AND s.factor_id=f.factor_id
 AND s.expires_at>clock_timestamp() AND s.last_seen_at>clock_timestamp()-interval '30 minutes'
 AND a.enabled AND i.approved AND i.approved_role=a.role
 RETURNING a.id,a.staff_registry_ref,a.organisation_key,a.role,a.enabled
$$;
REVOKE ALL ON FUNCTION ketso_academy_security_v25.factor_target(text),ketso_academy_security_v25.enrol_staff_factor(uuid,uuid,text),ketso_academy_security_v25.read_staff_factor(uuid,text),ketso_academy_security_v25.open_staff_mfa_session(uuid,text,text,uuid,bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION ketso_academy_security_v25.open_staff_session(uuid,text,text) FROM ketso_academy_app;
GRANT EXECUTE ON FUNCTION ketso_academy_security_v25.factor_target(text),ketso_academy_security_v25.enrol_staff_factor(uuid,uuid,text) TO ketso_academy_identity_operator;
GRANT EXECUTE ON FUNCTION ketso_academy_security_v25.read_staff_factor(uuid,text),ketso_academy_security_v25.open_staff_mfa_session(uuid,text,text,uuid,bigint) TO ketso_academy_app;
ALTER FUNCTION ketso_academy_security_v25.factor_target(text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.enrol_staff_factor(uuid,uuid,text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.read_staff_factor(uuid,text) OWNER TO ketso_academy_identity_owner;
ALTER FUNCTION ketso_academy_security_v25.open_staff_mfa_session(uuid,text,text,uuid,bigint) OWNER TO ketso_academy_identity_owner;
REVOKE CREATE ON SCHEMA ketso_academy_security_v25 FROM ketso_academy_identity_owner;

-- Consent is per immutable document revision, not a global learner flag.
CREATE TABLE ketso_academy_assessment_v255.ai_processing_approval(
 submission_id uuid PRIMARY KEY REFERENCES ketso_academy_assessment_v255.submission(id),
 tutor_id uuid NOT NULL, identity_verified_at timestamptz NOT NULL, approval_ref text NOT NULL CHECK(length(approval_ref) BETWEEN 1 AND 128),
 approved boolean NOT NULL, changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ketso_academy_assessment_v255.ai_processing_approval FROM PUBLIC;
GRANT SELECT(verified_at) ON ketso_academy_security_v25.staff_identity_approval TO ketso_academy_assessment_owner;
GRANT SELECT,INSERT,UPDATE ON ketso_academy_assessment_v255.ai_processing_approval TO ketso_academy_assessment_owner;
GRANT CREATE ON SCHEMA ketso_academy_assessment_v255 TO ketso_academy_assessment_owner;
CREATE FUNCTION ketso_academy_assessment_v255.external_approval(p_hash text,p_assignment uuid,p_submission uuid,p_approved boolean,p_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor record; approved_now boolean; verified_at_now timestamptz;
BEGIN
 SELECT * INTO actor FROM ketso_academy_security_v25.read_staff_session(p_hash);
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Authentication required'); END IF;
 IF NOT EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.assignment a JOIN ketso_academy_assessment_v255.submission s ON s.assignment_id=a.id WHERE a.id=p_assignment AND a.tutor_id=actor.id AND s.id=p_submission AND ketso_academy_assessment_v255.can_access(actor.id,actor.role,a.id)) THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 SELECT i.verified_at INTO verified_at_now FROM ketso_academy_security_v25.staff_identity_approval i WHERE i.account_id=actor.id AND i.approved AND i.approved_role=actor.role;
 IF NOT FOUND THEN PERFORM ketso_academy_assessment_v255.fail('Access denied'); END IF;
 IF p_approved IS NOT NULL THEN
   IF p_approved AND (NOT ketso_academy_assessment_v255.all_submitted(p_submission) OR length(btrim(coalesce(p_ref,''))) NOT BETWEEN 1 AND 128 OR p_ref ~ '[[:cntrl:]]' OR EXISTS(SELECT 1 FROM ketso_academy_assessment_v255.submission WHERE id=p_submission AND finalized_at IS NOT NULL)) THEN PERFORM ketso_academy_assessment_v255.fail('Complete independent submissions and record external processing approval first'); END IF;
   INSERT INTO ketso_academy_assessment_v255.ai_processing_approval(submission_id,tutor_id,identity_verified_at,approval_ref,approved)
   VALUES(p_submission,actor.id,verified_at_now,CASE WHEN p_approved THEN p_ref ELSE 'withdrawn' END,p_approved)
   ON CONFLICT(submission_id) DO UPDATE SET tutor_id=EXCLUDED.tutor_id,identity_verified_at=EXCLUDED.identity_verified_at,approval_ref=EXCLUDED.approval_ref,approved=EXCLUDED.approved,changed_at=clock_timestamp();
   INSERT INTO ketso_academy_assessment_v255.audit(actor_id,action,target_id) VALUES(actor.id,CASE WHEN p_approved THEN 'external_ai_approved' ELSE 'external_ai_withdrawn' END,p_submission);
 END IF;
 SELECT approved INTO approved_now FROM ketso_academy_assessment_v255.ai_processing_approval WHERE submission_id=p_submission AND tutor_id=actor.id AND identity_verified_at=verified_at_now;
 RETURN jsonb_build_object('approved',coalesce(approved_now,false));
END $$;
CREATE FUNCTION ketso_academy_assessment_v255.external_ai_batch(p_hash text,p_assignment uuid,p_submission uuid,p_entries jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT (ketso_academy_assessment_v255.external_approval(p_hash,p_assignment,p_submission,NULL,NULL)->>'approved')::boolean THEN
   PERFORM ketso_academy_assessment_v255.fail('External processing approval required');
 END IF;
 RETURN ketso_academy_assessment_v255.ai_batch(p_hash,p_assignment,p_submission,p_entries);
END $$;
REVOKE ALL ON FUNCTION ketso_academy_assessment_v255.external_approval(text,uuid,uuid,boolean,text),ketso_academy_assessment_v255.external_ai_batch(text,uuid,uuid,jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION ketso_academy_assessment_v255.ai_batch(text,uuid,uuid,jsonb) FROM ketso_academy_app;
GRANT EXECUTE ON FUNCTION ketso_academy_assessment_v255.external_approval(text,uuid,uuid,boolean,text),ketso_academy_assessment_v255.external_ai_batch(text,uuid,uuid,jsonb) TO ketso_academy_app;
ALTER FUNCTION ketso_academy_assessment_v255.external_approval(text,uuid,uuid,boolean,text) OWNER TO ketso_academy_assessment_owner;
ALTER FUNCTION ketso_academy_assessment_v255.external_ai_batch(text,uuid,uuid,jsonb) OWNER TO ketso_academy_assessment_owner;
REVOKE CREATE ON SCHEMA ketso_academy_assessment_v255 FROM ketso_academy_assessment_owner;

-- FUTURE REVIEW ONLY, after 031-035. Never run on production under V25.10 approval.
-- Database defence in depth: no upload/download, model processing, external consent
-- recording or budget writes by runtime role in the first restricted pilot.
REVOKE EXECUTE ON FUNCTION ketso_academy_assessment_v255.upload(text,text,uuid,text,text,bytea,text,jsonb),
  ketso_academy_assessment_v255.download(text,uuid),
  ketso_academy_assessment_v255.ai_batch(text,uuid,uuid,jsonb),
  ketso_academy_assessment_v255.external_approval(text,uuid,uuid,boolean,text),
  ketso_academy_assessment_v255.external_ai_batch(text,uuid,uuid,jsonb)
  FROM ketso_academy_app;
REVOKE INSERT,UPDATE ON ketso_academy_security_v25.ai_daily_usage,ketso_academy_security_v25.ai_budget_usage FROM ketso_academy_app;
-- No users, credentials, sessions, content, external processing or other data created.
-- Additive local release candidate. No production authorization.
ALTER TABLE ketso_academy_security_v25.staff_account ADD COLUMN display_name text NOT NULL DEFAULT '' CHECK(length(display_name)<=120), ADD COLUMN force_mfa boolean NOT NULL DEFAULT false, ADD COLUMN invited_by uuid REFERENCES ketso_academy_security_v25.staff_account(id);
ALTER TABLE ketso_academy_security_v25.staff_access_code ADD COLUMN issued_at timestamptz NOT NULL DEFAULT clock_timestamp(), ADD COLUMN self_service boolean NOT NULL DEFAULT false;
CREATE TABLE ketso_academy_security_v25.pending_portal_factor(
 code_hash text PRIMARY KEY REFERENCES ketso_academy_security_v25.staff_access_code(code_hash),
 factor_id uuid NOT NULL, ciphertext text NOT NULL CHECK(ciphertext ~ '^[a-f0-9]{96}$'), expires_at timestamptz NOT NULL
);
REVOKE ALL ON ketso_academy_security_v25.pending_portal_factor FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON ketso_academy_security_v25.pending_portal_factor TO ketso_academy_identity_owner;
ALTER TABLE ketso_academy_security_v25.staff_access_audit ADD COLUMN portal_actor_id uuid REFERENCES ketso_academy_security_v25.staff_account(id);
GRANT CREATE ON SCHEMA ketso_academy_security_v25 TO ketso_academy_identity_owner;
CREATE OR REPLACE FUNCTION ketso_academy_security_v25.read_staff_session(p_hash text)
RETURNS TABLE(id uuid,staff_registry_ref text,organisation_key text,role text,enabled boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE ketso_academy_security_v25.staff_session s SET last_seen_at=clock_timestamp()
 FROM ketso_academy_security_v25.staff_account a
 JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id
 LEFT JOIN ketso_academy_security_v25.staff_factor f ON f.account_id=a.id AND f.approval_at=i.verified_at
 WHERE s.token_hash=p_hash AND s.account_id=a.id AND a.organisation_key='plant_n_boom'
 AND ((a.role='learner' AND NOT a.force_mfa AND s.factor_id IS NULL) OR s.factor_id=f.factor_id)
 AND s.expires_at>clock_timestamp() AND s.last_seen_at>clock_timestamp()-interval '30 minutes'
 AND a.enabled AND i.approved AND i.approved_role=a.role
 RETURNING a.id,a.staff_registry_ref,a.organisation_key,a.role,a.enabled
$$;
CREATE FUNCTION ketso_academy_security_v25.open_staff_learner_session(p_id uuid,p_password text,p_token text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM ketso_academy_security_v25.staff_account WHERE id=p_id AND organisation_key='plant_n_boom' AND role='learner' AND NOT force_mfa FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN ketso_academy_security_v25.open_staff_session(p_id,p_password,p_token);
END $$;
CREATE FUNCTION ketso_academy_security_v25.portal_accounts(p_actor text)
RETURNS TABLE(account_id uuid,login_name text,display_name text,role text,enabled boolean,force_mfa boolean,approved boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT a.id,a.login_name,a.display_name,a.role,a.enabled,(a.force_mfa OR a.role<>'learner'),i.approved
 FROM ketso_academy_security_v25.read_staff_session(p_actor) s
 JOIN ketso_academy_security_v25.staff_account a ON a.organisation_key=s.organisation_key
 JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id
 WHERE s.role='admin' OR (s.role='tutor' AND a.role='learner' AND EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_tutor_assignment t WHERE t.tutor_id=s.id AND t.learner_id=a.id))
 ORDER BY a.login_name
$$;
CREATE FUNCTION ketso_academy_security_v25.portal_invite(p_actor text,p_email text,p_name text,p_role text,p_mfa boolean,p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s record; a ketso_academy_security_v25.staff_account%ROWTYPE; aid uuid;
BEGIN
 SELECT * INTO s FROM ketso_academy_security_v25.read_staff_session(p_actor);
 IF NOT FOUND OR s.role NOT IN ('admin','tutor') OR p_role IS NULL OR p_role NOT IN ('learner','tutor') OR p_mfa IS NULL
 OR (s.role='tutor' AND (p_role<>'learner' OR p_mfa))
 OR coalesce(p_email,'') !~ '^[a-z0-9][a-z0-9._+%-]{0,63}@[a-z0-9][a-z0-9.-]{0,184}[.][a-z]{2,63}$'
 OR length(p_email)>254 OR coalesce(length(btrim(p_name)),0) NOT BETWEEN 1 AND 120 OR p_name ~ '[[:cntrl:]]'
 OR coalesce(p_hash,'') !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(2511037);
 IF (SELECT count(*) FROM ketso_academy_security_v25.staff_access_code WHERE issued_at>clock_timestamp()-interval '1 day' AND self_service)>=40 THEN RETURN false; END IF;
 SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE login_name=p_email FOR UPDATE;
 IF FOUND THEN
  -- Resend only pending, already-authorized invitation, never repurpose an existing identity.
  IF a.organisation_key<>s.organisation_key OR a.role<>p_role OR a.force_mfa<>p_mfa OR a.enabled OR a.password_hash<>'disabled'
   OR (s.role='tutor' AND a.invited_by IS DISTINCT FROM s.id)
   OR NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_identity_approval i WHERE i.account_id=a.id AND i.approved AND i.approved_role=a.role)
   OR EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_access_code c WHERE c.account_id=a.id AND c.issued_at>clock_timestamp()-interval '2 minutes') THEN RETURN false; END IF;
  aid:=a.id;
 ELSE
  aid:=gen_random_uuid();
  INSERT INTO ketso_academy_security_v25.staff_account(id,organisation_key,staff_registry_ref,login_name,password_hash,role,enabled,display_name,force_mfa,invited_by)
  VALUES(aid,s.organisation_key,'pnb:portal:'||aid,p_email,'disabled',p_role,false,btrim(p_name),p_mfa,s.id);
  INSERT INTO ketso_academy_security_v25.staff_identity_approval(account_id,approved_role,verification_ref,approved) VALUES(aid,p_role,'portal-invite:'||s.id,true);
  INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type,related_account_id,portal_actor_id) VALUES(aid,'identity_approved',s.id,s.id);
 END IF;
 IF p_role='learner' THEN
  INSERT INTO ketso_academy_security_v25.staff_tutor_assignment VALUES(s.id,aid) ON CONFLICT DO NOTHING;
  INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type,related_account_id,portal_actor_id) VALUES(s.id,'tutor_assigned',aid,s.id);
 END IF;
 UPDATE ketso_academy_security_v25.staff_access_code SET cancelled_at=clock_timestamp() WHERE account_id=aid AND used_at IS NULL AND cancelled_at IS NULL;
 INSERT INTO ketso_academy_security_v25.staff_access_code(code_hash,account_id,kind,expires_at,self_service) VALUES(p_hash,aid,'invite',clock_timestamp()+interval '72 hours',true);
 INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type,related_account_id,portal_actor_id) VALUES(aid,'invite_issued',s.id,s.id);
 RETURN true;
END $$;
CREATE FUNCTION ketso_academy_security_v25.portal_reset(p_email text,p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a ketso_academy_security_v25.staff_account%ROWTYPE;
BEGIN
 IF coalesce(p_hash,'') !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(2511037);
 IF (SELECT count(*) FROM ketso_academy_security_v25.staff_access_code WHERE issued_at>clock_timestamp()-interval '1 day' AND self_service)>=40 THEN RETURN false; END IF;
 SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE login_name=p_email AND organisation_key='plant_n_boom' AND role='learner' AND NOT force_mfa AND enabled FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_identity_approval i WHERE i.account_id=a.id AND i.approved AND i.approved_role=a.role)
 OR EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_access_code c WHERE c.account_id=a.id AND c.issued_at>clock_timestamp()-interval '5 minutes') THEN RETURN false; END IF;
 UPDATE ketso_academy_security_v25.staff_access_code SET cancelled_at=clock_timestamp() WHERE account_id=a.id AND used_at IS NULL AND cancelled_at IS NULL;
 INSERT INTO ketso_academy_security_v25.staff_access_code(code_hash,account_id,kind,expires_at,self_service) VALUES(p_hash,a.id,'reset',clock_timestamp()+interval '30 minutes',true);
 INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type) VALUES(a.id,'reset_issued');
 RETURN true;
END $$;
CREATE FUNCTION ketso_academy_security_v25.portal_code_info(p_hash text)
RETURNS TABLE(account_id uuid,kind text,setup_needed boolean,requires_mfa boolean,login_name text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT a.id,c.kind,((a.role<>'learner' OR a.force_mfa) AND c.kind='invite' AND f.account_id IS NULL), (a.role<>'learner' OR a.force_mfa),a.login_name
 FROM ketso_academy_security_v25.staff_access_code c JOIN ketso_academy_security_v25.staff_account a ON a.id=c.account_id
 JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=a.id
 LEFT JOIN ketso_academy_security_v25.staff_factor f ON f.account_id=a.id AND f.approval_at=i.verified_at
 WHERE c.code_hash=p_hash AND c.used_at IS NULL AND c.cancelled_at IS NULL AND c.expires_at>clock_timestamp()
 AND i.approved AND i.approved_role=a.role AND a.organisation_key='plant_n_boom'
 AND (NOT a.enabled OR (c.self_service AND c.kind='reset' AND a.role='learner' AND NOT a.force_mfa))
$$;
CREATE FUNCTION ketso_academy_security_v25.portal_stage_factor(p_hash text,p_id uuid,p_factor uuid,p_cipher text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM ketso_academy_security_v25.staff_account WHERE id=p_id FOR UPDATE;
 IF p_factor IS NULL OR coalesce(p_cipher,'') !~ '^[a-f0-9]{96}$' OR NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.portal_code_info(p_hash) c WHERE c.account_id=p_id AND c.setup_needed) THEN RETURN false; END IF;
 INSERT INTO ketso_academy_security_v25.pending_portal_factor VALUES(p_hash,p_factor,p_cipher,clock_timestamp()+interval '15 minutes')
 ON CONFLICT(code_hash) DO UPDATE SET factor_id=EXCLUDED.factor_id,ciphertext=EXCLUDED.ciphertext,expires_at=EXCLUDED.expires_at;
 RETURN true;
END $$;
CREATE FUNCTION ketso_academy_security_v25.portal_pending_factor(p_hash text)
RETURNS TABLE(account_id uuid,factor_id uuid,ciphertext text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT c.account_id,p.factor_id,p.ciphertext FROM ketso_academy_security_v25.portal_code_info(p_hash) c
 JOIN ketso_academy_security_v25.pending_portal_factor p ON p.code_hash=p_hash
 WHERE c.setup_needed AND p.expires_at>clock_timestamp()
$$;
CREATE FUNCTION ketso_academy_security_v25.portal_claim(p_hash text,p_password text,p_factor uuid,p_step bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE aid uuid; c record; f record; current_step bigint; a ketso_academy_security_v25.staff_account%ROWTYPE;
BEGIN
 IF coalesce(p_password,'') !~ '^scrypt-v1\$[0-9a-f]{32}\$[0-9a-f]{64}$' THEN RETURN false; END IF;
 SELECT account_id INTO aid FROM ketso_academy_security_v25.staff_access_code WHERE code_hash=p_hash;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO a FROM ketso_academy_security_v25.staff_account WHERE id=aid FOR UPDATE;
 SELECT * INTO c FROM ketso_academy_security_v25.portal_code_info(p_hash);
 IF NOT FOUND THEN RETURN false; END IF;
 IF c.setup_needed THEN
  SELECT * INTO f FROM ketso_academy_security_v25.portal_pending_factor(p_hash);
  current_step:=floor(extract(epoch FROM clock_timestamp())/30)::bigint;
  IF NOT FOUND OR f.factor_id IS DISTINCT FROM p_factor OR p_step IS NULL OR p_step NOT BETWEEN current_step-1 AND current_step+1 THEN RETURN false; END IF;
  IF NOT ketso_academy_security_v25.enrol_staff_factor(aid,f.factor_id,f.ciphertext) THEN RETURN false; END IF;
  UPDATE ketso_academy_security_v25.staff_factor SET last_step=p_step WHERE account_id=aid;
  DELETE FROM ketso_academy_security_v25.pending_portal_factor WHERE code_hash=p_hash;
 ELSIF c.requires_mfa AND NOT EXISTS(SELECT 1 FROM ketso_academy_security_v25.staff_factor sf JOIN ketso_academy_security_v25.staff_identity_approval i ON i.account_id=sf.account_id AND i.verified_at=sf.approval_at WHERE sf.account_id=aid) THEN RETURN false;
 END IF;
 -- Public reset does not disable login until a valid one-time link is redeemed.
 IF a.enabled THEN
  IF c.kind<>'reset' OR c.requires_mfa THEN RETURN false; END IF;
  UPDATE ketso_academy_security_v25.staff_account SET enabled=false WHERE id=aid;
 END IF;
 IF NOT ketso_academy_security_v25.claim_staff_code(p_hash,p_password) THEN RAISE EXCEPTION 'Claim failed'; END IF;
 RETURN true;
END $$;
CREATE FUNCTION ketso_academy_security_v25.portal_assign(p_actor text,p_tutor uuid,p_learner uuid,p_active boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s record; tr text; lr text;
BEGIN
 SELECT * INTO s FROM ketso_academy_security_v25.read_staff_session(p_actor);
 IF NOT FOUND OR s.role<>'admin' THEN RETURN false; END IF;
 SELECT staff_registry_ref INTO tr FROM ketso_academy_security_v25.staff_account WHERE id=p_tutor AND organisation_key=s.organisation_key;
 SELECT staff_registry_ref INTO lr FROM ketso_academy_security_v25.staff_account WHERE id=p_learner AND organisation_key=s.organisation_key;
 IF NOT ketso_academy_security_v25.set_staff_tutor_assignment(tr,lr,p_active) THEN RETURN false; END IF;
 INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type,related_account_id,portal_actor_id) VALUES(p_tutor,CASE WHEN p_active THEN 'tutor_assigned' ELSE 'tutor_unassigned' END,p_learner,s.id);
 RETURN true;
END $$;
CREATE FUNCTION ketso_academy_security_v25.portal_disable(p_actor text,p_target uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE s record; target_ref text;
BEGIN
 SELECT * INTO s FROM ketso_academy_security_v25.read_staff_session(p_actor);
 IF NOT FOUND OR s.role<>'admin' THEN RETURN false; END IF;
 SELECT staff_registry_ref INTO target_ref FROM ketso_academy_security_v25.staff_account WHERE id=p_target AND organisation_key=s.organisation_key AND role<>'admin' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT ketso_academy_security_v25.revoke_staff_access(target_ref,true) THEN RETURN false; END IF;
 INSERT INTO ketso_academy_security_v25.staff_access_audit(account_id,event_type,related_account_id,portal_actor_id) VALUES(p_target,'account_disabled',s.id,s.id);
 RETURN true;
END $$;
DO $$
DECLARE signature text;
BEGIN
 FOREACH signature IN ARRAY ARRAY['open_staff_learner_session(uuid,text,text)','portal_accounts(text)','portal_invite(text,text,text,text,boolean,text)','portal_reset(text,text)','portal_code_info(text)','portal_stage_factor(text,uuid,uuid,text)','portal_pending_factor(text)','portal_claim(text,text,uuid,bigint)','portal_assign(text,uuid,uuid,boolean)','portal_disable(text,uuid)'] LOOP
  EXECUTE 'REVOKE ALL ON FUNCTION ketso_academy_security_v25.'||signature||' FROM PUBLIC';
  EXECUTE 'ALTER FUNCTION ketso_academy_security_v25.'||signature||' OWNER TO ketso_academy_identity_owner';
  EXECUTE 'GRANT EXECUTE ON FUNCTION ketso_academy_security_v25.'||signature||' TO ketso_academy_app';
 END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION ketso_academy_security_v25.claim_staff_code(text,text) FROM ketso_academy_app;
REVOKE CREATE ON SCHEMA ketso_academy_security_v25 FROM ketso_academy_identity_owner;

REVOKE ketso_academy_identity_owner FROM CURRENT_USER GRANTED BY CURRENT_USER;

REVOKE ketso_academy_assessment_owner FROM CURRENT_USER GRANTED BY CURRENT_USER;

DO $v2510$ BEGIN IF EXISTS(SELECT 1 FROM (
-- V25.10 review after approved migration but BEFORE creating pilot login.
-- No data changes; zero findings required, not just missing role/schema.
WITH wanted(name) AS (VALUES ('ketso_academy_app'),('ketso_academy_identity_operator'),
 ('ketso_academy_identity_owner'),('ketso_academy_assessment_owner'),('ketso_monitor_reader')),
roles AS (SELECT * FROM pg_roles WHERE rolname IN (SELECT name FROM wanted)),
pilot_ns(name) AS (VALUES ('ketso_academy_security_v25'),('ketso_academy_assessment_v255')),
ns AS (SELECT * FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'),
findings(risk,role_name,object_name) AS (
 SELECT 'missing_role',name::text,'' FROM wanted WHERE NOT EXISTS(SELECT 1 FROM roles WHERE rolname=name)
 UNION ALL SELECT 'missing_schema','',name::text FROM pilot_ns WHERE NOT EXISTS(SELECT 1 FROM ns WHERE nspname=name)
 UNION ALL SELECT 'unsafe_role_flags',rolname::text,'elevated flag or login before approval' FROM roles WHERE rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolcanlogin OR rolinherit
 UNION ALL SELECT 'bad_connection_limit',rolname::text,rolconnlimit::text FROM roles WHERE (rolname='ketso_academy_app' AND rolconnlimit<>2) OR (rolname IN ('ketso_monitor_reader','ketso_academy_identity_operator') AND rolconnlimit<>1)
 UNION ALL SELECT 'role_membership',r.rolname::text,pg_get_userbyid(m.roleid) FROM roles r JOIN pg_auth_members m ON m.member=r.oid
 UNION ALL SELECT 'other_role_can_set_or_inherit_pilot_role',r.rolname::text,pg_get_userbyid(m.member) FROM roles r JOIN pg_auth_members m ON m.roleid=r.oid WHERE m.set_option OR m.inherit_option
 UNION ALL SELECT 'unexpected_schema_create',r.rolname::text,n.nspname::text FROM roles r CROSS JOIN ns n WHERE has_schema_privilege(r.oid,n.oid,'CREATE')
 UNION ALL SELECT 'unexpected_db_create',r.rolname::text,current_database()::text FROM roles r WHERE has_database_privilege(r.oid,current_database(),'CREATE')
 UNION ALL SELECT 'legacy_relation_access',r.rolname::text,n.nspname||'.'||c.relname FROM roles r CROSS JOIN pg_class c JOIN ns n ON n.oid=c.relnamespace WHERE n.nspname NOT IN (SELECT name FROM pilot_ns) AND c.relkind IN ('r','p','v','m','f') AND has_schema_privilege(r.oid,n.oid,'USAGE') AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER'))
 UNION ALL SELECT 'legacy_sequence_access',r.rolname::text,n.nspname||'.'||c.relname FROM roles r CROSS JOIN pg_class c JOIN ns n ON n.oid=c.relnamespace WHERE n.nspname NOT IN (SELECT name FROM pilot_ns) AND c.relkind='S' AND has_schema_privilege(r.oid,n.oid,'USAGE') AND has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE')
 UNION ALL SELECT 'legacy_privileged_routine',r.rolname::text,n.nspname||'.'||p.proname FROM roles r CROSS JOIN pg_proc p JOIN ns n ON n.oid=p.pronamespace WHERE n.nspname NOT IN (SELECT name FROM pilot_ns) AND p.prosecdef AND has_schema_privilege(r.oid,n.oid,'USAGE') AND has_function_privilege(r.oid,p.oid,'EXECUTE')
 UNION ALL SELECT 'PUBLIC_pilot_schema_grant','PUBLIC',n.nspname::text FROM ns n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE n.nspname IN (SELECT name FROM pilot_ns) AND a.grantee=0
 UNION ALL SELECT 'PUBLIC_pilot_routine_grant','PUBLIC',n.nspname||'.'||p.proname FROM pg_proc p JOIN ns n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname IN (SELECT name FROM pilot_ns) AND a.grantee=0 AND a.privilege_type='EXECUTE'
 UNION ALL SELECT 'unsafe_pilot_definer_owner_or_search_path',pg_get_userbyid(p.proowner),n.nspname||'.'||p.proname FROM pg_proc p JOIN ns n ON n.oid=p.pronamespace WHERE n.nspname IN (SELECT name FROM pilot_ns) AND p.prosecdef AND (pg_get_userbyid(p.proowner) NOT IN ('ketso_academy_identity_owner','ketso_academy_assessment_owner') OR NOT coalesce('search_path=pg_catalog'=ANY(p.proconfig),false))
 UNION ALL SELECT 'learning_only_forbidden_function',r.rolname::text,p.proname::text FROM roles r CROSS JOIN pg_proc p JOIN ns n ON n.oid=p.pronamespace WHERE r.rolname='ketso_academy_app' AND n.nspname='ketso_academy_assessment_v255' AND p.proname IN ('upload','download','ai_batch','external_approval','external_ai_batch') AND has_function_privilege(r.oid,p.oid,'EXECUTE')
 UNION ALL SELECT 'learning_only_budget_write',r.rolname::text,c.relname::text FROM roles r CROSS JOIN pg_class c JOIN ns n ON n.oid=c.relnamespace WHERE r.rolname='ketso_academy_app' AND n.nspname='ketso_academy_security_v25' AND c.relname IN ('ai_daily_usage','ai_budget_usage') AND has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')
 UNION ALL SELECT 'unsafe_identity_table',r.rolname::text,c.relname::text FROM roles r CROSS JOIN pg_class c JOIN ns n ON n.oid=c.relnamespace WHERE r.rolname='ketso_academy_app' AND n.nspname='ketso_academy_security_v25' AND c.relname IN ('staff_access_code','staff_factor','pending_portal_factor','staff_session') AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE'))
 UNION ALL SELECT 'unsafe_identity_rpc',r.rolname::text,p.proname::text FROM roles r CROSS JOIN pg_proc p JOIN ns n ON n.oid=p.pronamespace WHERE r.rolname='ketso_academy_app' AND n.nspname='ketso_academy_security_v25' AND p.proname IN ('claim_staff_code','open_staff_session','approve_staff_identity','issue_staff_code','enrol_staff_factor','revoke_staff_access','set_staff_tutor_assignment') AND has_function_privilege(r.oid,p.oid,'EXECUTE')
 UNION ALL SELECT 'missing_required_rpc',r.rolname::text,'assessment api' FROM roles r WHERE r.rolname='ketso_academy_app' AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN ns n ON n.oid=p.pronamespace WHERE n.nspname='ketso_academy_assessment_v255' AND p.proname='api' AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
)
SELECT * FROM findings ORDER BY risk,role_name,object_name
) audit) THEN RAISE EXCEPTION 'V25.10 post-migration permission audit blocked'; END IF; END $v2510$;
COMMIT;
