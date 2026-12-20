import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { assertCleanLocalEnvironment, localChildEnv, postgresBinaries, assertFixtureTarget, assertDbIdentity, fixtureDb } from './policy.mjs';
export const randomPassword=()=>randomBytes(32).toString('hex');
const env=localChildEnv();
const freePort=()=>new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{let p=s.address().port;s.close(()=>resolve(p));});});
export function localCommand(file,args,options={}) {
  // Do not surface stderr or arguments containing temporary secrets.
  try{return execFileSync(file,args,{env,timeout:90000,stdio:['ignore','pipe','pipe'],encoding:'utf8',...options});}
  catch{throw new Error('LOCAL_TOOL_FAILED: '+path.basename(file));}
}
const configText=(port)=>[
 "listen_addresses = '127.0.0.1'",'port = '+port,"unix_socket_directories = ''","ssl = on",
 "ssl_cert_file = 'server.crt'","ssl_key_file = 'server.key'","password_encryption = 'scram-sha-256'",
 'max_connections = 16','shared_buffers = 32MB','log_connections = off','log_disconnections = off'
].join('\n')+'\n';
export async function makeCluster(bin,adminUser='fixture_admin'){
  assertCleanLocalEnvironment();
  if(!['fixture_admin','restore_admin'].includes(adminUser))throw new Error('INVALID_LOCAL_ADMIN');
  const tools=postgresBinaries(bin);
  for(const name of Object.keys(tools)){
    if(!/\b16\.\d+\b/.test(localCommand(tools[name],['--version'])))throw new Error('PostgreSQL 16 binaries required');
  }
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ketso-v257-')), data=path.join(root,'pg'), port=await freePort();
  await fs.chmod(root,0o700);
  let started=false;const adminPassword=randomPassword(),marker=randomPassword();
  const pw=path.join(root,'init-password');
  try{
    await fs.writeFile(pw,adminPassword+'\n',{mode:0o600,flag:'wx'});
    localCommand(tools.initdb,['-D',data,'-U',adminUser,'--auth-host=scram-sha-256','--auth-local=reject','--pwfile='+pw,'--no-locale','--encoding=UTF8']);
    await fs.unlink(pw);
    const cert=path.join(data,'server.crt'),key=path.join(data,'server.key');
    localCommand('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost','-out',cert,'-keyout',key]);
    await fs.chmod(key,0o600);
    await fs.appendFile(path.join(data,'postgresql.conf'),'\n'+configText(port));
    await fs.writeFile(path.join(data,'pg_hba.conf'),'# V25.7 disposable cluster: no plaintext or remote authentication\nhostssl all all 127.0.0.1/32 scram-sha-256\nhostnossl all all 127.0.0.1/32 reject\n',{mode:0o600});
    localCommand(tools.pg_ctl,['-D',data,'-l',path.join(root,'server.log'),'-w','start']);started=true;
    const ca=await fs.readFile(cert,'utf8');
    const config=(user=adminUser,database=fixtureDb,password=adminPassword)=>{
      const c={host:'127.0.0.1',port,database,user,password,ssl:{ca,rejectUnauthorized:true},
        statement_timeout:5000,connectionTimeoutMillis:3000,application_name:'ketso-v257-fixture'};assertFixtureTarget(c);return c;};
    const runPg=(name,args,database=fixtureDb)=>{
      const c=config(adminUser,database);
      // Explicit local flags + verified certificate, no ambient libpq config, no credentials in argv.
      return localCommand(tools[name],['--host',c.host,'--port',String(c.port),'--username',c.user,'--no-password',...args],{env:{...env,PGPASSWORD:c.password,PGSSLMODE:'verify-full',PGSSLROOTCERT:cert}});
    };
    return {root,tools,port,marker,config,runPg,close:async()=>{if(started){localCommand(tools.pg_ctl,['-D',data,'-m','fast','-w','stop']);started=false;}await fs.rm(root,{recursive:true,force:true});}};
  }catch(e){if(started)try{localCommand(tools.pg_ctl,['-D',data,'-m','fast','-w','stop']);}catch{throw new Error('LOCAL_CLUSTER_CLEANUP_REQUIRED');}await fs.rm(root,{recursive:true,force:true});throw e;}
}
export async function installMarker(client,cluster){
  // Synthetic only: this marker is not a production migration.
  await client.query('CREATE SCHEMA v257_fixture_marker; CREATE TABLE v257_fixture_marker.identity(value text NOT NULL); REVOKE ALL ON SCHEMA v257_fixture_marker FROM PUBLIC;');
  await client.query('INSERT INTO v257_fixture_marker.identity VALUES ($1)',[cluster.marker]);
}
export async function verifyMarker(client,cluster,user,database=fixtureDb){
  const q=await client.query("SELECT current_database() db,current_user::text role,(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) tls,(SELECT value FROM v257_fixture_marker.identity) marker");
  assertDbIdentity(q.rows[0],{database,user,marker:cluster.marker});
}
