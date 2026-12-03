-- READ ONLY. Run on the actual Render application-role connection, not as owner/admin.
-- No approval call, EXPLAIN ANALYZE, row contents, secret values or grants.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';
SELECT current_user AS runtime_role, current_schema() AS schema,
 current_setting('search_path') AS search_path,
 current_setting('transaction_read_only') AS inspection_is_read_only,
 current_setting('default_transaction_read_only') AS role_default_read_only;

-- All columns: reviewSecureSubmission uses SELECT * ... FOR UPDATE.
SELECT c.relname AS relation,a.attname AS column_name,format_type(a.atttypid,a.atttypmod) AS data_type,
 a.attnotnull AS not_null,
 has_column_privilege(current_user,c.oid,a.attname,'SELECT') AS can_select
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid
WHERE n.nspname='public' AND c.relname IN ('photo_uploads_review','academy_point_events')
 AND a.attnum>0 AND NOT a.attisdropped
ORDER BY c.relname,a.attnum;

WITH required(relation,column_name,privilege) AS (
 SELECT 'public.photo_uploads_review',unnest(ARRAY['review_status','verification_status',
 'public_gallery_status','is_visible_in_gallery','points_awarded','reviewed_by',
 'reviewed_at_utc','approved_at','rejected_reason']),'UPDATE'
 UNION ALL SELECT 'public.academy_point_events',unnest(ARRAY['points','metadata']),'UPDATE'
 UNION ALL SELECT 'public.academy_point_events',unnest(ARRAY['academy_student_id',
 'event_key','event_label','points','source_table','source_id','metadata']),'INSERT'
)
SELECT relation,column_name,privilege,
 has_column_privilege(current_user,relation,column_name,privilege) AS allowed
FROM required ORDER BY relation,privilege,column_name;
SELECT has_table_privilege(current_user,'public.academy_point_events','DELETE') AS can_delete_rejected_event;

-- INSERT may invoke a serial/identity sequence; existing inserts into the review table do not prove this grant.
WITH seq AS (SELECT pg_get_serial_sequence('public.academy_point_events','id') AS name)
SELECT name,CASE WHEN name IS NOT NULL THEN has_sequence_privilege(current_user,name,'USAGE')
 OR has_sequence_privilege(current_user,name,'UPDATE') END AS can_nextval FROM seq;
SELECT table_name,column_name,column_default,is_identity,identity_generation
FROM information_schema.columns WHERE table_schema='public'
 AND table_name='academy_point_events' ORDER BY ordinal_position;
SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 AND c.relname IN ('photo_uploads_review','academy_point_events');
SELECT tablename,policyname,roles,cmd FROM pg_policies WHERE schemaname='public'
 AND tablename IN ('photo_uploads_review','academy_point_events');
SELECT c.relname,con.conname,con.contype,pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
 AND c.relname IN ('photo_uploads_review','academy_point_events');
SELECT event_object_table,trigger_name,action_timing,event_manipulation
FROM information_schema.triggers WHERE event_object_schema='public'
 AND event_object_table IN ('photo_uploads_review','academy_point_events');
ROLLBACK;
