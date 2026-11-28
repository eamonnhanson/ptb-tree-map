-- Apply 027, 028, then 029 before enabling portal requests.
-- Candidate only. Run against a disposable database first; never automatically.
BEGIN;
-- Existing Academy IDs remain authoritative. No historical rows are rewritten.
CREATE TABLE IF NOT EXISTS public.academy_portal_accounts (
 issuer text NOT NULL, subject text NOT NULL,
 academy_student_id bigint NOT NULL UNIQUE REFERENCES public.academy_students(id),
 verified_email text NOT NULL UNIQUE,
 public_profile boolean NOT NULL DEFAULT false,
 photo_key text, revision integer NOT NULL DEFAULT 0,
 PRIMARY KEY(issuer,subject)
);
CREATE TABLE IF NOT EXISTS public.academy_portal_requests (
 issuer text NOT NULL, subject text NOT NULL, request_id uuid NOT NULL,
 body_hash text NOT NULL, result jsonb NOT NULL,
 PRIMARY KEY(issuer,subject,request_id)
);
CREATE OR REPLACE FUNCTION public.register_academy_portal(
 p_issuer text,p_subject text,p_email text,p_name text,p_courses text[],
 p_token text,p_consent boolean,p_photo text,p_request uuid,p_hash text,p_expected text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path TO public AS $$
DECLARE sid bigint; matches integer; existing record; prior record; c text; target_cohort text; result jsonb;
BEGIN
 IF p_issuer IS NULL OR p_issuer='' OR p_subject IS NULL OR p_subject=''
 OR p_email IS NULL OR p_email<>lower(trim(p_email)) OR position('@' in p_email)<2
 OR p_name IS NULL OR length(trim(p_name)) NOT BETWEEN 2 AND 150
 OR p_courses IS NULL OR cardinality(p_courses)>3
 OR NOT p_courses <@ ARRAY['online_tree_planting','arboriculture_1','donor_investor_funding']::text[]
 THEN RAISE EXCEPTION 'Invalid portal registration' USING ERRCODE='22023'; END IF;
 -- Fixed ordering serializes competing registrations and the CRM bridge.
 PERFORM pg_advisory_xact_lock(hashtextextended('academy-email:'||p_email,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('academy-subject:'||p_issuer||':'||p_subject,0));
 SELECT * INTO prior FROM academy_portal_requests
 WHERE issuer=p_issuer AND subject=p_subject AND request_id=p_request;
 IF FOUND THEN
  IF prior.body_hash<>p_hash THEN RAISE EXCEPTION 'Idempotency conflict' USING ERRCODE='23505'; END IF;
  RETURN prior.result;
 END IF;
 SELECT * INTO existing FROM academy_portal_accounts WHERE issuer=p_issuer AND subject=p_subject;
 IF FOUND THEN
  IF existing.verified_email<>p_email THEN RAISE EXCEPTION 'Identity conflict' USING ERRCODE='23505'; END IF;
  sid:=existing.academy_student_id;
 ELSE
  SELECT count(*),min(id) INTO matches,sid FROM academy_students WHERE lower(trim(email))=p_email;
  IF matches>1 THEN RAISE EXCEPTION 'Staff identity resolution required' USING ERRCODE='23505'; END IF;
  IF matches=1 THEN
   IF p_token IS NULL OR p_token='' OR NOT EXISTS (
    SELECT 1 FROM academy_students s WHERE s.id=sid AND (s.upload_token=p_token OR EXISTS(
     SELECT 1 FROM academy_course_enrollments e WHERE e.academy_student_id=s.id AND e.enrollment_token=p_token))
   ) THEN RAISE EXCEPTION 'Personal course token required' USING ERRCODE='42501'; END IF;
  ELSE
   -- Requires the existing Zoho ID column to permit NULL. Never fabricate a CRM ID.
   INSERT INTO academy_students(full_name,email,upload_token,status,onboarding_status,created_at_utc,updated_at_utc)
   VALUES(trim(p_name),p_email,replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),'registered','not_started',now(),now())
   RETURNING id INTO sid;
   UPDATE academy_students SET ketso_student_id=id WHERE id=sid AND ketso_student_id IS NULL;
  END IF;
  INSERT INTO academy_portal_accounts(issuer,subject,academy_student_id,verified_email,public_profile,photo_key)
  VALUES(p_issuer,p_subject,sid,p_email,p_consent,p_photo);
 END IF;
 IF p_expected IS NOT NULL AND p_expected<>sid::text THEN RAISE EXCEPTION 'Canonical identity conflict' USING ERRCODE='23505'; END IF;
 -- Lock the canonical row. Existing enrolments, including withdrawn/completed, retain status.
 SELECT cohort INTO target_cohort FROM academy_students WHERE id=sid FOR UPDATE;
 FOREACH c IN ARRAY p_courses LOOP
  PERFORM enroll_academy_student(sid,c,target_cohort,replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''),'active');
 END LOOP;
 SELECT jsonb_build_object('student_id',sid::text,'enrolments',COALESCE(jsonb_agg(jsonb_build_object('course_key',course_key,'cohort',cohort,'status',status)),'[]'::jsonb))
 INTO result FROM academy_course_enrollments WHERE academy_student_id=sid;
 INSERT INTO academy_portal_requests VALUES(p_issuer,p_subject,p_request,p_hash,result);
 RETURN result;
END; $$;
COMMIT;
