// Restore the actual V25.6 synthetic Academy state including role definitions,
// routines, ACLs, sessions, factors, approvals and budget ledger. No live targets.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { makeCluster, localCommand, verifyMarker } from './native-cluster.mjs';
import { fixtureDb, sha256 } from './policy.mjs';
const S='ketso_academy_security_v25',A='ketso_academy_assessment_v255';
const runtime=['ketso_academy_app','ketso_academy_identity_operator','ketso_academy_identity_owner','ketso_academy_assessment_owner','ketso_monitor_reader'];
const name=n=>{if(!/^[a-z_][a-z0-9_]{0,62}$/.test(n))throw new Error('Invalid fixture identifier');return '"'+n+'"';};
export async function fingerprint(client) {
  const tabs=(await client.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname IN ('public',$1,$2) ORDER BY 1,2",[S,A])).rows;
  const rows={};
  for(const t of tabs){
    const q=await client.query("SELECT count(*)::int AS n,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text),''),'UTF8')),'hex') AS digest FROM "+name(t.schemaname)+'.'+name(t.tablename)+' t');
    rows[t.schemaname+'.'+t.tablename]=q.rows[0];
  }
  const roles=(await client.query('SELECT rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls,rolconnlimit FROM pg_roles WHERE rolname=ANY($1) ORDER BY rolname',[runtime])).rows;
  assert.equal(roles.length,runtime.length);
  const defs=(await client.query("SELECT n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) args,pg_get_userbyid(p.proowner) owner,p.prosecdef,p.proconfig,encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') digest FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ($1,$2) AND p.prokind='f' ORDER BY 1,2,3",[S,A])).rows;
  return {rows,roles,defs};
}
async function audit(client) {
  const sql=await fs.readFile(new URL('../../docs/sql/035_ketso_secure_ai_access_review.sql',import.meta.url),'utf8');
  const results=await client.query(sql);assert.ok(results.every(r=>r.rows.length===0));
  const monitor=await client.query(await fs.readFile(new URL('../../docs/sql/032_ketso_monitor_reader_access_review.sql',import.meta.url),'utf8'));assert.deepEqual(monitor.rows,[]);
  for(const role of ['ketso_academy_app','ketso_academy_identity_operator','ketso_monitor_reader']){
    await client.query('SET ROLE '+name(role));
    try{for(const sql of ['SELECT * FROM public.trees1','SELECT * FROM public.academy_students','SELECT * FROM '+S+'.staff_factor','SELECT * FROM '+A+'.asset','SELECT * FROM '+A+'.ai_processing_approval'])await assert.rejects(client.query(sql));}
    finally{await client.query('RESET ROLE');}
  }
}
export async function recoveryRehearsal({bin,source,admin,pg}){
  await verifyMarker(admin,source,'fixture_admin');
  // App is quiesced by caller. Only temporary synthetic PostgreSQL cluster accepted.
  const before=await fingerprint(admin);
  assert.ok(before.rows[S+'.staff_factor'].n>0);
  assert.ok(before.rows[A+'.ai_processing_approval'].n>0);
  assert.ok(before.rows[A+'.self_assessment'].n>0);
  await audit(admin);
  const folder=path.join(source.root,'recovery'), secret=path.join(source.root,'recovery-private');
  await fs.mkdir(folder,{mode:0o700});await fs.mkdir(secret,{mode:0o700});
  const cert=path.join(folder,'recipient.pem'),key=path.join(secret,'private.pem');
  localCommand('openssl',['req','-x509','-newkey','rsa:3072','-nodes','-days','1','-subj','/CN=KETSO synthetic backup test','-keyout',key,'-out',cert]);await fs.chmod(key,0o600);
  const dbDump=path.join(secret,'data.dump'),rolesDump=path.join(secret,'roles.sql');
  source.runPg('pg_dump',['--format=custom','--dbname='+fixtureDb,'--file='+dbDump]);
  source.runPg('pg_dumpall',['--roles-only','--no-role-passwords','--database=postgres','--file='+rolesDump],'postgres');
  const archives=[dbDump,rolesDump],checks={};
  for(const f of archives){
    const cipher=path.join(folder,path.basename(f)+'.cms');
    const beforeHash=sha256(await fs.readFile(f));
    localCommand('openssl',['cms','-encrypt','-binary','-aes-256-gcm','-outform','DER','-in',f,'-out',cipher,'-recip',cert,'-keyopt','rsa_padding_mode:oaep','-keyopt','rsa_oaep_md:sha256']);
    await fs.unlink(f);
    // Decrypt only into private scratch. No plaintext retained in the deliverable.
    localCommand('openssl',['cms','-decrypt','-binary','-inform','DER','-in',cipher,'-recip',cert,'-inkey',key,'-out',f]);
    assert.equal(sha256(await fs.readFile(f)),beforeHash);
    checks[path.basename(f)]={encryptedBytes:(await fs.stat(cipher)).size,cipherSha256:sha256(await fs.readFile(cipher))};
  }
  const bad=path.join(folder,'tampered.cms'),badOut=path.join(secret,'tampered.out');
  const corrupt=Buffer.from(await fs.readFile(path.join(folder,'data.dump.cms')));corrupt[corrupt.length-10]^=255;
  await fs.writeFile(bad,corrupt,{mode:0o600});
  assert.throws(()=>localCommand('openssl',['cms','-decrypt','-binary','-inform','DER','-in',bad,'-recip',cert,'-inkey',key,'-out',badOut]));
  await fs.rm(badOut,{force:true});await fs.rm(bad,{force:true});
  const target=await makeCluster(bin,'restore_admin');let dst;
  try{
    // Roles are cluster-level, so restore to a fresh independent cluster; never
    // restore into source or an existing service. No role passwords in dump.
    target.runPg('psql',['-X','--set=ON_ERROR_STOP=1','--dbname=postgres','--file='+rolesDump],'postgres');
    target.runPg('psql',['-X','--set=ON_ERROR_STOP=1','--dbname=postgres','--command=CREATE DATABASE '+fixtureDb],'postgres');
    target.runPg('pg_restore',['--exit-on-error','--single-transaction','--dbname='+fixtureDb,dbDump]);
    dst=new pg.Client(target.config());await dst.connect();
    assert.equal((await dst.query('SELECT value FROM v257_fixture_marker.identity')).rows[0].value,source.marker);
    assert.deepEqual(await fingerprint(dst),before);
    await audit(dst);
    const passwords=await dst.query('SELECT count(*)::int n FROM pg_authid WHERE rolname=ANY($1) AND rolpassword IS NOT NULL',[runtime]);
    assert.equal(passwords.rows[0].n,0);
    // Recovery safety: only after verifying the untouched restore, quarantine
    // restored sessions/approvals and switches. Test role logins remain unprovisioned.
    await dst.query('BEGIN');
    await dst.query('UPDATE '+S+'.pilot_control SET ai_enabled=false; UPDATE '+S+'.ai_budget_policy SET enabled=false; DELETE FROM '+S+'.staff_session; UPDATE '+A+".ai_processing_approval SET approved=false,approval_ref='restore-quarantine',changed_at=clock_timestamp();");
    await dst.query('UPDATE v257_fixture_marker.identity SET value=$1',[target.marker]);
    await dst.query('COMMIT');
    await verifyMarker(dst,target,'restore_admin');
    assert.equal((await dst.query('SELECT count(*)::int n FROM '+S+'.staff_session')).rows[0].n,0);
    assert.equal((await dst.query('SELECT count(*)::int n FROM '+A+'.ai_processing_approval WHERE approved')).rows[0].n,0);
    assert.equal((await dst.query('SELECT ai_enabled FROM '+S+'.pilot_control')).rows[0].ai_enabled,false);
    assert.equal((await dst.query('SELECT enabled FROM '+S+'.ai_budget_policy')).rows[0].enabled,false);
    assert.deepEqual(await fingerprint(admin),before);
    return {result:'PASS',sourceUnchanged:true,tableCount:Object.keys(before.rows).length,roles:before.roles.length,
      functions:before.defs.length,verifiedRowsAndHashes:true,verifiedEffectiveAcl:true,encryptedArchiveChecks:checks,
      tamperedCipherRefused:true,restoredPasswordsAbsent:true,restoredSessionsRevoked:true,restoredApprovalsQuarantined:true,aiDisabled:true};
  }finally{await dst?.end().catch(()=>{});await target.close();await fs.rm(secret,{recursive:true,force:true});}
}
