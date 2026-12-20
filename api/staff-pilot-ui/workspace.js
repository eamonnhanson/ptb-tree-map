'use strict';
// Credentials are kept in page memory only. Links use fragments, never query parameters.
let token=null,idleTimer,authConfig={},busy=false,signedInName='',role='',lang='nl',mode='login',claimInfo=null;
const $=id=>document.getElementById(id);
const api=new URL('/api/academy-staff-pilot/',location.origin);
const tr=(nl,en)=>lang==='en'?en:nl;
const msg=(text,error=false)=>{$('message').textContent=text;$('message').dataset.error=String(error);};
const translations=[...document.querySelectorAll('[data-en]')].map(e=>[e,e.textContent,e.dataset.en]);
function applyLanguage(next){
 lang=next;document.documentElement.lang=lang;
 for(const [e,nl,en] of translations)e.textContent=tr(nl,en);
 $('nl').setAttribute('aria-pressed',String(lang==='nl'));$('en').setAttribute('aria-pressed',String(lang==='en'));
 heading();if(token)refresh().catch(e=>msg(e.message,true));
}
function heading(){$('auth-title').textContent=mode==='claim'?tr('Account activeren of herstellen','Activate or recover account'):mode==='reset'?tr('Wachtwoord vergeten?','Forgot password?'):tr('Inloggen','Sign in');}
function switchMode(next){
 mode=next;heading();for(const id of ['login','claim','reset']){$(id).hidden=id!==next;$('show-'+id).setAttribute('aria-pressed',String(id===next));$(id).reset();}
 $('mfa-fields').hidden=true;$('otp').required=false;$('claim-passwords').hidden=true;$('setup-mfa').hidden=true;$('setup-secret').textContent='';$('claim-otp').required=false;claimInfo=null;msg('');
}
async function request(route,body){
 const res=await fetch(new URL(route,api),{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',credentials:'omit',redirect:'error'});
 const data=await res.json();
 if(!res.ok)throw Object.assign(new Error(({401:tr('Aanmelden of sessie ongeldig.','Invalid sign-in or session.'),403:tr('Geen toegang.','Access denied.'),409:tr('Niet uitgevoerd. Controleer bestaande accounts of probeer later opnieuw.','Not completed. Check existing accounts or retry later.'),429:tr('Te veel verzoeken. Probeer het later opnieuw.','Too many requests. Try again later.'),503:tr('Tijdelijk niet beschikbaar. Controleer de configuratie of probeer later opnieuw.','Temporarily unavailable. Check configuration or retry later.')}[res.status]||tr('Verzoek mislukt. Controleer je invoer.','Request failed. Check your input.'))),{status:res.status});
 return data;
}
function clearSession(){
 token=null;signedInName='';role='';$('admin-overview').hidden=true;$('admin-toggle').hidden=true;$('training-nav').hidden=true;$('admin-toggle').setAttribute('aria-pressed','false');$('accounts').replaceChildren();$('assign-tutor').replaceChildren();$('assign-learner').replaceChildren();window.KetsoAssessment?.clear();clearTimeout(idleTimer);$('workspace').hidden=true;$('auth').hidden=false;
 $('identity').textContent='';$('scope').replaceChildren();$('ai').textContent='';switchMode('login');
}
function idle(){clearTimeout(idleTimer);if(token)idleTimer=setTimeout(()=>{clearSession();msg(tr('Uitgelogd wegens inactiviteit.','Signed out due to inactivity.'));},30*60*1000);}
const roleName=r=>({learner:tr('Student','Student'),tutor:tr('Begeleider','Tutor'),admin:tr('Beheerder','Administrator')}[r]||r);
async function refresh(){
 if(window.KetsoAssessment&&!window.KetsoAssessment.canLeave())return;
 const [profile,scope]=await Promise.all([request('me'),request('scope')]);role=profile.identity.role;
 $('identity').textContent=signedInName+' · '+roleName(role);
 $('workspace-title').textContent=role==='admin'?tr('Beheeromgeving','Administration'):role==='tutor'?tr('Begeleidersomgeving','Tutor workspace'):tr('Mijn leeromgeving','My learning workspace');
 $('training-nav').textContent=role==='learner'?tr('Mijn trainingen','My training'):tr('Trainingen beheren','Manage training');
 $('admin-toggle').hidden=!['admin','tutor'].includes(role);
 if(role==='learner')$('admin-overview').hidden=true;
 $('ai').textContent='';$('scope-title').textContent=role==='learner'?tr('Mijn toegang','My access'):tr('Toegewezen studenten','Assigned students');
 $('scope').replaceChildren();
 const labels=role==='learner'?[tr('Alleen je eigen leeromgeving.','Your own learning workspace only.')]:scope.assigned_learners.map(a=>a.login_name);
 for(const name of labels.length?labels:[tr('Geen toegewezen studenten.','No assigned students.')]){const li=document.createElement('li');li.textContent=name;$('scope').append(li);}
 $('auth').hidden=true;$('workspace').hidden=false;idle();
 if(!$('admin-overview').hidden)await loadAccounts();
 await window.KetsoAssessment?.mount({api,request,role,accountId:profile.identity.account_id,externalApproval:false,learningOnly:authConfig.learning_only===true,learners:scope.assigned_learners,run,msg,tr,token:()=>token});
 $('training-nav').hidden=$('assessment-module').hidden;
}
async function run(button,action){
 if(busy)return;busy=true;button.disabled=true;msg('');
 try{await action();}catch(e){if(token&&e.status===401)clearSession();msg(e.message||tr('Verbinding mislukt','Connection failed'),true);}finally{button.disabled=false;busy=false;}
}
async function inspect(){
 claimInfo=null;$('claim-passwords').hidden=true;$('setup-secret').textContent='';$('claim-otp').value='';
 const result=await request('code-info',{code:$('code').value.trim()});claimInfo=result;$('claim-context').textContent=result.login;$('claim-passwords').hidden=false;
 $('setup-mfa').hidden=!result.setup_needed;$('claim-otp').required=result.setup_needed;
}
function option(select,a){const o=document.createElement('option');o.value=a.account_id;o.textContent=(a.display_name?a.display_name+' · ':'')+a.login_name;select.append(o);}
async function loadAccounts(){
 const {accounts,mail_ready}=await request('accounts');
 $('mail-note').textContent=mail_ready?tr('Uitnodigingen worden per e-mail verstuurd.','Invitations are delivered by email.'):tr('E-mail is nog niet geconfigureerd. Uitnodigingen zijn uitgeschakeld.','Email is not configured. Invitations are disabled.');
 $('invite').hidden=!mail_ready;$('invite-role').value='learner';$('invite-role').options[1].hidden=role!=='admin';$('mfa-override').hidden=role!=='admin';$('invite-mfa').checked=false;
 $('accounts').replaceChildren();$('assign-tutor').replaceChildren();$('assign-learner').replaceChildren();
 let tutors=0,learners=0;
 for(const a of accounts){
  const card=document.createElement('div');card.className='account-row';
  const facts=document.createElement('div'),name=document.createElement('strong'),detail=document.createElement('p');
  name.textContent=a.display_name||a.login_name;detail.textContent=[a.login_name,roleName(a.role),a.enabled?tr('Actief','Active'):a.approved?tr('Uitnodiging open','Invitation pending'):tr('Uitgeschakeld','Disabled'),a.force_mfa?'MFA':tr('Wachtwoord','Password')].join(' · ');
  facts.append(name,detail);card.append(facts);
  if(role==='admin'&&a.role!=='admin'&&a.approved){const b=document.createElement('button');b.type='button';b.textContent=tr('Intrekken','Revoke');b.addEventListener('click',()=>{if(confirm(tr('Toegang van dit account intrekken?','Revoke access to this account?')))run(b,async()=>{await request('disable',{account_id:a.account_id});await refresh();msg(tr('Toegang ingetrokken.','Access revoked.'));});});card.append(b);}
  $('accounts').append(card);
  if(a.approved&&a.role==='learner'){option($('assign-learner'),a);learners++;}
  if(a.approved&&['admin','tutor'].includes(a.role)){option($('assign-tutor'),a);tutors++;}
 }
 $('assign').hidden=role!=='admin'||!tutors||!learners;
}
for(const v of ['nl','en'])$(v).addEventListener('click',()=>applyLanguage(v));
for(const v of ['login','claim','reset'])$('show-'+v).addEventListener('click',()=>switchMode(v));
$('login').addEventListener('submit',e=>{e.preventDefault();run(e.submitter,async()=>{
 const login=$('username').value,password=$('password').value,otp=$('otp').value;
 const r=await request('login',{login,password,otp});$('otp').value='';
 if(r.mfa_required&&!r.token){$('mfa-fields').hidden=false;$('otp').required=true;$('otp').focus();return;}
 $('password').value='';token=r.token;signedInName=login.trim().toLowerCase();
 try{await refresh();}catch(error){clearSession();throw error;}
});});
$('inspect-code').addEventListener('click',e=>run(e.currentTarget,inspect));
$('code').addEventListener('input',()=>{claimInfo=null;$('claim-passwords').hidden=true;$('setup-secret').textContent='';});
$('generate-factor').addEventListener('click',e=>run(e.currentTarget,async()=>{const r=await request('setup-factor',{code:$('code').value.trim()});$('setup-secret').textContent=r.setup_secret;}));
$('claim').addEventListener('submit',e=>{e.preventDefault();run(e.submitter,async()=>{
 if(!claimInfo)throw Error(tr('Controleer eerst de code.','Check the code first.'));
 const code=$('code').value.trim(),password=$('new-password').value,login=claimInfo.login,otp=$('claim-otp').value;
 if(password!==$('confirm-password').value)throw Error(tr('Wachtwoorden komen niet overeen.','Passwords do not match.'));
 await request('claim',{code,password,otp});switchMode('login');$('username').value=login;msg(tr('Wachtwoord ingesteld. Log in. Wacht bij MFA zo nodig op een nieuwe code.','Password set. Sign in. If using MFA, wait for a fresh code if needed.'));
});});
$('reset').addEventListener('submit',e=>{e.preventDefault();run(e.submitter,async()=>{await request('reset',{email:$('reset-email').value});$('reset').reset();msg(tr('Als het account in aanmerking komt, ontvang je een herstellink per e-mail.','If the account is eligible, a recovery link will be sent by email.'));});});
$('admin-toggle').addEventListener('click',e=>run(e.currentTarget,async()=>{const show=$('admin-overview').hidden;if(show)await loadAccounts();$('admin-overview').hidden=!show;$('admin-toggle').setAttribute('aria-pressed',String(show));}));
$('invite').addEventListener('submit',e=>{e.preventDefault();run(e.submitter,async()=>{await request('invite',{email:$('invite-email').value,name:$('invite-name').value,role:$('invite-role').value,force_mfa:role==='admin'&&$('invite-mfa').checked});$('invite').reset();await refresh();msg(tr('Uitnodiging verstuurd.','Invitation sent.'));});});
const assign=(button,active)=>run(button,async()=>{await request('assign',{tutor_id:$('assign-tutor').value,learner_id:$('assign-learner').value,active});await refresh();msg(tr('Toewijzing bijgewerkt.','Assignment updated.'));});
$('assign').addEventListener('submit',e=>{e.preventDefault();assign(e.submitter,true);});
$('unassign').addEventListener('click',e=>assign(e.currentTarget,false));
$('training-nav').addEventListener('click',()=>{const section=$('assessment-module');if(!section.hidden){section.focus({preventScroll:true});section.scrollIntoView({block:'start'});}});
$('refresh').addEventListener('click',e=>run(e.currentTarget,refresh));
$('logout').addEventListener('click',e=>run(e.currentTarget,async()=>{if(window.KetsoAssessment&&!window.KetsoAssessment.canLeave())return;try{await request('logout',{});}finally{clearSession();}}));
for(const event of ['pointerdown','keydown'])document.addEventListener(event,idle,{passive:true});
const fragment=new URLSearchParams(location.hash.slice(1));const linkCode=fragment.get('code');if(location.hash)history.replaceState(null,'',location.pathname);
request('auth-config').then(r=>{authConfig=r;for(const b of document.querySelectorAll('#login button[type=submit],#claim button[type=submit],#reset button[type=submit]'))b.disabled=false;$('show-reset').disabled=!r.mail_ready;if(linkCode&&/^[A-Za-z0-9_-]{43}$/.test(linkCode)){switchMode('claim');$('code').value=linkCode;run($('inspect-code'),inspect);}}).catch(()=>msg(tr('Aanmelden niet beschikbaar. Vernieuw de pagina.','Sign-in unavailable. Reload the page.'),true));
