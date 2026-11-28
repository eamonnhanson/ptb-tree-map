-- READ ONLY: reports access and generates missing narrow grants; executes no GRANT.
-- Run in the production database as an administrator able to inspect these objects.
-- Preserve existing legacy permissions; this describes only the new portal's needs.
BEGIN READ ONLY;
SELECT current_database() AS database_name, current_user AS inspection_role,
       current_setting('server_version') AS server_version;
SELECT rolname,rolcanlogin,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='web_ro';

WITH requirements(relation,column_name,privilege) AS (
 VALUES
 ('public.academy_students','id','SELECT'),
 ('public.academy_students','email','SELECT'),
 ('public.academy_students','full_name','SELECT'),
 ('public.academy_students','cohort','SELECT'),
 ('public.academy_students','upload_token','SELECT'),
 ('public.academy_students','ketso_student_id','SELECT'),
 ('public.academy_students','full_name','INSERT'),
 ('public.academy_students','email','INSERT'),
 ('public.academy_students','upload_token','INSERT'),
 ('public.academy_students','status','INSERT'),
 ('public.academy_students','onboarding_status','INSERT'),
 ('public.academy_students','created_at_utc','INSERT'),
 ('public.academy_students','updated_at_utc','INSERT'),
 ('public.academy_students','ketso_student_id','UPDATE'),
 ('public.academy_students','full_name','UPDATE'),
 ('public.academy_students','updated_at_utc','UPDATE'),
 ('public.academy_course_enrollments','academy_student_id','INSERT'),
 ('public.academy_course_enrollments','course_key','INSERT'),
 ('public.academy_course_enrollments','cohort','INSERT'),
 ('public.academy_course_enrollments','enrollment_token','INSERT'),
 ('public.academy_course_enrollments','status','INSERT'),
 -- SELECT FOR UPDATE needs UPDATE privilege on at least one column.
 -- No application UPDATE of enrolment IDs is introduced.
 ('public.academy_course_enrollments','id','UPDATE'),
 ('public.academy_portal_accounts','issuer','INSERT'),
 ('public.academy_portal_accounts','subject','INSERT'),
 ('public.academy_portal_accounts','academy_student_id','INSERT'),
 ('public.academy_portal_accounts','verified_email','INSERT'),
 ('public.academy_portal_accounts','public_profile','INSERT'),
 ('public.academy_portal_accounts','photo_key','INSERT'),
 ('public.academy_portal_accounts','public_profile','UPDATE'),
 ('public.academy_portal_accounts','photo_key','UPDATE'),
 ('public.academy_portal_accounts','revision','UPDATE'),
 ('public.academy_portal_requests','issuer','INSERT'),
 ('public.academy_portal_requests','subject','INSERT'),
 ('public.academy_portal_requests','request_id','INSERT'),
 ('public.academy_portal_requests','body_hash','INSERT'),
 ('public.academy_portal_requests','result','INSERT'),
 ('public.photo_uploads_review','academy_student_id','SELECT'),
 ('public.photo_uploads_review','course_key','SELECT'),
 ('public.photo_uploads_review','lesson_key','SELECT'),
 ('public.photo_uploads_review','points_awarded','SELECT'),
 ('public.photo_uploads_review','review_status','SELECT')
 UNION ALL
 -- These three records are read using SELECT * / RETURNING *.
 SELECT 'public.'||c.relname,a.attname,'SELECT'
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_attribute a ON a.attrelid=c.oid
 WHERE n.nspname='public' AND c.relname IN
 ('academy_course_enrollments','academy_portal_accounts','academy_portal_requests')
 AND a.attnum>0 AND NOT a.attisdropped
), checks AS (
 SELECT *,CASE WHEN relation='public.academy_course_enrollments' AND privilege='UPDATE'
 THEN has_any_column_privilege('web_ro',relation,'UPDATE')
 ELSE has_column_privilege('web_ro',relation,column_name,privilege) END AS allowed
 FROM requirements
)
SELECT relation,privilege,bool_and(allowed) AS allowed,
 CASE WHEN NOT bool_and(allowed) THEN format(
 'GRANT %s (%s) ON TABLE %s TO web_ro;',privilege,
 string_agg(format('%I',column_name),', ' ORDER BY column_name) FILTER(WHERE NOT allowed),relation)
 END AS missing_grant
