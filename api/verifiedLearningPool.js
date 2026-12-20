// V25.11 review candidate. Verify actual TLS/database/role and ACL before
// returning a connection to learning code; never use the legacy app pool.
import pg from 'pg';
import {databaseConfig, databaseErrorCode} from './databaseConfig.js';

const PILOT_SCHEMAS = "('ketso_academy_security_v25','ketso_academy_assessment_v255')";
export const LEARNING_CONNECTION_CHECK = `
WITH role_row AS (
 SELECT * FROM pg_catalog.pg_roles WHERE rolname=current_user
), ns AS (
 SELECT oid,nspname FROM pg_catalog.pg_namespace
 WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema'
), legacy AS (
 SELECT * FROM ns WHERE nspname NOT IN ${PILOT_SCHEMAS}
)
SELECT current_database()::text AS database_name,
 current_user::text AS role_name,session_user::text AS session_role,
 COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()),false) AS tls,
 current_setting('search_path')='pg_catalog' AS safe_search_path,
 EXISTS(SELECT 1 FROM role_row WHERE rolcanlogin AND NOT
  (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit)
  AND rolconnlimit=2) AS restricted_role,
 NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m JOIN role_row r ON m.member=r.oid) AS no_membership,
 NOT has_database_privilege(current_user,current_database(),'CREATE')
  AND NOT EXISTS(SELECT 1 FROM ns WHERE has_schema_privilege(current_user,oid,'CREATE')) AS no_create,
 NOT EXISTS(SELECT 1 FROM legacy n JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid
  WHERE c.relkind IN ('r','p','v','m','f') AND has_schema_privilege(current_user,n.oid,'USAGE')
  AND (has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
       OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER'))) AS no_legacy_tables,
 NOT EXISTS(SELECT 1 FROM legacy n JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid
  WHERE c.relkind='S' AND has_schema_privilege(current_user,n.oid,'USAGE')
  AND has_sequence_privilege(current_user,c.oid,'USAGE,SELECT,UPDATE')) AS no_legacy_sequences,
 NOT EXISTS(SELECT 1 FROM legacy n JOIN pg_catalog.pg_proc p ON p.pronamespace=n.oid
  WHERE p.prosecdef AND has_schema_privilege(current_user,n.oid,'USAGE')
  AND has_function_privilege(current_user,p.oid,'EXECUTE')) AS no_legacy_definers,
 EXISTS(SELECT 1 FROM ns WHERE nspname='ketso_academy_security_v25' AND has_schema_privilege(current_user,oid,'USAGE'))
  AND EXISTS(SELECT 1 FROM ns WHERE nspname='ketso_academy_assessment_v255' AND has_schema_privilege(current_user,oid,'USAGE'))
  AND COALESCE(has_function_privilege(current_user,to_regprocedure('ketso_academy_assessment_v255.api(text,text,jsonb)'),'EXECUTE'),false) AS learning_available,
 NOT EXISTS(SELECT 1 FROM ns n JOIN pg_catalog.pg_proc p ON p.pronamespace=n.oid
  WHERE n.nspname='ketso_academy_assessment_v255' AND p.proname IN
  ('upload','download','ai_batch','external_approval','external_ai_batch')
  AND has_function_privilege(current_user,p.oid,'EXECUTE')) AS no_file_or_ai,
 NOT EXISTS(SELECT 1 FROM ns n JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid
  WHERE n.nspname='ketso_academy_security_v25' AND c.relname IN ('ai_daily_usage','ai_budget_usage')
  AND (has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE') OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE'))) AS no_budget_write,
 COALESCE(has_function_privilege(current_user,to_regprocedure('ketso_academy_security_v25.portal_claim(text,text,uuid,bigint)'),'EXECUTE'),false)
 AND NOT EXISTS(SELECT 1 FROM ns n JOIN pg_proc p ON p.pronamespace=n.oid WHERE n.nspname='ketso_academy_security_v25' AND p.proname IN ('claim_staff_code','open_staff_session','approve_staff_identity','issue_staff_code','enrol_staff_factor','revoke_staff_access','set_staff_tutor_assignment') AND has_function_privilege(current_user,p.oid,'EXECUTE')) AND NOT EXISTS(SELECT 1 FROM ns n JOIN pg_class c ON c.relnamespace=n.oid WHERE n.nspname='ketso_academy_security_v25' AND c.relname IN ('staff_access_code','staff_factor','pending_portal_factor','staff_session') AND (has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE'))) AS portal_identity_safe
`;
const CHECKS=['tls','safe_search_path','restricted_role','no_membership','no_create','no_legacy_tables',
 'no_legacy_sequences','no_legacy_definers','learning_available','no_file_or_ai','no_budget_write','portal_identity_safe'];

export function verifiedTarget(env) {
  const u=new URL(env.KETSO_ACADEMY_DATABASE_URL);
  const database=env.KETSO_STAFF_TARGET_DATABASE, host=env.KETSO_STAFF_TARGET_DB_HOST, port=env.KETSO_STAFF_TARGET_DB_PORT;
  if(!/^[a-zA-Z0-9_]{1,63}$/.test(database||'') || !host || !/^[0-9]{1,5}$/.test(port||'') ||
      Number(port)<1 || Number(port)>65535 || u.hostname!==host || (u.port||'5432')!==port ||
      decodeURIComponent(u.pathname.slice(1))!==database || u.username!=='ketso_academy_app' || u.hash)
    throw new Error('Pilot database target not approved');
  const config=databaseConfig(env.KETSO_ACADEMY_DATABASE_URL,{forceTls:true,pilot:true,schema:'pg_catalog',
    ...(env.DB_CA_CERT_PATH?{caPath:env.DB_CA_CERT_PATH}:{})});
  return {database,config};
}

export function assertLearningConnection(row,database) {
  if(row?.database_name!==database||row?.role_name!=='ketso_academy_app'||row?.session_role!=='ketso_academy_app'||
     CHECKS.some(k=>row[k]!==true)) throw Object.assign(new Error('Staff pilot connection refused'),{code:'PILOT_ACL_DENIED'});
}

// Accept at most four concurrent checkout attempts beyond active connections;
// standard pg connection and statement deadlines apply. No cached ACL decision.
export function guardLearningPool(pool,database,{maxPending=4}={}) {
  let pending=0;
  async function connect(){
    if(pending>=maxPending)throw Object.assign(new Error('Staff pilot busy'),{code:'PILOT_BUSY'});
    pending++;let client;
    try{
      client=await pool.connect();
      const result=await client.query(LEARNING_CONNECTION_CHECK);
      assertLearningConnection(result.rows[0],database);
      return client;
    }catch(error){if(client)client.release(error);throw error;}
    finally{pending--;}
  }
  async function query(...args){
    const c=await connect();let failure;
    try{return await c.query(...args);}
    catch(e){failure=e;throw e;}finally{c.release(failure);}
  }
  return Object.freeze({connect,query,end:()=>pool.end()});
}
export function createVerifiedLearningPool(env) {
  const {database,config}=verifiedTarget(env);
  const pool=new pg.Pool({...config,max:2,connectionTimeoutMillis:3000,
    idleTimeoutMillis:10000,statement_timeout:5000,idle_in_transaction_session_timeout:5000,
    application_name:'ketso-learning-pilot'});
  pool.on('error',error=>console.error('Staff pilot pool error',{code:databaseErrorCode(error)}));
  return guardLearningPool(pool,database);
}
