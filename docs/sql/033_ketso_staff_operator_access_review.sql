-- Read-only preflight, AFTER the local/approved staging migration and BEFORE LOGIN.
-- No rows is the desired result IF the role exists. Verify presence separately.
-- Any positive result blocks pilot activation until reviewed. Never revoke PUBLIC
-- privileges from an existing schema or function merely to fix a pilot.
WITH app AS (SELECT oid FROM pg_roles WHERE rolname='ketso_academy_identity_operator')
SELECT 'schema_create' AS risk, n.nspname AS object
FROM pg_namespace n CROSS JOIN app
WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
  AND has_schema_privilege(app.oid,n.oid,'CREATE')
UNION ALL
SELECT 'non_pilot_relation_access', n.nspname||'.'||c.relname
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN app
WHERE c.relkind IN ('r','p','v','m','f')
  AND n.nspname NOT LIKE 'pg_%'
  AND n.nspname NOT IN ('information_schema','ketso_academy_security_v25')
  AND has_schema_privilege(app.oid,n.oid,'USAGE')
  AND (has_any_column_privilege(app.oid,c.oid,'SELECT,INSERT,UPDATE')
       OR has_table_privilege(app.oid,c.oid,'DELETE,TRUNCATE'))
UNION ALL
SELECT 'non_pilot_privileged_routine',n.nspname||'.'||p.oid::regprocedure::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN app
WHERE p.prosecdef AND n.nspname NOT LIKE 'pg_%'
  AND n.nspname NOT IN ('information_schema','ketso_academy_security_v25')
  AND has_schema_privilege(app.oid,n.oid,'USAGE')
  AND has_function_privilege(app.oid,p.oid,'EXECUTE')
ORDER BY 1,2;
