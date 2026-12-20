import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import pg from 'pg';
import {makeCluster,localCommand,verifyMarker} from '../staging-v25.7/native-cluster.mjs';
import {fixtureDb,sha256} from '../staging-v25.7/policy.mjs';
import {fingerprint} from '../staging-v25.7/recovery.mjs';
const roleList=['ketso_academy_app','ketso_academy_identity_owner','ketso_academy_identity_operator','ketso_academy_assessment_owner','ketso_monitor_reader'];
const memberships=async db=>(await db.query("SELECT pg_get_userbyid(roleid) AS role,pg_get_userbyid(member) member,pg_get_userbyid(grantor) grantor,admin_option,inherit_option,set_option FROM pg_auth_members WHERE pg_get_userbyid(roleid)=ANY($1) ORDER BY 1,2,3",[roleList])).rows;
export async function recoverCandidate({bin,source,admin,postSql}){
 await verifyMarker(admin,source,'fixture_admin');
 const before=await fingerprint(admin),memberBefore=await memberships(admin);
 const dir=path.join(source.root,'release-candidate-backup'),priv=path.join(dir,'private'),copies=path.join(dir,'independent-fixture-copy');
 await fs.mkdir(dir,{mode:0o700});await fs.mkdir(priv,{mode:0o700});await fs.mkdir(copies,{mode:0o700});
 const cert=path.join(dir,'recipient.pem'),key=path.join(priv,'private.pem');
 localCommand('openssl',['req','-x509','-newkey','rsa:3072','-nodes','-days','1','-subj','/CN=KETSO V25.10 synthetic only','-keyout',key,'-out',cert]);await fs.chmod(key,0o600);
 const dbDump=path.join(priv,'data.dump'),rolesDump=path.join(priv,'roles.sql');
 source.runPg('pg_dump',['--format=custom','--dbname='+fixtureDb,'--file='+dbDump]);
 source.runPg('pg_dumpall',['--roles-only','--no-role-passwords','--database=postgres','--file='+rolesDump],'postgres');
 for(const f of [dbDump,rolesDump]){
  const cipher=path.join(dir,path.basename(f)+'.cms'),copy=path.join(copies,path.basename(cipher));
  const digest=sha256(await fs.readFile(f));
  localCommand('openssl',['cms','-encrypt','-binary','-aes-256-gcm','-outform','DER','-in',f,'-out',cipher,'-recip',cert,'-keyopt','rsa_padding_mode:oaep','-keyopt','rsa_oaep_md:sha256']);
  await fs.unlink(f);await fs.copyFile(cipher,copy,1);assert.equal(sha256(await fs.readFile(copy)),sha256(await fs.readFile(cipher)));
  await fs.unlink(cipher);localCommand('openssl',['cms','-decrypt','-binary','-inform','DER','-in',copy,'-recip',cert,'-inkey',key,'-out',f]);assert.equal(sha256(await fs.readFile(f)),digest);
 }
 const bad=path.join(priv,'tampered.cms'),b=Buffer.from(await fs.readFile(path.join(copies,'data.dump.cms')));b[b.length-10]^=255;await fs.writeFile(bad,b,{mode:0o600});
 assert.throws(()=>localCommand('openssl',['cms','-decrypt','-binary','-inform','DER','-in',bad,'-recip',cert,'-inkey',key,'-out',path.join(priv,'bad.out')]));
 let target,db;
 try{
  // PostgreSQL 16 role-creator memberships record the source bootstrap
  // administrator as grantor. Use the same synthetic bootstrap name in a
  // genuinely independent cluster. Never replay a bootstrap CREATE ROLE
  // against an existing server, and never adapt real Aiven roles automatically.
  target=await makeCluster(bin,'fixture_admin');
  assert.notEqual(target.root,source.root);assert.notEqual(target.port,source.port);
  const empty=new pg.Client(target.config('fixture_admin','postgres'));await empty.connect();
  try{assert.equal((await empty.query('SELECT count(*)::int n FROM pg_roles WHERE rolname=ANY($1)',[roleList])).rows[0].n,0);
  assert.equal((await empty.query('SELECT count(*)::int n FROM pg_database WHERE datname=$1',[fixtureDb])).rows[0].n,0);}finally{await empty.end();}
  const raw=await fs.readFile(rolesDump,'utf8');
  assert.equal((raw.match(/^CREATE ROLE fixture_admin;$/gm)||[]).length,1);
  const derived=path.join(priv,'roles.restore.synthetic.sql');
  await fs.writeFile(derived,raw.replace(/^CREATE ROLE fixture_admin;$/m,'-- Existing bootstrap role of this newly created synthetic target.'),{mode:0o600});
  target.runPg('psql',['-X','--set=ON_ERROR_STOP=1','--dbname=postgres','--file='+derived],'postgres');
  target.runPg('psql',['-X','--set=ON_ERROR_STOP=1','--dbname=postgres','--command=CREATE DATABASE '+fixtureDb],'postgres');
  target.runPg('pg_restore',['--exit-on-error','--single-transaction','--dbname='+fixtureDb,dbDump]);
  db=new pg.Client(target.config());await db.connect();
  assert.equal((await db.query('SELECT value FROM v257_fixture_marker.identity')).rows[0].value,source.marker);
  assert.deepEqual(await fingerprint(db),before);assert.deepEqual(await memberships(db),memberBefore);
  assert.deepEqual((await db.query(postSql)).rows,[]);
  assert.equal((await db.query('SELECT count(*)::int n FROM pg_authid WHERE rolname=ANY($1) AND (rolpassword IS NOT NULL OR rolcanlogin)',[roleList])).rows[0].n,0);
  assert.equal((await db.query('SELECT ai_enabled FROM ketso_academy_security_v25.pilot_control')).rows[0].ai_enabled,false);
  await db.query('BEGIN; UPDATE ketso_academy_security_v25.staff_account SET enabled=false; DELETE FROM ketso_academy_security_v25.staff_session; UPDATE ketso_academy_security_v25.pilot_control SET ai_enabled=false; UPDATE ketso_academy_security_v25.ai_budget_policy SET enabled=false; COMMIT;');
  assert.equal((await db.query('SELECT count(*)::int n FROM ketso_academy_security_v25.staff_account WHERE enabled')).rows[0].n,0);
  assert.deepEqual(await fingerprint(admin),before);
  console.log('Candidate restored: '+Object.keys(before.rows).length+' table fingerprints, '+before.defs.length+' function definitions, '+before.roles.length+' roles and '+memberBefore.length+' role-membership entries; encrypted copy integrity and tamper rejection checked.');
 }finally{await db?.end().catch(()=>{});await target?.close();await fs.rm(dir,{recursive:true,force:true});}
}
