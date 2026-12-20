-- READ-ONLY review. Run only on an identified approved database after V25.3 migration.
-- Any returned row blocks monitor LOGIN until evaluated. Do not blanket-revoke PUBLIC grants.
WITH r AS (SELECT oid,rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls FROM pg_roles WHERE rolname='ketso_monitor_reader')
SELECT 'role_missing' AS risk,'ketso_monitor_reader' AS object WHERE NOT EXISTS(SELECT 1 FROM r)
UNION ALL SELECT 'privileged_role_flags','ketso_monitor_reader' FROM r WHERE rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
UNION ALL SELECT 'role_membership','ketso_monitor_reader' FROM pg_auth_members m JOIN r ON m.member=r.oid
UNION ALL SELECT 'database_create',current_database() FROM r WHERE has_database_privilege(r.oid,current_database(),'CREATE')
UNION ALL SELECT 'schema_create',n.nspname FROM pg_namespace n CROSS JOIN r WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND has_schema_privilege(r.oid,n.oid,'CREATE')
UNION ALL SELECT 'unexpected_relation_access',n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN r
WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND c.relkind IN('r','p','v','m','f') AND has_schema_privilege(r.oid,n.oid,'USAGE')
AND (n.nspname||'.'||c.relname<>'ketso_academy_security_v25.pilot_monitor_summary' AND has_any_column_privilege(r.oid,c.oid,'SELECT') OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE,REFERENCES') OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER'))
UNION ALL SELECT 'unexpected_sequence_access',n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN r
WHERE c.relkind='S' AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND has_schema_privilege(r.oid,n.oid,'USAGE') AND has_sequence_privilege(r.oid,c.oid,'SELECT,USAGE,UPDATE')
UNION ALL SELECT 'privileged_routine_execute',n.nspname||'.'||p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN r
WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND has_schema_privilege(r.oid,n.oid,'USAGE') AND has_function_privilege(r.oid,p.oid,'EXECUTE')
ORDER BY 1,2;
