-- Corrective function-only migration. Does not modify any existing row or index.
-- Requires the existing academy_course_enrollments_identity_idx and token uniqueness.
BEGIN;
CREATE OR REPLACE FUNCTION public.enroll_academy_student(
 p_academy_student_id bigint, p_course_key text, p_cohort text,
 p_enrollment_token text, p_status text DEFAULT 'active'
) RETURNS public.academy_course_enrollments
LANGUAGE plpgsql SET search_path TO public AS $$
DECLARE result public.academy_course_enrollments; effective_token text;
BEGIN
 IF p_course_key IS NULL OR p_course_key NOT IN
 ('online_tree_planting','arboriculture_1','donor_investor_funding') THEN
  RAISE EXCEPTION 'Unknown Academy course' USING ERRCODE='22023';
 END IF;
 IF p_status IS NULL OR p_status NOT IN ('invited','active','completed','withdrawn') THEN
  RAISE EXCEPTION 'Invalid enrolment status' USING ERRCODE='22023';
 END IF;
 -- Same lock order as portal registration; serializes function callers per student.
 PERFORM 1 FROM public.academy_students WHERE id=p_academy_student_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Student not found' USING ERRCODE='23503'; END IF;
 effective_token:=COALESCE(NULLIF(trim(p_enrollment_token),''),
   replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''));
 LOOP
  SELECT * INTO result FROM public.academy_course_enrollments
  WHERE academy_student_id=p_academy_student_id AND course_key=p_course_key
    AND COALESCE(cohort,'')=COALESCE(p_cohort,'') FOR UPDATE;
  IF FOUND THEN RETURN result; END IF;
  INSERT INTO public.academy_course_enrollments
   (academy_student_id,course_key,cohort,enrollment_token,status)
  VALUES(p_academy_student_id,p_course_key,p_cohort,effective_token,p_status)
  ON CONFLICT (academy_student_id,course_key,(COALESCE(cohort,''))) DO NOTHING
  RETURNING * INTO result;
  IF FOUND THEN RETURN result; END IF;
  -- READ COMMITTED: a direct concurrent INSERT may have won after SELECT.
  -- Re-read its committed row. Token collisions remain errors, never mislinked.
 END LOOP;
END; $$;
COMMIT;
