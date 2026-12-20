// Local Chromium visibility exercise: actual UI assets; synthetic mocked API only.
// Native managed rehearsal separately tests actual MFA, DB and HTTP enforcement.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import express from 'express';
import {assertCleanLocalEnvironment,localChildEnv} from '../staging-v25.7/policy.mjs';
assertCleanLocalEnvironment();
const tools=process.argv[2];assert.ok(tools&&path.isAbsolute(tools));
const require=createRequire(path.join(tools,'package.json'));
const {chromium:pw}=require('playwright-core');
const browserPath=process.argv[3];
if(browserPath)assert.ok(path.isAbsolute(browserPath));
const chromium=browserPath?null:(await import(pathToFileURL(require.resolve('@sparticuz/chromium')).href)).default;
const app=express();app.use(express.json({limit:'100kb'}));
const ui=fileURLToPath(new URL('../../api/staff-pilot-ui/',import.meta.url));
app.use('/api/academy-staff-pilot',express.Router());
app.use((q,r,next)=>{if(q.url.startsWith('/api/academy-staff-pilot/'))q.url=q.url.slice('/api/academy-staff-pilot'.length);next();});
app.get('/workspace',(_q,r)=>r.sendFile(path.join(ui,'index.html')));
app.use(express.static(ui));
const materials=[{kind:'text',title:'Fictional practice reading',text:'Write a clear objective.',enabled:true,approved:true},{kind:'file',title:'Fictional private reference',asset_id:'fixture-file',enabled:false,approved:false}];
const draft={id:'fixture-version',version:1,state:'draft',title:'Fictional checklist',criteria:[{number:1,chapter:'Planning',wording:'Clear objective',instructions:'Explain',active:true}],learning:{materials,questions:[]}};
let role='tutor',calls=[],offOrigin=0,unassigned=false;
app.get('/auth-config',(_q,r)=>r.json({ok:true,mfa_required:false,role_based_mfa:true,mail_ready:true,external_approval_required:true,learning_only:true}));
app.post('/login',(q,r)=>r.json(role!=='learner'&&!q.body.otp?{ok:true,mfa_required:true}:{ok:true,token:'fictional-token-not-real'}));
app.get('/accounts',(_q,r)=>r.json({ok:true,mail_ready:true,accounts:[]}));
app.post('/invite',(_q,r)=>r.status(201).json({ok:true}));
app.post('/reset',(_q,r)=>r.status(202).json({ok:true}));
app.get('/me',(_q,r)=>r.json({identity:{role,account_id:'fictional'},ai_enabled:false}));
app.get('/scope',(_q,r)=>r.json({assigned_learners:role==='tutor'?[{account_id:'fictional-learner',login_name:'fictional-learner'}]:[]}));
app.post('/assessment/rpc',(q,r)=>{
 const action=q.body.action;calls.push(action);
 let data;
 if(action==='list')data={assignments:unassigned?[]:[{id:'fixture-assignment',title:'Fictional exercise'}],versions:role==='tutor'?[draft]:[],materials:[]};
 if(action==='version_detail')data=draft;
 if(action==='detail')data={assignment:{id:'fixture-assignment',title:'Fictional exercise',tutor:role==='tutor'},version:{title:'Fictional checklist',version:1},revisions:[],learning:{materials,questions:[]},quiz_attempts:[]};
 if(data)return r.json({data});
 return r.status(400).json({error:'Unexpected fixture operation'});
});
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const origin='http://127.0.0.1:'+server.address().port;let browser;
try{
 browser=await pw.launch({executablePath:browserPath||await chromium.executablePath(),args:(chromium?.args||['--no-sandbox']).filter(x=>!x.includes('disable-web-security')&&!x.includes('disable-site-isolation-trials')&&!x.includes('IsolateOrigins')),headless:true,env:localChildEnv()});
 for(const identity of ['tutor','learner','admin']){
   role=identity;const context=await browser.newContext({viewport:{width:identity==='learner'?360:1280,height:800}});
   await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(offOrigin++,r.abort()));
   const page=await context.newPage();await page.goto(origin+'/workspace');
   await page.locator('#username').fill('fictional-'+role+'@example.invalid');
   await page.locator('#password').fill('fictional password not a secret');
   await page.locator('#login button[type=submit]').click();
   if(role!=='learner'){await page.locator('#otp').waitFor({state:'visible'});await page.locator('#otp').fill('123456');await page.locator('#login button[type=submit]').click();}
   await page.getByRole('heading',{name:role==='learner'?'Mijn trainingen':'Trainingen beheren',exact:true}).waitFor();
   assert.equal(await page.locator('#workspace-title').innerText(),{learner:'Mijn leeromgeving',tutor:'Begeleidersomgeving',admin:'Beheeromgeving'}[role]);
   await page.locator('#training-nav').click();
   assert.ok(await page.locator('.brand img').evaluate(img=>img.complete&&img.naturalWidth>0&&img.getBoundingClientRect().width>=140));
   assert.equal(await page.getByRole('heading',{name:'Trainingen beheren',exact:true}).count(),role==='learner'?0:1);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'horizontal overflow on home');
   if(role==='learner'){
      unassigned=true;await page.locator('#refresh').click();
      await page.getByText('Je hebt nog geen training toegewezen gekregen.',{exact:false}).waitFor();
      assert.equal(await page.locator('#admin-toggle').isVisible(),false);
      unassigned=false;await page.locator('#refresh').click();
      await page.getByRole('button',{name:'Fictional exercise',exact:true}).waitFor();
   }
   assert.match(await page.locator('#pilot-description').innerText(),/niet beschikbaar/);
   assert.equal(await page.locator('input[type=file]').count(),0);
   if(role==='admin'||role==='tutor'){
      await page.locator('#admin-toggle').click();await page.locator('#invite-email').waitFor();
      assert.equal(await page.locator('#mfa-override').isVisible(),role==='admin');
      await page.locator('#invite-name').fill('Synthetic student');await page.locator('#invite-email').fill('student@example.invalid');await page.locator('#invite button[type=submit]').click();
      await page.getByText('Uitnodiging verstuurd.',{exact:true}).waitFor();
   }
   if(role==='tutor'){
      await page.getByRole('button',{name:'Fictional checklist · v1 · concept',exact:true}).click();
      await page.getByRole('heading',{name:'Toetsvragen (concept tot goedkeuring)'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Generate AI draft questions',exact:true}).count(),0);
      await page.getByRole('button',{name:'Alle opdrachten',exact:true}).click();
   }
   await page.getByRole('button',{name:'Fictional exercise',exact:true}).click();
   await page.getByText('Fictional practice reading',{exact:true}).waitFor();
   assert.equal(await page.locator('input[type=file]').count(),0);
   for(const name of ['Compare & review','Self-assessment','Progress','Upload initial proposal','Download private tutor reference'])assert.equal(await page.getByRole('button',{name,exact:true}).count(),0,name);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'horizontal overflow');
   await page.getByRole('button',{name:'Kennistoets',exact:true}).click();
   await page.getByText('Voor deze training is geen kennistoets vereist.',{exact:true}).waitFor();
   await context.close();console.log('PASS '+role+' learning-only interface; no file/AI/assessment tabs; quiz reachable');
 }
 const context=await browser.newContext({viewport:{width:360,height:800}});const landing=await context.newPage();await landing.goto(origin+'/workspace');await landing.locator('#en').click();await landing.getByRole('heading',{name:'Sign in',exact:true}).waitFor();await landing.locator('#show-reset').click();await landing.locator('#reset-email').fill('student@example.invalid');await landing.locator('#reset button[type=submit]').click();await landing.getByText('If the account is eligible, a recovery link will be sent by email.',{exact:true}).waitFor();await context.close();console.log('PASS bilingual landing and student recovery controls');
 assert.equal(offOrigin,0);assert.ok(calls.every(x=>['list','version_detail','detail'].includes(x)));
 console.log('V25.11 browser visibility PASS (mocked API, 360px and 1280px; zero off-origin requests).');
}finally{await browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
