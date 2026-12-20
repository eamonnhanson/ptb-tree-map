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
