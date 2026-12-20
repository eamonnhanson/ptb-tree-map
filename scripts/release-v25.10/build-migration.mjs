import fs from 'node:fs/promises';
const root=new URL('../../',import.meta.url);
const base=['031_ketso_staff_pilot_security_v25.sql','032_ketso_staff_pilot_monitoring_v25_3.sql','033_ketso_staff_access_v25_4.sql','034_ketso_checklist_assessment_v25_5.sql','035_ketso_secure_ai_pilot_v25_6.sql'];
const ownerRoles=['ketso_academy_identity_owner','ketso_academy_assessment_owner'];
export async function buildMigration(){
 let result='-- V25.10 REVIEW ONLY: atomic migration candidate. NOT AUTHORIZED FOR PRODUCTION.\nBEGIN;\nSET LOCAL lock_timeout=\'3s\';\nSET LOCAL statement_timeout=\'45s\';\nSET LOCAL search_path=pg_catalog;\nSET LOCAL createrole_self_grant=\'\';\n';
 // Unset by default; separate, later authorised session must supply both
 // an approval marker and exact target DB. No secrets in the marker.
 result+="DO $v2510$ BEGIN IF current_setting('ketso.v2510_release_approved',true) IS DISTINCT FROM 'confirmed-change-window' OR current_setting('ketso.v2510_target_database',true) IS DISTINCT FROM current_database() OR current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND NOT rolsuper AND rolcreaterole AND has_database_privilege(current_user,current_database(),'CREATE')) THEN RAISE EXCEPTION 'V25.10 review-only migration: approval, target or restricted administrator not verified'; END IF; END $v2510$;\n";
 const pre=(await fs.readFile(new URL('docs/v25/release-v25.10/pre-migration-read-only.sql',root),'utf8')).trim().replace(/;$/,'');
 result+="DO $v2510$ BEGIN IF EXISTS(SELECT 1 FROM (\n"+pre+"\n) audit WHERE severity='BLOCK') THEN RAISE EXCEPTION 'V25.10 pre-migration permission audit blocked'; END IF; END $v2510$;\n";
 for(const f of base){
  let s=await fs.readFile(new URL('docs/sql/'+f,root),'utf8');
  if((s.match(/^BEGIN;$/gm)||[]).length!==1||(s.match(/^COMMIT;$/gm)||[]).length!==1)throw Error('Historical transaction structure changed');
  s=s.replace(/^BEGIN;\r?\n/m,'').replace(/^COMMIT;\r?\n?/m,'');
  for(const name of ownerRoles){
   const pattern=new RegExp('^CREATE ROLE '+name+'[^;]+;','m');
   s=s.replace(pattern,m=>m+'\nGRANT '+name+' TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;');
  }
  result+='\n-- '+f+'\n'+s+'\n';
 }
 result+=await fs.readFile(new URL('docs/v25/release-v25.10/036_learning_only_candidate.sql',root),'utf8');
 result+=await fs.readFile(new URL('docs/v25/release-v25.10/037_portal_accounts.sql',root),'utf8');
 // Leave role-creator's built-in ADMIN membership only, remove its temporary
 // self-issued membership, not another grantor's existing memberships.
 for(const name of ownerRoles)result+='\nREVOKE '+name+' FROM CURRENT_USER GRANTED BY CURRENT_USER;\n';
 const post=(await fs.readFile(new URL('docs/v25/release-v25.10/post-migration-read-only.sql',root),'utf8')).trim().replace(/;$/,'');
 result+="\nDO $v2510$ BEGIN IF EXISTS(SELECT 1 FROM (\n"+post+"\n) audit) THEN RAISE EXCEPTION 'V25.10 post-migration permission audit blocked'; END IF; END $v2510$;\nCOMMIT;\n";
 return result;
}
if(process.argv[1]?.endsWith('/build-migration.mjs'))await fs.writeFile(new URL('docs/v25/release-v25.10/atomic-candidate-031-037.REVIEW-ONLY.sql',root),await buildMigration());
