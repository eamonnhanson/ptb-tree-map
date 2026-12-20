// Fixed Zoho EU endpoints; no new Zap, no provider calls unless separately enabled.
export function createAcademyMail(env, transport=fetch){
 const names=['CLIENT_ID','CLIENT_SECRET','REFRESH_TOKEN','ACCOUNT_ID','FROM'];
 const v=Object.fromEntries(names.map(k=>[k,env['KETSO_ACADEMY_ZOHO_'+k]]));
 if(env.KETSO_ACADEMY_MAIL_APPROVED!=='true'||names.some(k=>!v[k])||!/^\d+$/.test(v.ACCOUNT_ID)||!/^\S+@\S+\.\S+$/.test(v.FROM)||env.KETSO_STAFF_PUBLIC_ORIGIN!=='https://academy.ketso.nl')return null;
 let cached,refresh;
 async function access(){
  if(cached&&cached.expiry>Date.now())return cached.token;
  if(!refresh)refresh=(async()=>{
   const r=await transport('https://accounts.zoho.eu/oauth/v2/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(2500),body:new URLSearchParams({grant_type:'refresh_token',client_id:v.CLIENT_ID,client_secret:v.CLIENT_SECRET,refresh_token:v.REFRESH_TOKEN})});
   const data=await r.json();if(!r.ok||typeof data.access_token!=='string'||!data.access_token)throw Error('Mail unavailable');
   cached={token:data.access_token,expiry:Date.now()+Math.min(3000,Math.max(1,Number(data.expires_in)||3000)-60)*1000};
   return cached.token;
  })().finally(()=>{refresh=null;});
  return refresh;
 }
 return async({email,code,kind})=>{
  const token=await access();
  const link='https://academy.ketso.nl/#code='+code;
  const r=await transport('https://mail.zoho.eu/api/accounts/'+v.ACCOUNT_ID+'/messages',{method:'POST',redirect:'error',signal:AbortSignal.timeout(2500),headers:{Authorization:'Zoho-oauthtoken '+token,'Content-Type':'application/json'},body:JSON.stringify({fromAddress:v.FROM,toAddress:email,subject:kind==='invite'?'KETSO Academy | Uitnodiging / Invitation':'KETSO Academy | Wachtwoord herstellen / Password reset',mailFormat:'plaintext',content:'Open je persoonlijke link / Open your personal link:\n'+link+'\n\nDeel deze link niet. / Do not share this link.\n'+(kind==='invite'?'Geldig voor 72 uur / Valid for 72 hours.':'Geldig voor 30 minuten / Valid for 30 minutes. Negeer deze mail als je niets hebt aangevraagd. / Ignore this email if you did not request it.')})});
  const data=await r.json();if(!r.ok||Number(data.status?.code)!==200)throw Error('Mail unavailable');
 };
}
