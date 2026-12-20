// V25.7 preparation only. These controls belong to an isolated local exercise,
// never to the existing shared backend. No remote target or credentials accepted.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const SECRET_OR_HOSTED = /^(DATABASE_URL|DIRECT_URL|PG_URL|POSTGRES(?:_.*)?|PG(?:HOST|HOSTADDR|PORT|DATABASE|USER|PASSWORD|PASSFILE|SERVICE|SERVICEFILE|OPTIONS|SSLMODE|SSLROOTCERT|SSLCERT|SSLKEY)|DB_CA_CERT_PATH|KETSO_ACADEMY_.*|KETSO_STAFF_.*|KETSO_WORKER_.*|OPENAI_API_KEY|RENDER(?:_.*)?|NETLIFY(?:_.*)?|ZAPIER_.*|SHOPIFY_.*|CHARGEBEE_.*|ZOHO_.*)$/i;
export const RELEASE_FLAGS = Object.freeze({
  KETSO_STAFF_PILOT_ENABLED:'false',KETSO_STAFF_PILOT_READY:'false',
  KETSO_STAFF_MFA_REQUIRED:'false',KETSO_STAFF_ASSESSMENT_ENABLED:'false',
  KETSO_STAFF_AI_ENABLED:'false',KETSO_STAFF_EXTERNAL_AI_APPROVED:'false',
  KETSO_STAFF_ISOLATED_EXTRACTION_APPROVED:'false',KETSO_WORKER_APPROVED:'false'
});
export function assertCleanLocalEnvironment(env=process.env) {
  if (env.NODE_ENV==='production' || env.NODE_TLS_REJECT_UNAUTHORIZED==='0' ||
      Object.entries(env).some(([k,v])=>v!==undefined&&v!==''&&SECRET_OR_HOSTED.test(k)))
    throw new Error('LOCAL_ONLY: production/hosted credentials or switches are present; use a clean local shell.');
  return true;
}
export function localChildEnv(env=process.env) {
  // No PG*, API, proxy, Node preload, cloud or custom credentials are inherited.
  return Object.fromEntries(Object.entries(env).filter(([k])=>/^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|LANG|LC_ALL)$/i.test(k)));
}
export function postgresBinaries(bin) {
  if(typeof bin!=='string'||!path.isAbsolute(bin))throw new Error('LOCAL_POSTGRES_BIN_REQUIRED');
  const root=realpathSync(bin), out={};
  for (const n of ['initdb','pg_ctl','psql','pg_dump','pg_dumpall','pg_restore']) {
    const f=path.join(root,n+(process.platform==='win32'?'.exe':''));
    if(!statSync(f).isFile())throw new Error('LOCAL_POSTGRES_BINARY_MISSING');
    out[n]=f;
  }
  return out;
}
export const fixtureDb = 'ketso_assessment_fixture_v257';
export function assertFixtureTarget(config) {
  const keys=['host','port','database','user','password','ssl','statement_timeout','connectionTimeoutMillis','application_name'];
  if(!config||Object.keys(config).some(k=>!keys.includes(k))||config.host!=='127.0.0.1'||
      !Number.isInteger(config.port)||config.port<1024||config.port>65535||
      ![fixtureDb,'postgres'].includes(config.database)||
      !['fixture_admin','restore_admin','ketso_academy_app','ketso_academy_identity_operator'].includes(config.user)||
      typeof config.password!=='string'||!/^[a-f0-9]{64}$/.test(config.password)||
      !config.ssl||config.ssl.rejectUnauthorized!==true||typeof config.ssl.ca!=='string'||!config.ssl.ca.includes('-----BEGIN CERTIFICATE-----')||
      Object.keys(config.ssl).some(k=>!['ca','rejectUnauthorized'].includes(k)))
    throw new Error('LOCAL_ONLY: invalid fixture target.');
  return true;
}
export function assertDbIdentity(row,{database,user,marker}) {
  if(!row||row.db!==database||row.role!==user||row.tls!==true||row.marker!==marker)
    throw new Error('LOCAL_ONLY: database identity/TLS/marker mismatch.');
  return true;
}
export function sha256(data){return createHash('sha256').update(data).digest('hex');}
export function verifyManifest(root,manifest) {
  const base=realpathSync(root);
  for (const [file,expected] of Object.entries(manifest)) {
    if(!/^[a-zA-Z0-9_.\-/]+$/.test(file)||file.split('/').includes('..')||
      path.isAbsolute(file)||!/^[a-f0-9]{64}$/.test(expected))throw new Error('INVALID_RELEASE_MANIFEST');
    const actual=realpathSync(path.join(base,file));
    if(!actual.startsWith(base+path.sep)||sha256(readFileSync(actual))!==expected)throw new Error('RELEASE_HASH_MISMATCH');
  }
  return true;
}
