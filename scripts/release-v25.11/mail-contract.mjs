import assert from 'node:assert/strict';
import {createAcademyMail} from '../../api/academyMail.js';
import {assertCleanLocalEnvironment} from '../staging-v25.7/policy.mjs';
assertCleanLocalEnvironment();
const e={KETSO_ACADEMY_MAIL_APPROVED:'true',KETSO_STAFF_PUBLIC_ORIGIN:'https://academy.ketso.nl',KETSO_ACADEMY_ZOHO_CLIENT_ID:'fixture-client',KETSO_ACADEMY_ZOHO_CLIENT_SECRET:'fixture-secret',KETSO_ACADEMY_ZOHO_REFRESH_TOKEN:'fixture-refresh',KETSO_ACADEMY_ZOHO_ACCOUNT_ID:'123456789',KETSO_ACADEMY_ZOHO_FROM:'fixture@example.invalid'};
let calls=[];
const transport=async(url,options)=>{
 calls.push({url,options});
 if(url.includes('accounts.zoho.eu'))return {ok:true,json:async()=>({access_token:'fixture-access',expires_in:3600})};
 return {ok:true,json:async()=>({status:{code:200}})};
};
assert.equal(createAcademyMail({...e,KETSO_ACADEMY_MAIL_APPROVED:'false'},transport),null);
assert.equal(createAcademyMail({...e,KETSO_STAFF_PUBLIC_ORIGIN:'https://other.invalid'},transport),null);
assert.equal(createAcademyMail({...e,KETSO_ACADEMY_ZOHO_REFRESH_TOKEN:''},transport),null);
const sender=createAcademyMail(e,transport);
await sender({email:'student@example.invalid',code:'a'.repeat(43),kind:'invite'});
await sender({email:'student@example.invalid',code:'b'.repeat(43),kind:'reset'});
assert.equal(calls.length,3);assert.equal(calls[0].url,'https://accounts.zoho.eu/oauth/v2/token');
assert.equal(calls[0].options.body.get('grant_type'),'refresh_token');
for(const c of calls.slice(1)){assert.equal(c.url,'https://mail.zoho.eu/api/accounts/123456789/messages');assert.equal(c.options.redirect,'error');assert.equal(c.options.headers.Authorization,'Zoho-oauthtoken fixture-access');const b=JSON.parse(c.options.body);assert.equal(b.toAddress,'student@example.invalid');assert.ok(b.content.includes('https://academy.ketso.nl/#code='));assert.ok(!b.content.includes('fixture-refresh'));}
assert.match(JSON.parse(calls[2].options.body).content,/30 minutes/);
const failing=createAcademyMail(e,async()=>({ok:false,json:async()=>({})}));await assert.rejects(failing({email:'student@example.invalid',code:'a'.repeat(43),kind:'invite'}),/Mail unavailable/);
console.log('PASS mail approval, missing configuration, exact EU endpoints, one token refresh, HTTPS fragment link, expiry and provider failure. Synthetic transport only; no mail sent.');