FROM checks GROUP BY relation,privilege ORDER BY relation,privilege;

WITH sequences AS (
 SELECT pg_get_serial_sequence('public.academy_students','id') AS name
 UNION SELECT pg_get_serial_sequence('public.academy_course_enrollments','id')
)
SELECT name,has_sequence_privilege('web_ro',name,'USAGE') AS allowed,
 CASE WHEN NOT has_sequence_privilege('web_ro',name,'USAGE')
 THEN format('GRANT USAGE ON SEQUENCE %s TO web_ro;',name) END AS missing_grant
FROM sequences WHERE name IS NOT NULL;

WITH functions(signature) AS (VALUES
 ('public.register_academy_portal(text,text,text,text,text[],text,boolean,text,uuid,text,text)'),
 ('public.enroll_academy_student(bigint,text,text,text,text)')
)
SELECT signature,has_function_privilege('web_ro',signature,'EXECUTE') AS allowed,
 CASE WHEN NOT has_function_privilege('web_ro',signature,'EXECUTE')
 THEN format('GRANT EXECUTE ON FUNCTION %s TO web_ro;',signature) END AS missing_grant
FROM functions;

SELECT 'database CONNECT' AS requirement,
 has_database_privilege('web_ro',current_database(),'CONNECT') AS allowed,
 CASE WHEN NOT has_database_privilege('web_ro',current_database(),'CONNECT')
 THEN format('GRANT CONNECT ON DATABASE %I TO web_ro;',current_database()) END AS missing_grant
UNION ALL
SELECT 'public schema USAGE',has_schema_privilege('web_ro','public','USAGE'),
 CASE WHEN NOT has_schema_privilege('web_ro','public','USAGE')
 THEN 'GRANT USAGE ON SCHEMA public TO web_ro;' END;

-- 028 is SECURITY DEFINER: inspect its owner separately; do not grant CRM execution to web_ro.
SELECT pg_get_userbyid(p.proowner) AS crm_owner,p.prosecdef,
 has_column_privilege(p.proowner,'public.academy_portal_accounts','academy_student_id','SELECT') AS allowed,
 CASE WHEN NOT has_column_privilege(p.proowner,'public.academy_portal_accounts','academy_student_id','SELECT')
 THEN format('GRANT SELECT (academy_student_id) ON TABLE public.academy_portal_accounts TO %I;',pg_get_userbyid(p.proowner)) END AS missing_grant
FROM pg_proc p WHERE p.oid=to_regprocedure(
 'public.process_academy_student_from_crm(text,text,text,text,text,text,text,text,text,text,boolean)');

SELECT c.oid::regclass AS relation,c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c WHERE c.oid IN (
 'public.academy_students'::regclass,'public.academy_course_enrollments'::regclass,
 'public.academy_portal_accounts'::regclass,'public.academy_portal_requests'::regclass,
 'public.photo_uploads_review'::regclass);
SELECT schemaname,tablename,policyname,roles,cmd,qual,with_check FROM pg_policies
WHERE schemaname='public' AND tablename IN
('academy_students','academy_course_enrollments','academy_portal_accounts','academy_portal_requests','photo_uploads_review');
COMMIT;
-- Also run on the ACTUAL Render-role connection (not merely an administrator connection):
-- SELECT current_user,current_setting('transaction_read_only'),current_setting('default_transaction_read_only');
-- Expected: web_ro, off, off. Do not change role defaults or RLS automatically.
