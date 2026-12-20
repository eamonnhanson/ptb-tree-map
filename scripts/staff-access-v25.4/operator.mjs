// Operator tool, LOCAL FIXTURE ONLY. No production mode in V25.4.
// Never place codes, passwords, database URL or real personal details in arguments or logs.
import pg from 'pg';
import {randomBytes,createHash} from 'node:crypto';
import {open,stat,unlink} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const S='ketso_academy_security_v25';
const ROLE='ketso_academy_identity_operator';
export function fixtureConfig(url){
  let u;try{u=new URL(url);}catch{throw new Error('Fixture database required');}
  if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||!u.port||u.username!==ROLE||u.search||u.hash||!/^\/ketso_staff_fixture_[a-z0-9_]+$/.test(u.pathname))throw new Error('Only the dedicated loopback staff fixture is accepted');
  return {connectionString:u.toString(),ssl:false,connectionTimeoutMillis:3000,statement_timeout:5000,options:'-c search_path=pg_catalog'};
}
export async function execute(client,command,args){
  // Function names are fixed in the tool; input values are always parameters.
  const call=async(name,params)=>{
    const r=await client.query('SELECT * FROM '+S+'.'+name+'('+params.map((_,i)=>'$'+(i+1)).join(',')+')',params);
    return r.rows;
  };
  if(command==='list'&&args.length===0)return call('list_staff_identities',[]);
  if(command==='approve'&&args.length===4)return call('approve_staff_identity',args);
  if(['disable','revoke'].includes(command)&&args.length===1)return call('revoke_staff_access',[args[0],command==='disable']);
  if(['assign','unassign'].includes(command)&&args.length===2)return call('set_staff_tutor_assignment',[...args,command==='assign']);
  if(['invite','reset'].includes(command)&&args.length===2){
    // POSIX private output exclusively in an existing owner-only directory.
    // Windows ACL/delivery workflow must be separately reviewed before remote provisioning.
    if(process.platform==='win32')throw new Error('Use an approved POSIX private fixture directory');
    const [ref,file]=args;
    if(!path.isAbsolute(file))throw new Error('Absolute private output path required');
    const parent=await stat(path.dirname(file));
    if(!parent.isDirectory()||(parent.mode&0o077)!==0||parent.uid!==process.getuid())throw new Error('Private owner-only directory required');
    const code=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(code).digest('hex');
    // Exclusive create before issuance, so pre-existing files never get overwritten.
    const handle=await open(file,'wx',0o600);let issued=false;
    try{
      const row=(await call('issue_staff_code',[ref,command,hash]))[0];issued=true;
      await handle.writeFile(code+'\n','utf8');await handle.sync();
      return {issued:true,expiresAt:row.issue_staff_code,delivery:'Private code file created. Do not copy into logs or chat.'};
    }catch{
      if(issued)await call('revoke_staff_access',[ref,true]).catch(()=>{});
      await unlink(file).catch(()=>{});
      throw new Error('Code delivery failed. Verify account state before issuing another code.');
    }finally{await handle.close();}
  }
  throw new Error('Invalid command or arguments');
}
async function main(){
  const [command,...args]=process.argv.slice(2);
  const c=new pg.Client(fixtureConfig(process.env.KETSO_STAFF_OPERATOR_DATABASE_URL));
  try{
    await c.connect();
    const {rows}=await c.query('SELECT current_user AS role, current_database() AS database, inet_server_addr()::text AS address');
    if(rows[0]?.role!==ROLE||!/^ketso_staff_fixture_/.test(rows[0].database)||rows[0].address!=='127.0.0.1/32')throw new Error('Unexpected fixture connection');
    const result=await execute(c,command,args);
    // Fixture metadata only. Never log codes, SQL parameters, DB errors or secrets.
    console.log(JSON.stringify(result,null,2));
  }finally{await c.end();}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(()=>{console.error('Staff operator command failed; verify fixture target, arguments and permissions.');process.exitCode=1;});
