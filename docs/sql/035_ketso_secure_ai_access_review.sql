-- Read-only AFTER 034 on disposable or explicitly approved staging. No rows
-- expected; roles must exist. Detect business schema grants via PUBLIC.
WITH roles AS (
 SELECT oid,rolname FROM pg_roles WHERE rolname IN ('ketso_academy_app','ketso_academy_identity_operator','ketso_academy_identity_owner','ketso_academy_assessment_owner','ketso_monitor_reader')
)
SELECT r.rolname AS role,'unexpected_schema_create' AS risk,n.nspname AS object
FROM roles r CROSS JOIN pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND has_schema_privilege(r.oid,n.oid,'CREATE')
UNION ALL
SELECT r.rolname,'unexpected_relation_access',n.nspname||'.'||c.relname
FROM roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema'
AND has_schema_privilege(r.oid,n.oid,'USAGE')
AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE'))
AND (
 n.nspname NOT IN ('ketso_academy_security_v25','ketso_academy_assessment_v255')
 OR (n.nspname='ketso_academy_assessment_v255' AND r.rolname<>'ketso_academy_assessment_owner')
 OR (n.nspname='ketso_academy_security_v25' AND r.rolname='ketso_academy_assessment_owner' AND c.relname NOT IN ('staff_account','staff_identity_approval','staff_tutor_assignment'))
)
UNION ALL
SELECT r.rolname,'unexpected_definer_execute',n.nspname||'.'||p.oid::regprocedure::text
FROM roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.prosecdef AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema'
AND has_schema_privilege(r.oid,n.oid,'USAGE') AND has_function_privilege(r.oid,p.oid,'EXECUTE')
AND (
 n.nspname NOT IN ('ketso_academy_security_v25','ketso_academy_assessment_v255')
 OR (n.nspname='ketso_academy_assessment_v255' AND NOT (r.rolname='ketso_academy_assessment_owner' OR (r.rolname='ketso_academy_app' AND p.proname IN ('api','upload','download','external_approval','external_ai_batch'))))
 OR (n.nspname='ketso_academy_security_v25' AND r.rolname='ketso_academy_assessment_owner' AND p.proname<>'read_staff_session')
)
ORDER BY 1,2,3;
-- Sensitive new tables are inaccessible to all runtime and operator roles.
SELECT r.rolname AS role,c.relname AS object
FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE r.rolname IN ('ketso_academy_app','ketso_academy_identity_operator','ketso_monitor_reader','ketso_academy_assessment_owner')
 AND n.nspname='ketso_academy_security_v25' AND c.relname IN ('staff_factor','staff_factor_audit')
 AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE'));
