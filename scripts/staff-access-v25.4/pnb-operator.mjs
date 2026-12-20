// Review-only secure provisioning tool. No automatic account creation or delivery.
// Run only in a verified operator session after owner approves the exact live target.
import pg from 'pg';
import path from 'node:path';
import {readFile,stat,open,unlink} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {databaseConfig} from '../../api/databaseConfig.js';
import {mfaKey,makeFactor} from '../../api/pilotMfa.js';
import {execute} from './operator.mjs';
const ROLE='ketso_academy_identity_operator', S='ketso_academy_security_v25';
export function operatorConfig(env){
 if(env.KETSO_PNB_PROVISIONING_APPROVED!=='true')throw Error('Explicit approved operator window required');
 const url=new URL(env.KETSO_STAFF_OPERATOR_DATABASE_URL);
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.username!==ROLE||!url.password||url.search||url.hash||!url.port||url.hostname!==env.KETSO_STAFF_TARGET_DB_HOST||url.port!==env.KETSO_STAFF_TARGET_DB_PORT||url.pathname!=='/'+env.KETSO_STAFF_TARGET_DATABASE)throw Error('Target or operator role mismatch');
 return {...databaseConfig(url.toString(),{forceTls:true,schema:'pg_catalog',...(env.DB_CA_CERT_PATH?{caPath:env.DB_CA_CERT_PATH}:{})}),connectionTimeoutMillis:3000,statement_timeout:5000,application_name:'pnb-staff-operator'};
}
export async function assertOperator(client,expected){
 const {rows:[r]}=await client.query(`SELECT current_database() db,current_user::text role,session_user::text session_role,(SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) tls, (SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit) AND rolconnlimit=1 FROM pg_roles WHERE rolname=current_user) AS restricted,NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS no_membership`);
 if(r?.db!==expected||r?.role!==ROLE||r?.session_role!==ROLE||!r.tls||!r.restricted||!r.no_membership)throw Error('Operator identity or privilege verification failed');
 // This tool is PNB only; confirm actual scope constraint rather than relying on local filenames.
 const {rows:[scope]}=await client.query(`SELECT EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=$1 AND t.relname='staff_account' AND c.contype='c' AND c.convalidated AND pg_get_constraintdef(c.oid)=$2) AS ok`,[S,"CHECK ((organisation_key = 'plant_n_boom'::text))"]);
 if(!scope?.ok)throw Error('PNB-only database scope not confirmed');
}
async function privateDir(file){
 if(process.platform==='win32'||!path.isAbsolute(file))throw Error('Use an approved POSIX private directory');
 const d=await stat(path.dirname(file));if(!d.isDirectory()||d.uid!==process.getuid()||(d.mode&0o077)!==0)throw Error('Private directory required');
}
export async function enrol(client,ref,file,env){
 await privateDir(file);
 const id=(await client.query('SELECT '+S+'.factor_target($1) AS id',[ref])).rows[0].id;if(!id)throw Error('Approved identity required');
 const key=mfaKey(env);let factor;try{factor=makeFactor(key,id);}finally{key.fill(0);}
 const handle=await open(file,'wx',0o600);let enrolled=false;
 try{enrolled=(await client.query('SELECT '+S+'.enrol_staff_factor($1,$2,$3) AS ok',[id,factor.factorId,factor.ciphertext])).rows[0].ok;
 if(!enrolled)throw Error('Factor rejected');await handle.writeFile('Plant N Boom authenticator setup\nTime-based, SHA1, six digits, 30 seconds\nSecret: '+factor.setupSecret+'\n','utf8');await handle.sync();}
 catch(e){if(enrolled)await client.query('SELECT '+S+'.revoke_staff_access($1,true)',[ref]).catch(()=>{});await unlink(file).catch(()=>{});throw Error('MFA delivery failed; verify account state');}finally{await handle.close();}
}
async function main(){
 // Request is private JSON, not personal data or secrets in command-line arguments.
 const [file]=process.argv.slice(2);if(!file||process.argv.length!==3)throw Error('Supply private request file');await privateDir(file);
 const st=await stat(file);if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size>4096)throw Error('Private request file required');
 const {command,args}=JSON.parse(await readFile(file,'utf8'));if(typeof command!=='string'||!Array.isArray(args)||args.some(a=>typeof a!=='string'))throw Error('Invalid request');
 if(command==='list')throw Error('List identities only in an approved secure registry session');
 if(command==='approve'&&(!args[0]?.startsWith('pnb:')||args.length!==4))throw Error('Verified PNB registry reference required');
 const c=new pg.Client(operatorConfig(process.env));try{await c.connect();await assertOperator(c,process.env.KETSO_STAFF_TARGET_DATABASE);if(command==='enrol'&&args.length===2)await enrol(c,...args,process.env);else await execute(c,command,args);console.log('Operation completed. Verify the account state and deliver private credentials securely.');}finally{await c.end();}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(()=>{console.error('Operator action refused or failed. Check the approval, verified target, private file and account state. No credentials printed.');process.exitCode=1;});
