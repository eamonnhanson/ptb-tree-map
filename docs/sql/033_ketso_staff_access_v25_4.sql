-- LOCAL REVIEW ONLY. Apply after 031 and 032 to an approved isolated staging/fixture.
BEGIN;
CREATE ROLE ketso_academy_identity_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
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
COMMIT;
