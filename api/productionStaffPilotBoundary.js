// V25.11 controlled learning-only candidate. Mount before legacy parsers and CORS. Default: closed.
// Production activation requires a later independently approved deployment and
// configuration; no hosted startup or environment mutation is part of V25.10.
import express from 'express';
import {createStaffPilotRouter} from './staffPilot.js';
import {verifiedTarget,createVerifiedLearningPool} from './verifiedLearningPool.js';
import {mfaKey} from './pilotMfa.js';
export const STAFF_PILOT_PREFIX='/api/academy-staff-pilot';
const REQUIRED=['KETSO_STAFF_PILOT_RELEASE_APPROVED','KETSO_STAFF_PILOT_ENABLED','KETSO_STAFF_PILOT_READY','KETSO_STAFF_MFA_REQUIRED','KETSO_STAFF_ASSESSMENT_ENABLED'];
const FORBIDDEN=['KETSO_STAFF_AI_ENABLED','KETSO_STAFF_EXTERNAL_AI_APPROVED','KETSO_STAFF_ISOLATED_EXTRACTION_APPROVED','KETSO_WORKER_APPROVED'];
const get=new Set(['/workspace','/workspace.js','/workspace.css','/ketso-logo.webp','/assessment.js','/proposal-draft','/auth-config','/scope','/me','/accounts']);
const post=new Set(['/login','/claim','/logout','/assessment/rpc','/reset','/code-info','/setup-factor','/invite','/assign','/disable']);
const learning=new Set(['list','version_detail','detail','quiz_submit','quiz_review','create_checklist','new_version','save_draft','publish','create_assignment']);
const error=(res,status,msg)=>res.status(status).json({ok:false,error:msg});
function configuration(env){
 if(REQUIRED.some(k=>env[k]!=='true')||FORBIDDEN.some(k=>env[k]!==undefined&&env[k]!=='false'))return null;
 try{
  const url=new URL(env.KETSO_STAFF_PUBLIC_ORIGIN);
  if(url.protocol!=='https:'||url.origin!==env.KETSO_STAFF_PUBLIC_ORIGIN||url.username||url.password||url.port||!url.hostname.includes('.')||url.hostname==='127.0.0.1')return null;
  if(!env.KETSO_ACADEMY_DATABASE_URL||env.KETSO_ACADEMY_DATABASE_URL===env.DATABASE_URL||env.KETSO_ACADEMY_DATABASE_URL===env.PG_URL)return null;
  verifiedTarget(env);
  mfaKey(env).fill(0);
  // Only these settings are passed down; no provider credentials or worker URLs.
  const safe=Object.freeze({...Object.fromEntries(REQUIRED.map(k=>[k,'true'])),...Object.fromEntries(FORBIDDEN.map(k=>[k,'false'])),
   KETSO_ACADEMY_DATABASE_URL:env.KETSO_ACADEMY_DATABASE_URL,KETSO_STAFF_MFA_KEY:env.KETSO_STAFF_MFA_KEY,
   KETSO_STAFF_TARGET_DATABASE:env.KETSO_STAFF_TARGET_DATABASE,KETSO_STAFF_TARGET_DB_HOST:env.KETSO_STAFF_TARGET_DB_HOST,KETSO_STAFF_TARGET_DB_PORT:env.KETSO_STAFF_TARGET_DB_PORT,KETSO_STAFF_LEARNING_ONLY:'true',KETSO_STAFF_PUBLIC_ORIGIN:url.origin,
   ...Object.fromEntries(['KETSO_ACADEMY_MAIL_APPROVED',...['CLIENT_ID','CLIENT_SECRET','REFRESH_TOKEN','ACCOUNT_ID','FROM'].map(k=>'KETSO_ACADEMY_ZOHO_'+k)].filter(k=>env[k]!==undefined).map(k=>[k,env[k]])),
   ...(env.DB_CA_CERT_PATH?{DB_CA_CERT_PATH:env.DB_CA_CERT_PATH}:{})});
  return {host:url.host,origin:url.origin,env:safe};
 }catch{return null;}
}
export function createProductionStaffPilotBoundary({env=process.env,mailSender}={}){
 const r=express.Router();let staff,conf;
 // Snapshot configuration at construction: switching flags requires an approved
 // service restart/deploy, not an ordinary request or in-process mutation.
 conf=configuration(env);
 r.use((req,res,next)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
  if(!conf)return error(res,404,'Not available');
  // Origin protects browser actions; individual bearer auth/MFA remains mandatory.
  // Never rely on attacker-supplied X-Forwarded-Host/Proto. Public TLS termination
  // and canonical Host preservation must be verified separately on Render.
  const read=req.method==='GET'||req.method==='HEAD';
  // Only top-level GET navigation to the public HTML may originate in mail or
  // another site. No API, asset, iframe, or state-changing request is exempt.
  const publicNavigation=req.method==='GET'&&req.path==='/workspace'&&
   req.get('Sec-Fetch-Mode')==='navigate'&&req.get('Sec-Fetch-Dest')==='document';
  if(req.get('Host')!==conf.host||(req.get('Origin')&&req.get('Origin')!==conf.origin)||(!read&&req.get('Origin')!==conf.origin)||(req.get('Sec-Fetch-Site')==='cross-site'&&!publicNavigation))return error(res,403,'Same-origin request required');
  if(!read&&req.method!=='POST')return error(res,405,'Method not allowed');
  if(!(read?get:post).has(req.path))return error(res,404,'Not available');
  if(!read&&!req.is('application/json'))return error(res,415,'JSON required');
  if(req.originalUrl.includes('?'))return error(res,400,'Query parameters not accepted');
  next();
 });
 r.use(express.json({limit:'100kb',inflate:false,strict:true}));
 r.use((req,res,next)=>{
  if(req.method==='POST'&&req.path==='/assessment/rpc'&&!learning.has(req.body?.action))return error(res,403,'Only approved learning actions are available');
  try{staff||=createStaffPilotRouter({env:conf.env,pool:createVerifiedLearningPool(conf.env),mailSender});return staff(req,res,next);}
  catch{return error(res,503,'Staff pilot unavailable');}
 });
 r.use((_req,res)=>error(res,404,'Not available'));
 r.use((err,_req,res,_next)=>error(res,err?.type==='entity.too.large'?413:400,'Invalid request'));
 return r;
}

// The Academy hostname exposes only the narrow Academy boundary, never legacy routes.
export function createAcademyHostBoundary({env=process.env,host='academy.ketso.nl',mailSender}={}){
 const boundary=createProductionStaffPilotBoundary({env,mailSender});
 return (req,res,next)=>{
  const actual=req.get('Host')||'';
  const normalized=actual.toLowerCase().replace(/:[0-9]+$/,'').replace(/\.$/,'');
  if(normalized!==host)return next();
  if(actual!==host)return error(res,403,'Canonical Academy host required');
  if(env.KETSO_STAFF_PUBLIC_ORIGIN!=='https://'+host)return error(res,404,'Not available');
  const pathname=req.path;
  if(pathname==='/'||pathname===STAFF_PILOT_PREFIX+'/workspace'){
   req.url='/workspace'+(req.url.includes('?')?'?'+req.url.split('?').slice(1).join('?'):'');return boundary(req,res,next);
  }
  if(pathname.startsWith(STAFF_PILOT_PREFIX+'/')){req.url=req.url.slice(STAFF_PILOT_PREFIX.length);return boundary(req,res,next);}
  return error(res,404,'Not available');
 };
}
