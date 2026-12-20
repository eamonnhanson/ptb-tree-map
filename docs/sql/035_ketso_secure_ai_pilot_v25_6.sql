-- LOCAL REVIEW ONLY. Additive migration after 031-034. Verify staging target.
BEGIN;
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
COMMIT;
