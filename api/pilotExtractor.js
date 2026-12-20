import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
const fail=(status,message)=>Object.assign(new Error(message),{status});
export const MAX_DOCUMENT=2*1024*1024;
const MAX_RESPONSE=180000;
export const hashBytes=bytes=>createHash('sha256').update(bytes).digest('hex');
export function workerKey(value){if(typeof value!=='string'||!/^[a-f0-9]{64}$/i.test(value))throw new Error('Extraction worker unavailable');return Buffer.from(value,'hex');}
export function signWorker(key,kind,ts,nonce,digest){return createHmac('sha256',key).update(['v1',kind,ts,nonce,digest].join('\n')).digest('hex');}
export function verifyWorkerHeader(key,h,now=Date.now()){
  const {kind,ts,nonce,signature,digest}=h;
  if(!['pdf','docx'].includes(kind)||typeof ts!=='string'||!/^\d{10,13}$/.test(ts)||Math.abs(now-Number(ts))>60000||typeof nonce!=='string'||!/^\w{32}$/.test(nonce)||typeof signature!=='string'||!(/^[a-f0-9]{64}$/.test(signature))||typeof digest!=='string'||!(/^[a-f0-9]{64}$/.test(digest)))return false;
  return timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(signWorker(key,kind,ts,nonce,digest),'hex'));
}
export function verifyWorker(key,h,bytes,now=Date.now()){return verifyWorkerHeader(key,h,now)&&h.digest===hashBytes(bytes);}
export function validateExtraction(data,kind){
  if(!data||Object.keys(data).sort().join()!=='complete,format,segments,warnings'||data.format!==kind||typeof data.complete!=='boolean'||!Array.isArray(data.segments)||!Array.isArray(data.warnings)
    ||data.segments.length>4000||data.warnings.length>100||data.warnings.some(w=>typeof w!=='string'||w.length>500)
    ||data.segments.some(s=>!s||Object.keys(s).sort().join()!=='locator,text'||typeof s.locator!=='string'||s.locator.length<1||s.locator.length>200||typeof s.text!=='string'||s.text.length<1||s.text.length>100000)
    ||data.segments.reduce((sum,s)=>sum+s.text.length,0)>100000||data.complete&&(data.warnings.length>0||data.segments.length===0)||Buffer.byteLength(JSON.stringify(data))>150000)throw fail(422,'Document extraction response is invalid.');
  return data;
}
export function createIsolatedExtractor({env=process.env,fetchImpl=globalThis.fetch}={}){
  if(env.KETSO_STAFF_PILOT_READY!=='true'||env.KETSO_STAFF_MFA_REQUIRED!=='true'||env.KETSO_STAFF_ASSESSMENT_ENABLED!=='true'||env.KETSO_STAFF_ISOLATED_EXTRACTION_APPROVED!=='true')return undefined;
  let url,key;try{url=new URL(env.KETSO_STAFF_EXTRACTOR_URL);key=workerKey(env.KETSO_STAFF_EXTRACTOR_KEY);}catch{return undefined;}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/v1/extract'||url.hostname!==env.KETSO_STAFF_EXTRACTOR_HOST)return undefined;
  let busy=false;
  return async(filename,bytes)=>{
    if(!Buffer.isBuffer(bytes)||bytes.length<5||bytes.length>MAX_DOCUMENT)throw fail(400,'Invalid document.');
    const kind=filename.toLowerCase().endsWith('.pdf')?'pdf':filename.toLowerCase().endsWith('.docx')?'docx':null;
    if(!kind)throw fail(400,'Invalid format.');
    if(busy)throw fail(429,'Extraction busy. Try again shortly.');
    busy=true;
    try{
      const ts=String(Date.now()),nonce=randomBytes(16).toString('hex'),digest=hashBytes(bytes),signature=signWorker(key,kind,ts,nonce,digest);
      const response=await fetchImpl(url.href,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Ketso-Kind':kind,'X-Ketso-Timestamp':ts,'X-Ketso-Nonce':nonce,'X-Ketso-Signature':signature,'X-Ketso-Digest':digest},body:bytes,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(90000)});
      if(!response.ok||!response.body)throw fail(response.status===429?429:422,'Document extraction was rejected or unavailable.');
      const reader=response.body.getReader(),chunks=[];let total=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>MAX_RESPONSE){await reader.cancel();throw fail(422,'Document extraction exceeded limit.');}chunks.push(Buffer.from(value));}}
      finally{reader.releaseLock();}
      let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail(422,'Document extraction response invalid.');}
      return validateExtraction(data,kind);
    }catch(error){if(error?.status)throw error;throw fail(503,'Private extraction worker unavailable.');}finally{busy=false;}
  };
}
