import { Router } from 'express';
import pg from 'pg';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { databaseConfig, databaseErrorCode } from './databaseConfig.js';
import { reserveAiBudget, budgetTerms } from './pilotAiBudget.js';
import { createPilotSecuritySignals } from './pilotSecuritySignals.js';
import { createAssessmentRouter } from './pilotAssessment.js';
import { openMfaSession,mfaKey,makeFactor,decryptFactor,matchTotp } from './pilotMfa.js';
import { createOpenAiAdapter } from './pilotOpenAi.js';
import { createAcademyMail } from './academyMail.js';
import { createIsolatedExtractor } from './pilotExtractor.js';

const scryptAsync = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const SCHEMA = 'ketso_academy_security_v25';
const ROLE = new Set(['learner', 'tutor', 'admin']);
const HASH_FORMAT = /^scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
const DUMMY_HASH = 'scrypt-v1$' + '0'.repeat(32) + '$' + '0'.repeat(64);
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const validPassword = p => typeof p === 'string' && Buffer.byteLength(p, 'utf8') <= 256 && [...p].length >= 15;
const validLogin = name => typeof name === 'string' && name.trim().length <= 254 && /^(?:[a-z0-9][a-z0-9._-]{2,63}|[a-z0-9][a-z0-9._+%-]{0,63}@[a-z0-9][a-z0-9.-]{0,184}\.[a-z]{2,63})$/.test(name.trim().toLowerCase());
const validCode = code => typeof code === 'string' && /^[A-Za-z0-9_-]{43}$/.test(code);
const weakPassword = p => /^(.)\1{14,}$/u.test(p) || /^(password|qwerty|1234567890|ketsoacademy|letmein)[0-9!@#$]*$/i.test(p);
const approvedJoin = ' JOIN '+SCHEMA+'.staff_identity_approval i ON i.account_id=a.id AND i.approved AND i.approved_role=a.role ';
const available = env => env.KETSO_STAFF_PILOT_ENABLED === 'true';
const eligible = a => a?.enabled === true && a.organisation_key === 'plant_n_boom' && ROLE.has(a.role);
const publicIdentity = a => ({ account_id: a.id, staff_registry_ref: a.staff_registry_ref, organisation_key: a.organisation_key, role: a.role });

export async function hashPilotPassword(password) {
  if (!validPassword(password)) throw new Error('Password must contain 15 or more characters (maximum 256 bytes)');
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32, scryptOptions);
  return 'scrypt-v1$' + salt.toString('hex') + '$' + hash.toString('hex');
}
async function verifyPassword(password, hash) {
  const match = HASH_FORMAT.exec(hash || '') || HASH_FORMAT.exec(DUMMY_HASH);
  const calculated = await scryptAsync(password, Buffer.from(match[1], 'hex'), 32, scryptOptions);
  return hash !== DUMMY_HASH && HASH_FORMAT.test(hash || '') && timingSafeEqual(calculated, Buffer.from(match[2], 'hex'));
}

// Bounded, process-local login throttling. No trust in user-controlled forwarded
// IP addresses. With a one-instance pilot, global caps protect memory/CPU.
export function createLoginLimiter(clock = Date.now) {
  const accounts = new Map();
  let global = { since: null, count: 0 };
  let busy = false;
  return login => {
    const now = clock();
    if (busy) return null;
    if (global.since === null || now - global.since >= 60_000) global = { since: now, count: 0 };
    for (const [k,v] of accounts) if (now - v.since >= 900_000) accounts.delete(k);
    const key = tokenHash(login);
    const a = accounts.get(key) || { since: now, count: 0 };
    if (global.count >= 30 || a.count >= 5 || (!accounts.has(key) && accounts.size >= 500)) return null;
    global.count++;
    a.count++;
    accounts.set(key, a);
    busy = true;
    return () => { busy = false; };
  };
}

function bearer(req) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') || '');
  return match?.[1] || null;
}

async function audit(client, id, type) {
  await client.query('INSERT INTO ' + SCHEMA + '.audit_event (account_id,event_type) VALUES ($1,$2)', [id, type]);
}

async function transact(pool, operation) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

