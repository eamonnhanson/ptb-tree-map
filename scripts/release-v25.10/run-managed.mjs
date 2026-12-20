import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assertCleanLocalEnvironment,localChildEnv,postgresBinaries} from '../staging-v25.7/policy.mjs';
try{assertCleanLocalEnvironment();const [bin,...rest]=process.argv.slice(2);if(rest.length)throw Error('Only local PostgreSQL 16 binaries accepted');postgresBinaries(bin);
const r=spawnSync(process.execPath,[fileURLToPath(new URL('./managed-rehearsal.mjs',import.meta.url)),bin],{env:localChildEnv(),stdio:'inherit'});if(r.error||r.signal)throw Error('Local rehearsal stopped');process.exitCode=r.status??1;}catch(e){console.error(e.message);process.exitCode=1;}
