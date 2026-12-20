-- V25.10 SAFE READ-ONLY, single SELECT, no business record contents or secrets.
-- Run on intended Aiven database in Beekeeper. Do not execute migration files.
WITH
proposed(name) AS (VALUES ('ketso_academy_app'),('ketso_academy_identity_operator'),
 ('ketso_academy_identity_owner'),('ketso_academy_assessment_owner'),('ketso_monitor_reader')),
pilot_schema(name) AS (VALUES ('ketso_academy_security_v25'),('ketso_academy_assessment_v255')),
ns AS (SELECT * FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'),
ns_acl AS (
 SELECT n.oid,n.nspname,a.privilege_type FROM ns n
 CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE a.grantee=0
),
open_ns AS (SELECT oid FROM ns_acl WHERE privilege_type='USAGE'),
rel AS (SELECT c.*,n.nspname FROM pg_class c JOIN ns n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f','S')),
public_rel AS (
 SELECT r.nspname||'.'||r.relname AS obj,a.privilege_type
 FROM rel r JOIN open_ns n ON n.oid=r.relnamespace
 CROSS JOIN LATERAL aclexplode(coalesce(r.relacl,acldefault(CASE WHEN r.relkind='S' THEN 's'::"char" ELSE 'r'::"char" END,r.relowner))) a
 WHERE a.grantee=0
 UNION
 SELECT r.nspname||'.'||r.relname||'.'||t.attname,a.privilege_type
 FROM rel r JOIN open_ns n ON n.oid=r.relnamespace JOIN pg_attribute t ON t.attrelid=r.oid
 CROSS JOIN LATERAL aclexplode(t.attacl) a WHERE t.attnum>0 AND NOT t.attisdropped AND a.grantee=0
),
public_routines AS (
 SELECT n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' AS obj,p.prosecdef
 FROM pg_proc p JOIN ns n ON n.oid=p.pronamespace JOIN open_ns o ON o.oid=n.oid
 CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
),
findings(severity,check_name,object_name) AS (
 SELECT 'BLOCK','proposed_role_already_exists',rolname::text FROM pg_roles WHERE rolname IN (SELECT name FROM proposed)
 UNION ALL SELECT 'REVIEW','backup_role_already_exists',rolname::text FROM pg_roles WHERE rolname='ketso_backup_reader'
 UNION ALL SELECT 'BLOCK','proposed_schema_already_exists',nspname::text FROM ns WHERE nspname IN (SELECT name FROM pilot_schema)
 UNION ALL SELECT 'BLOCK','PUBLIC_schema_create',nspname::text FROM ns_acl WHERE privilege_type='CREATE'
 UNION ALL SELECT 'BLOCK','PUBLIC_relation_or_column_or_sequence_access',obj||' ['||privilege_type||']' FROM public_rel
 UNION ALL SELECT CASE WHEN prosecdef THEN 'BLOCK' ELSE 'REVIEW' END,'PUBLIC_routine_execute',obj FROM public_routines
 UNION ALL SELECT 'BLOCK','PUBLIC_database_create',current_database()::text FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CREATE'
 UNION ALL SELECT 'REVIEW','PUBLIC_database_temp',current_database()::text FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='TEMPORARY'
 UNION ALL SELECT 'REVIEW','PUBLIC_explicit_default_acl',pg_get_userbyid(d.defaclrole)||':'||coalesce(n.nspname,'all schemas')||':'||d.defaclobjtype::text||':'||a.privilege_type FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE a.grantee=0
 UNION ALL SELECT 'REVIEW','RLS_requires_complete_backup_review',nspname||'.'||relname FROM rel WHERE relrowsecurity
 UNION ALL SELECT 'REVIEW','foreign_table_or_large_object_backup_review',nspname||'.'||relname FROM rel WHERE relkind='f'
 UNION ALL SELECT 'REVIEW','foreign_table_or_large_object_backup_review','large objects exist (content not queried)' WHERE EXISTS(SELECT 1 FROM pg_largeobject_metadata)
 UNION ALL SELECT 'REVIEW','migration_executor_needs_createrole_and_database_create',current_user::text FROM pg_roles WHERE rolname=current_user AND NOT (rolsuper OR rolcreaterole AND has_database_privilege(current_user,current_database(),'CREATE'))
),
grouped AS (
 SELECT severity,check_name,count(*)::int AS finding_count,(array_agg(DISTINCT object_name ORDER BY object_name))[1:20] AS examples FROM findings GROUP BY severity,check_name
)
SELECT severity,check_name,finding_count,examples FROM grouped
UNION ALL SELECT 'INFO','database_and_version',1,ARRAY[current_database()::text,current_setting('server_version')]
UNION ALL SELECT 'INFO','current_executor',1,ARRAY[current_user::text,'createrole='||rolcreaterole,'superuser='||rolsuper,'database_create='||has_database_privilege(current_user,current_database(),'CREATE')] FROM pg_roles WHERE rolname=current_user
UNION ALL SELECT 'INFO','non_system_relation_inventory',count(*)::int,ARRAY['tables, views, foreign tables and sequences; contents not queried'] FROM rel
UNION ALL SELECT 'INFO','legacy_runtime_role_flags',count(*)::int,coalesce(array_agg(rolname||': login='||rolcanlogin||', super='||rolsuper||', createrole='||rolcreaterole||', bypassrls='||rolbypassrls ORDER BY rolname),ARRAY[]::text[]) FROM pg_roles WHERE rolname IN ('web_ro','web_rw','zapier_user','avnadmin')
UNION ALL SELECT 'INFO','legacy_effective_relation_privileges:'||r.rolname,count(*)::int,ARRAY['readable objects='||count(*) FILTER(WHERE has_schema_privilege(r.oid,t.relnamespace,'USAGE') AND has_any_column_privilege(r.oid,t.oid,'SELECT')),'writable objects='||count(*) FILTER(WHERE has_schema_privilege(r.oid,t.relnamespace,'USAGE') AND (has_any_column_privilege(r.oid,t.oid,'INSERT,UPDATE') OR has_table_privilege(r.oid,t.oid,'DELETE,TRUNCATE')))] FROM pg_roles r CROSS JOIN rel t WHERE r.rolname IN ('web_ro','web_rw','zapier_user') AND t.relkind IN ('r','p','v','m','f') GROUP BY r.rolname
UNION ALL SELECT 'INFO','legacy_role_memberships',count(*)::int,coalesce(array_agg(pg_get_userbyid(m.member)||' -> '||pg_get_userbyid(m.roleid)||' [admin='||m.admin_option||', inherit='||m.inherit_option||', set='||m.set_option||']' ORDER BY pg_get_userbyid(m.member),pg_get_userbyid(m.roleid)),ARRAY[]::text[]) FROM pg_auth_members m WHERE pg_get_userbyid(m.member) IN ('web_ro','web_rw','zapier_user','avnadmin')
UNION ALL SELECT 'INFO','extension_inventory',count(*)::int,coalesce(array_agg(extname||':'||extversion ORDER BY extname),ARRAY[]::text[]) FROM pg_extension
ORDER BY severity,check_name;