function createPilotPool(env) {
  if (!env.KETSO_ACADEMY_DATABASE_URL) throw new Error('Pilot database is not configured');
  // Never reuse the existing application pool or privileged URL.
  const config = databaseConfig(env.KETSO_ACADEMY_DATABASE_URL, {
    forceTls: true, pilot: true, schema: 'pg_catalog',
    ...(env.DB_CA_CERT_PATH ? { caPath: env.DB_CA_CERT_PATH } : {})
  });
  const pool = new pg.Pool({ ...config, max: 2, connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000, statement_timeout: 5000, idle_in_transaction_session_timeout: 5000 });
  pool.on('error', error => console.error('Staff pilot pool error', { code: databaseErrorCode(error) }));
  return pool;
}

export function createStaffPilotRouter({ env = process.env, pool: injectedPool, limiter = createLoginLimiter(), securitySignal = createPilotSecuritySignals(), assessmentExtractor, assessmentProvider, mailSender } = {}) {
  const router = Router();
  // Real connections require deliberate, independent switches. The injected
  // dependencies remain available only to explicitly constructed test fixtures.
  const realReady=env.KETSO_STAFF_PILOT_READY==='true'&&env.KETSO_STAFF_MFA_REQUIRED==='true';
  const portal=env.KETSO_STAFF_LEARNING_ONLY==='true';
  const mail=mailSender||createAcademyMail(env);
  const provider=assessmentProvider||createOpenAiAdapter({env,onUsage:event=>console.info('Staff AI usage',event)});
  const extractor=assessmentExtractor||createIsolatedExtractor({env});
  let pool = injectedPool;
  const getPool = () => (pool ||= createPilotPool(env));
  router.use((req, res, next) => {
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
    if (!available(env)) return res.status(404).json({ ok: false, error: 'Not available' });
    // The historical pilot is fixture-only. A real deployment must use the MFA
    // migration, the approved readiness gate and a valid factor-encryption key.
    if (!injectedPool && !realReady) return res.status(404).json({ok:false,error:'Pilot not approved'});
    if (realReady) {try{mfaKey(env).fill(0);}catch{return res.status(503).json({ok:false,error:'Pilot unavailable'});}}

    next();
  });
  const guarded = fn => async (req, res) => {
    try { await fn(req, res); }
    catch (error) {
      console.error('Staff pilot request failed', { code: databaseErrorCode(error) });
      res.status(503).json({ ok: false, error: 'Staff pilot unavailable' });
    }
  };
  router.post('/login', guarded(async (req, res) => {
    if (!validLogin(req.body?.login) || !validPassword(req.body?.password)) {
      securitySignal('login_rejected');
      return res.status(401).json({ ok: false, error: 'Invalid credentials' });
    }
    const login = req.body.login.trim().toLowerCase();
    const release = limiter(login);
    if (!release) {
      securitySignal('login_throttled');
      res.set('Retry-After', '60');
      return res.status(429).json({ ok: false, error: 'Try again later' });
    }
    try {
      const result = await getPool().query('SELECT a.* FROM ' + SCHEMA + '.staff_account a'+approvedJoin+'WHERE a.login_name=$1', [login]);
      const account = result.rows[0];
      const verified = await verifyPassword(req.body.password, account?.password_hash || DUMMY_HASH);
      if (!verified || !eligible(account)) {securitySignal('login_rejected');return res.status(401).json({ ok: false, error: 'Invalid credentials' });}
      if(portal&&(account.role!=='learner'||account.force_mfa)&&!req.body?.otp)return res.status(200).json({ok:true,mfa_required:true});
      const token = randomBytes(32).toString('base64url');
      const opened=realReady
        ? (portal&&account.role==='learner'&&!account.force_mfa ? (await getPool().query('SELECT '+SCHEMA+'.open_staff_learner_session($1,$2,$3) AS ok',[account.id,account.password_hash,tokenHash(token)])).rows[0]?.ok===true : await openMfaSession(getPool(),env,account,req.body?.otp,tokenHash(token)))
        : (await getPool().query('SELECT '+SCHEMA+'.open_staff_session($1,$2,$3) AS ok',[account.id,account.password_hash,tokenHash(token)])).rows[0]?.ok===true;
      if(!opened){securitySignal('login_rejected');return res.status(401).json({ok:false,error:'Invalid credentials'});}
      return res.json({ ok: true, token, identity: publicIdentity(account) });
    } finally { release(); }
  }));
  async function session(req) {
    const token = bearer(req);
    if (!token) return null;
    const result=await getPool().query('SELECT * FROM '+SCHEMA+'.read_staff_session($1)',[tokenHash(token)]);
    return eligible(result.rows[0]) ? { account: result.rows[0], hash: tokenHash(token) } : null;
  }
  router.post('/claim', guarded(async(req,res)=>{
    const {code,password}=req.body||{};
    if(!validCode(code)||!validPassword(password)||weakPassword(password)){
      return res.status(400).json({ok:false,error:'Use a valid code and a strong password of at least 15 characters'});
    }
    // Same bounded hash work as login. No account lookup or public reset initiation.
    const release=limiter('claim:'+code);
    if(!release){securitySignal('login_throttled');res.set('Retry-After','60');return res.status(429).json({ok:false,error:'Try again later'});}
    try{
      const hash=await hashPilotPassword(password);
      let factorId=null,step=null;
      if(portal){
        const f=(await getPool().query('SELECT * FROM '+SCHEMA+'.portal_pending_factor($1)',[tokenHash(code)])).rows[0];
        if(f){const key=mfaKey(env),seed=decryptFactor(key,f.account_id,f.factor_id,f.ciphertext);try{step=matchTotp(seed,req.body?.otp);factorId=f.factor_id;}finally{key.fill(0);seed.fill(0);}if(step===null)return res.status(400).json({ok:false,error:'Invalid authenticator code'});}
      }
      const result=portal?await getPool().query('SELECT '+SCHEMA+'.portal_claim($1,$2,$3,$4) AS ok',[tokenHash(code),hash,factorId,step]):await getPool().query('SELECT '+SCHEMA+'.claim_staff_code($1,$2) AS ok',[tokenHash(code),hash]);
      if(result.rows[0]?.ok!==true){securitySignal('login_rejected');return res.status(400).json({ok:false,error:'Code invalid or expired. Contact your tutor.'});}
      return res.json({ok:true,message:'Password set. Sign in with your assigned username.'});
    }finally{release();}
  }));
  // Role-scoped account and email workflows. Every privileged write checks the session in SQL.
  if(portal){
    const rpc=async(name,args)=> (await getPool().query('SELECT '+SCHEMA+'.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') AS ok',args)).rows[0]?.ok===true;
    const validEmail=e=>validLogin(e)&&e.includes('@');
    let resetPending=0;
    router.post('/reset',guarded(async(req,res)=>{
      if(!mail)return res.status(503).json({ok:false,error:'Email recovery unavailable'});
      const email=typeof req.body?.email==='string'?req.body.email.trim().toLowerCase():'';
      if(resetPending>=3)return res.status(429).json({ok:false,error:'Try again later'});
      resetPending++;const start=Date.now();
      try{
        const code=randomBytes(32).toString('base64url');
        if(validEmail(email)&&await rpc('portal_reset',[email,tokenHash(code)])){
          try{await mail({email,code,kind:'reset'});}catch{console.error('Academy reset mail delivery failed');}
        }
        // Uniform minimum response window, no disclosure of account or delivery status.
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,6000-(Date.now()-start))));
        return res.status(202).json({ok:true});
      }finally{resetPending--;}
    }));
    router.post('/code-info',guarded(async(req,res)=>{
      const code=req.body?.code;if(!validCode(code))return res.status(400).json({ok:false});
      const c=(await getPool().query('SELECT * FROM '+SCHEMA+'.portal_code_info($1)',[tokenHash(code)])).rows[0];
      if(!c)return res.status(400).json({ok:false,error:'Invalid or expired link'});
      return res.json({ok:true,kind:c.kind,setup_needed:c.setup_needed,requires_mfa:c.requires_mfa,login:c.login_name});
    }));
    router.post('/setup-factor',guarded(async(req,res)=>{
      const code=req.body?.code;if(!validCode(code))return res.status(400).json({ok:false});
      const release=limiter('setup:'+code);if(!release)return res.status(429).json({ok:false});
      try{
        const c=(await getPool().query('SELECT * FROM '+SCHEMA+'.portal_code_info($1)',[tokenHash(code)])).rows[0];
        if(!c?.setup_needed)return res.status(400).json({ok:false});
        const key=mfaKey(env);let f;try{f=makeFactor(key,c.account_id);}finally{key.fill(0);}
        if(!await rpc('portal_stage_factor',[tokenHash(code),c.account_id,f.factorId,f.ciphertext]))return res.status(400).json({ok:false});
        return res.json({ok:true,setup_secret:f.setupSecret});
      }finally{release();}
    }));
    router.get('/accounts',guarded(async(req,res)=>{
      const s=await session(req);if(!s)return res.status(401).json({ok:false});
      if(!['admin','tutor'].includes(s.account.role))return res.status(403).json({ok:false});
      const accounts=(await getPool().query('SELECT * FROM '+SCHEMA+'.portal_accounts($1)',[s.hash])).rows;
      return res.json({ok:true,accounts,mail_ready:!!mail});
    }));
    router.post('/invite',guarded(async(req,res)=>{
      const s=await session(req);if(!s)return res.status(401).json({ok:false});
      const {email:raw,name,role,force_mfa=false}=req.body||{},email=typeof raw==='string'?raw.trim().toLowerCase():'';
      if(!['admin','tutor'].includes(s.account.role)||(s.account.role==='tutor'&&(role!=='learner'||force_mfa)))return res.status(403).json({ok:false});
      if(!mail)return res.status(503).json({ok:false,error:'Email invitation unavailable'});
      if(!validEmail(email)||typeof name!=='string'||!name.trim()||name.length>120||!['learner','tutor'].includes(role)||typeof force_mfa!=='boolean')return res.status(400).json({ok:false});
      const code=randomBytes(32).toString('base64url');
      if(!await rpc('portal_invite',[s.hash,email,name,role,force_mfa,tokenHash(code)]))return res.status(409).json({ok:false,error:'Invitation not issued'});
      try{await mail({email,code,kind:'invite'});}catch{return res.status(503).json({ok:false,error:'Invitation created but delivery failed; retry after two minutes'});}
      return res.status(201).json({ok:true});
    }));
    const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
    for(const [route,name,params] of [['/assign','portal_assign',b=>uuid(b.tutor_id)&&uuid(b.learner_id)&&typeof b.active==='boolean'?[b.tutor_id,b.learner_id,b.active]:null],['/disable','portal_disable',b=>uuid(b.account_id)?[b.account_id]:null]]){
      router.post(route,guarded(async(req,res)=>{
        const s=await session(req);if(!s)return res.status(401).json({ok:false});if(s.account.role!=='admin')return res.status(403).json({ok:false});
        const args=params(req.body||{});if(!args)return res.status(400).json({ok:false});
        return await rpc(name,[s.hash,...args])?res.json({ok:true}):res.status(409).json({ok:false});
      }));
    }
  }
  // Same-origin, no external scripts, no persistent browser credential storage.
  const uiDir=new URL('./staff-pilot-ui/',import.meta.url);
  for(const [route,file] of [['/workspace','index.html'],['/workspace.js','workspace.js'],['/workspace.css','workspace.css'],['/ketso-logo.webp','ketso-logo.webp'],['/assessment.js','assessment.js']]){
    router.get(route,(req,res)=>{
      res.set('Referrer-Policy','no-referrer');
      res.set('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
      res.sendFile(fileURLToPath(new URL(file,uiDir)),{cacheControl:false});
    });
  }
  router.get('/proposal-draft',guarded(async(req,res)=>{
    const s=await session(req);
    if(!s)return res.status(401).json({ok:false,error:'Login required'});
    if(!['tutor','admin'].includes(s.account.role))return res.status(403).json({ok:false,error:'Access denied'});
    return res.json({ok:true,data:JSON.parse(await readFile(new URL('./pnbProposalDraft.json',import.meta.url),'utf8'))});
  }));
  router.get('/scope',guarded(async(req,res)=>{
    const s=await session(req);
    if(!s)return res.status(401).json({ok:false,error:'Login required'});
    // Even an admin/tutor sees only explicitly assigned learners here. Account management
    // remains a separately authenticated operator activity, never a browser capability.
    let learners=[];
    if(['tutor','admin'].includes(s.account.role)){
      const result=await getPool().query('SELECT a.id AS account_id,a.login_name FROM '+SCHEMA+'.staff_tutor_assignment t JOIN '+SCHEMA+'.staff_account a ON a.id=t.learner_id'+approvedJoin+'WHERE t.tutor_id=$1 AND a.role=\'learner\' AND a.enabled ORDER BY a.login_name',[s.account.id]);
      learners=result.rows;
    }
    res.json({ok:true,identity:publicIdentity(s.account),assigned_learners:learners});
  }));
  router.get('/auth-config',(req,res)=>res.json({ok:true,mfa_required:realReady&&!portal,role_based_mfa:portal,mail_ready:!!mail,external_approval_required:realReady,learning_only:env.KETSO_STAFF_LEARNING_ONLY==='true'}));
  router.get('/me', guarded(async (req, res) => {
    const s = await session(req);
    if (!s) return res.status(401).json({ ok: false, error: 'Login required' });
    let enabled = false;
    if (env.KETSO_STAFF_AI_ENABLED === 'true' && (await getPool().query('SELECT ai_enabled FROM ' + SCHEMA + '.pilot_control WHERE singleton=true')).rows[0]?.ai_enabled === true) {
      const policy=(await getPool().query('SELECT * FROM ' + SCHEMA + '.ai_budget_policy WHERE singleton=true')).rows[0];
      try { budgetTerms(policy); enabled=!realReady||!!provider; } catch { /* Fail closed for an unconfigured budget. */ }
    }
    res.json({ ok: true, identity: publicIdentity(s.account), ai_enabled: enabled });
  }));
  router.post('/logout', guarded(async(req,res)=>{
    const token=bearer(req);
    if(!token)return res.status(401).json({ok:false,error:'Login required'});
    const result=await getPool().query('SELECT '+SCHEMA+'.close_staff_session($1) AS ok',[tokenHash(token)]);
    if(result.rows[0]?.ok!==true)return res.status(401).json({ok:false,error:'Login required'});
    res.json({ok:true});
  }));
  // Lazy pool and budget guard: never connect if either feature flag is disabled.
  let coach;
  router.use('/assessment',createAssessmentRouter({env,getPool,session,extractor,provider,
    aiGuard:(account,prompt,operation)=>(coach ||= createPilotAiGuard({env,pool:getPool()}))(account,prompt,operation)}));
  return router;
}

