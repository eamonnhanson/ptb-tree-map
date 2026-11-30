import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHandler} from '../functions/academy-review.js';
const original={user:process.env.OPS_CONSOLE_USER,password:process.env.OPS_CONSOLE_PASSWORD};
test.beforeEach(()=>{process.env.OPS_CONSOLE_USER='operator';process.env.OPS_CONSOLE_PASSWORD='synthetic';});
test.after(()=>{for(const [key,value]of [['OPS_CONSOLE_USER',original.user],['OPS_CONSOLE_PASSWORD',original.password]]){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
const auth='Basic '+Buffer.from('operator:synthetic').toString('base64');
function event(operation='uploads',extra={}){return {httpMethod:'GET',rawUrl:'https://console.test/.netlify/functions/academy-review',headers:{authorization:auth},queryStringParameters:{operation},...extra};}
function fixture(response){const calls=[];return {calls,handler:createHandler({env:{ADMIN_GALLERY_KEY:'synthetic-admin'},fetchImpl:async(...args)=>{calls.push(args);return response?response(...args):Response.json({ok:true,uploads:[]});}})};}
const write={httpMethod:'POST',headers:{authorization:auth,origin:'https://console.test','content-type':'application/json'},body:JSON.stringify({id:17,visibility:'public',points:999,consent_given:true})};
test('Ops auth and missing server reviewer key fail closed before network access',async()=>{
 const p=fixture();assert.equal((await p.handler(event('uploads',{headers:{}}))).statusCode,401);
 assert.equal((await p.handler(event('file',{headers:{authorization:'Basic wrong'}}))).statusCode,401);
 delete process.env.OPS_CONSOLE_PASSWORD;assert.equal((await p.handler(event())).statusCode,503);assert.equal(p.calls.length,0);
 process.env.OPS_CONSOLE_PASSWORD='synthetic';assert.equal((await createHandler({env:{},fetchImpl:()=>assert.fail()})(event())).statusCode,503);
});
test('queue returns secure rows only with minimized metadata and fixed authenticated backend route',async()=>{
 const p=fixture(()=>Response.json({ok:true,uploads:[{id:1,secure_submission:true,caption:'Reflection',has_private_file:true,consent_given:false,private_file_key:'secret',uploader_email:'hidden',original_file_url:'https://private.test'},{id:2,secure_submission:false}]}));
 const r=await p.handler(event());assert.equal(r.statusCode,200);assert.deepEqual(JSON.parse(r.body).uploads,[{id:1,caption:'Reflection',consent_given:false,has_private_file:true,secure_submission:true}]);
 assert.match(p.calls[0][0],/^https:\/\/ptb-tree-map.onrender.com\/api\/academy-moderation-queue\?course_key=online_tree_planting&status=submitted_for_review$/);
 assert.equal(p.calls[0][1].headers['X-Admin-Key'],'synthetic-admin');assert.equal(p.calls[0][1].headers.authorization,undefined);assert.equal(p.calls[0][1].redirect,'manual');assert.equal(r.headers['Cache-Control'],'no-store');
 const c=fixture(()=>Response.json({ok:true,courses:{online_tree_planting:{lessons:{lesson_3_tree_health:'Tree health'},internal:'secret'}}}));assert.deepEqual(JSON.parse((await c.handler(event('courses'))).body),{ok:true,lessons:{lesson_3_tree_health:'Tree health'}});
});
test('write allowlist requires same-origin JSON and forwards neither client consent nor points',async()=>{
 const p=fixture(()=>Response.json({ok:true,upload:{private_file_key:'secret'}}));
 for(const headers of [{authorization:auth},{...write.headers,origin:'https://evil.test'},{...write.headers,'content-type':'text/plain'}])assert.equal((await p.handler(event('approve',{...write,headers}))).statusCode,403);
 for(const [operation,body]of [['delete',{}],['approve',{id:17,visibility:'bad'}],['reject',{id:'../secret'}],['hide',{id:17,reason:'x'.repeat(1001)}]])assert.equal((await p.handler(event(operation,{...write,body:JSON.stringify(body)}))).statusCode,400);
 assert.equal(p.calls.length,0);const r=await p.handler(event('approve',write));assert.equal(r.statusCode,200);assert.deepEqual(JSON.parse(r.body),{ok:true});assert.deepEqual(JSON.parse(p.calls[0][1].body),{review_id:'17',reviewed_by:'ops-console',public_gallery_status:'public'});
 assert.equal((await p.handler(event('approve',{...write,httpMethod:'GET'}))).statusCode,400);
});
test('private evidence streams to bounded no-store attachment response',async()=>{
 const p=fixture(()=>new Response('evidence',{headers:{'Content-Type':'image/png'}}));
 const e=event('file',{queryStringParameters:{operation:'file',id:'17'}}),r=await p.handler(e);
 assert.equal(r.isBase64Encoded,true);assert.equal(Buffer.from(r.body,'base64').toString(),'evidence');assert.equal(r.headers['Content-Disposition'],'attachment; filename="academy-evidence.png"');assert.equal(r.headers['Content-Security-Policy'],'sandbox');assert.equal(r.headers['Cache-Control'],'no-store');
 const large=fixture(()=>new Response(new Uint8Array(2*1024*1024+1)));assert.equal((await large.handler(e)).statusCode,503);
});
test('upstream failures and redirects reveal no content; uncertain writes require refresh',async()=>{
 for(const status of [302,401,403,500]){const p=fixture(()=>new Response('sensitive token SQL',{status})),r=await p.handler(event());assert.equal(r.statusCode,503);assert.doesNotMatch(r.body,/sensitive|token|SQL/);}
 const p=fixture(()=>{throw Error('secret');}),r=await p.handler(event('hide',write));assert.match(r.body,/outcome is uncertain/);assert.doesNotMatch(r.body,/secret/);
});
test('active app uses local assets/function and keeps wildcard edge authentication',()=>{
 const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
 assert.match(read('frontend/workspace.js'),/academy-review\.html/);assert.match(read('frontend/academy-review.html'),/type="module" src="academy-review.js"/);
 assert.match(read('netlify.toml'),/path = "\/\*"\nfunction = "protect-ops-console"/);
 assert.doesNotMatch(read('functions/academy-review.js'),/\.\.\/\.\.\/|DATABASE_URL|console\.log|AUTOMATION_DASHBOARD/);
 assert.doesNotMatch(read('frontend/academy-review.js'),/innerHTML|ADMIN_GALLERY_KEY|https:\/\/ptb-tree-map/);
});
