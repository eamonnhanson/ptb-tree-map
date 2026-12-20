import {createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
const S='ketso_academy_security_v25';
const id=/^[a-f0-9-]{36}$/i;
export function mfaKey(env){
  if(typeof env.KETSO_STAFF_MFA_KEY!=='string'||!/^[a-f0-9]{64}$/i.test(env.KETSO_STAFF_MFA_KEY))throw new Error('MFA unavailable');
  return Buffer.from(env.KETSO_STAFF_MFA_KEY,'hex');
}
export function base32(bytes){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,v=0,s='';
  for(const b of bytes){v=(v<<8)|b;bits+=8;while(bits>=5){s+=alphabet[(v>>>(bits-=5))&31];}}if(bits)s+=alphabet[(v<<(5-bits))&31];return s;
}
export function makeFactor(key,accountId){
  if(!id.test(accountId))throw new Error('Invalid factor target');
  const factorId=randomUUID(),seed=randomBytes(20),iv=randomBytes(12);
  try{
    const c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(accountId+':'+factorId));
    const data=Buffer.concat([c.update(seed),c.final()]);return {factorId,ciphertext:Buffer.concat([iv,c.getAuthTag(),data]).toString('hex'),setupSecret:base32(seed)};
  }finally{seed.fill(0);}
}
export function decryptFactor(key,accountId,factorId,encrypted){
  if(!id.test(accountId)||!id.test(factorId)||!/^([a-f0-9]{96})$/i.test(encrypted))throw new Error('MFA unavailable');
  const b=Buffer.from(encrypted,'hex'),d=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  d.setAAD(Buffer.from(accountId+':'+factorId));d.setAuthTag(b.subarray(12,28));
  return Buffer.concat([d.update(b.subarray(28)),d.final()]);
}
// RFC 6238, 30-second step, six digits, HMAC-SHA1. Never accept a previous
// successful step: DB transaction serializes successful login across instances.
export function totp(seed,step){
  const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(step));const hash=createHmac('sha1',seed).update(b).digest();
  return String((hash.readUInt32BE(hash.at(-1)&15)&0x7fffffff)%1000000).padStart(6,'0');
}
export function matchTotp(seed,code,now=Date.now()){
  if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
  const step=Math.floor(now/30000);let match=null;
  for(const t of [step-1,step,step+1])if(t>=0&&timingSafeEqual(Buffer.from(totp(seed,t)),Buffer.from(code)))match=t;
  return match;
}
export async function openMfaSession(pool,env,account,code,sessionHash,now=Date.now()){
  if(typeof code!=='string'||!/^\d{6}$/.test(code))return false;
  const key=mfaKey(env);
  const r=await pool.query('SELECT * FROM '+S+'.read_staff_factor($1,$2)',[account.id,account.password_hash]);const f=r.rows[0];
  if(!f){key.fill(0);return false;}
  let seed;
  try{
    seed=decryptFactor(key,account.id,f.factor_id,f.ciphertext);
    const step=matchTotp(seed,code,now);if(step===null)return false;
    const opened=await pool.query('SELECT '+S+'.open_staff_mfa_session($1,$2,$3,$4,$5) AS ok',[account.id,account.password_hash,sessionHash,f.factor_id,step]);
    return opened.rows[0]?.ok===true;
  }finally{key.fill(0);seed?.fill(0);}
}