export function createPilotAiGuard({ env = process.env, pool }) {
  let running = false;
  return async function run(account, input, operation) {
    if (!available(env) || env.KETSO_STAFF_AI_ENABLED !== 'true' || !eligible(account)) {
      throw Object.assign(new Error('AI unavailable'), { status: 403 });
    }
    const inputBytes = typeof input === 'string' ? Buffer.byteLength(input, 'utf8') : Buffer.isBuffer(input) ? input.byteLength : 0;
    if (inputBytes < 1 || inputBytes > 100_000) {
      throw Object.assign(new Error('Input exceeds pilot limit'), { status: 413 });
    }
    if (running) throw Object.assign(new Error('AI busy'), { status: 429 });
    running = true;
    try {
      // Recheck identity and reserve both quotas atomically using UTC days.
      const reservation=await transact(pool, async client => {
        const control = await client.query('SELECT ai_enabled FROM ' + SCHEMA + '.pilot_control WHERE singleton=true');
        if (control.rows[0]?.ai_enabled !== true) throw Object.assign(new Error('AI unavailable'), { status: 403 });
        const { rows } = await client.query('SELECT a.id,a.enabled,a.role,a.organisation_key FROM ' + SCHEMA + '.staff_account a'+approvedJoin+'WHERE a.id=$1', [account.id]);
        if (!eligible(rows[0]) || rows[0].role!==account.role) throw Object.assign(new Error('AI unavailable'), { status: 403 });
        for (const [scope, limit] of [['global', 6], ['account:' + account.id, 3]]) {
          const q = await client.query(
            'INSERT INTO ' + SCHEMA + '.ai_daily_usage AS u (usage_day,scope,request_count) VALUES ((now() AT TIME ZONE \'UTC\')::date,$1,1) ON CONFLICT (usage_day,scope) DO UPDATE SET request_count=u.request_count+1 WHERE u.request_count<$2 RETURNING request_count',
            [scope, limit]);
          if (!q.rows.length) throw Object.assign(new Error('Daily AI limit reached'), { status: 429 });
        }
        const budget=await reserveAiBudget(client,account.id);
        await audit(client, account.id, 'ai_request');
        return budget;
      });
      // The future trusted adapter must enforce this exact model, count the full
      // outbound input (including system/checklist instructions), enforce both
      // token ceilings and disable retries/tools. Each new call must reserve again.
      // V25.6 adapter may only send after all release and consent gates. Failed calls retain reservations.
      return await operation({ ...reservation, signal: AbortSignal.timeout(60000) });
    } finally { running = false; }
  };
}
