import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {secureSubmissionAction,reviewSecureSubmission,publicLessonFile,reviewerFile,publicSecureUpload,securePublicCondition} from '../api/academySubmissions.js';
import {createAcademyPortalRouter} from '../api/academyPortal.js';
import {createHandler} from '../netlify/functions/ketso-admin.js';
import express from 'express';
import {createHmac} from 'node:crypto';
const subject='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const request_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',lesson='lesson_3_tree_health';
const file={key:`academy/${subject}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`,type:'image/png',size:50,name:'tree.png'};
const env={ACADEMY_PORTAL_ENABLED:'true',ACADEMY_PORTAL_SECRET:'synthetic-secret-only-000000000000000000000',ACADEMY_PORTAL_ISSUER:'test'};
async function fixture(){
 const db=new PGlite();await db.exec(`
 CREATE TABLE academy_students(id bigint PRIMARY KEY,full_name text,email text);
 INSERT INTO academy_students VALUES(1,'Synthetic one','one@example.invalid'),(2,'Synthetic two','two@example.invalid');
 CREATE TABLE academy_course_enrollments(academy_student_id bigint,course_key text,cohort text,status text);
 INSERT INTO academy_course_enrollments VALUES(1,'online_tree_planting','test','active'),(2,'online_tree_planting','test','completed');
 CREATE TABLE academy_portal_accounts(issuer text,subject text,academy_student_id bigint);
 INSERT INTO academy_portal_accounts VALUES('test','${subject}',1),('test','${other}',2);
 CREATE TABLE photo_uploads_review(id bigserial PRIMARY KEY,academy_student_id bigint,course_key text,lesson_key text,academy_cohort text,category text,upload_context text,upload_type text,caption text,consent_given boolean,public_gallery_status text,is_visible_in_gallery boolean,review_status varchar(40),verification_status text,points_awarded int,file_type text,mime_type text,original_file_name text,original_file_size_bytes bigint,uploader_name text,uploader_email text,student_confirmed_at timestamptz,created_at_utc timestamptz DEFAULT now(),reviewed_by text,reviewed_at_utc timestamptz,approved_at timestamptz,rejected_reason text);
 CREATE TABLE academy_point_events(id bigserial PRIMARY KEY,academy_student_id bigint,event_key text,event_label text,points int,source_table text,source_id bigint,metadata jsonb);`);
 const sql=await readFile(new URL('../docs/sql/030_academy_secure_submissions.sql',import.meta.url),'utf8');await db.exec(sql);await db.exec(sql);
 const client={query:(...args)=>db.query(...args),release(){}};
 const pool={query:client.query,async connect(){return client;}};
 const app=express();app.use(express.json({verify(req,res,b){req.rawBody=b.toString();}}));app.use('/api/academy-portal',createAcademyPortalRouter(pool,env));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 async function call(action,fields={},sign=true){
  const path='/api/academy-portal/'+action,timestamp=String(Date.now()),body=JSON.stringify({issuer:'test',subject,...fields});
  const signature=createHmac('sha256',env.ACADEMY_PORTAL_SECRET).update(`${timestamp}\nPOST\n${path}\n${body}`).digest('hex');
  const r=await fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{'Content-Type':'application/json','X-Academy-Timestamp':timestamp,'X-Academy-Signature':sign?signature:'0'.repeat(64)},body});return {status:r.status,...await r.json()};
 }
 return {db,pool,client,call,async close(){await new Promise(r=>server.close(r));await db.close();}};
}
const body=()=>({request_id,lesson_key:lesson,reflection:'My private observation',file,publish:false,publicConsent:false});
test('signed verified-link boundary, enrolment and assessed-key denials cannot create review or points',async()=>{
 const p=await fixture();try{
  assert.equal((await p.call('lesson-submit',body(),false)).status,401);
  assert.equal((await p.call('lesson-submit',{...body(),subject:'33333333-3333-4333-8333-333333333333'})).status,404);
  for(const key of ['composting','welcome','lesson_4_co2_increase','bad'])assert.equal((await p.call('lesson-submit',{...body(),lesson_key:key})).status,400);
  assert.equal((await p.call('lesson-submit',{...body(),subject:other})).status,400,'cross-account attachment');
  assert.equal((await p.call('lesson-submit',{...body(),publish:true})).status,400);
  await p.db.exec("UPDATE academy_course_enrollments SET status='inactive' WHERE academy_student_id=1");
  assert.equal((await p.call('lesson-submit',body())).status,403);
  assert.equal((await p.db.query('SELECT count(*)::int n FROM photo_uploads_review')).rows[0].n,0);
  assert.equal((await p.db.query('SELECT count(*)::int n FROM academy_point_events')).rows[0].n,0);
 }finally{await p.close();}
});
test('private submission, immutable replay, reviewer approval independent of consent, withdrawal and required intersection',async()=>{
 const p=await fixture();try{
  const first=await p.call('lesson-submit',{...body(),academy_student_id:2,course_key:'other',points:99,visibility:'public'});assert.equal(first.status,200,JSON.stringify(first));
  assert.equal((await p.call('lesson-submit',body())).id,first.id);
  assert.equal((await p.call('lesson-submit',{...body(),reflection:'changed'})).status,409);
  assert.equal((await p.call('lesson-submit',{...body(),request_id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'})).status,409,'same file cannot be republished in another review');
  let row=(await p.db.query('SELECT * FROM photo_uploads_review')).rows[0];assert.equal(row.academy_student_id,1);assert.equal(row.public_gallery_status,'private');assert.equal(row.points_awarded,0);
  assert.equal((await p.call('lesson-progress')).lessons.find(x=>x.lesson_key===lesson).status,'pending');
  assert.equal((await p.call('lesson-file',{subject:other,review_id:first.id})).status,404);
  const otherHistory=await p.call('lesson-progress',{subject:other,academy_student_id:1});
  assert.ok(otherHistory.lessons.every(x=>x.submissions.length===0));
  assert.equal((await p.call('lesson-visibility',{subject:other,review_id:first.id,publish:false})).status,404);
  assert.equal((await p.call('public-lesson-file',{review_id:first.id})).status,404);
  assert.equal((await p.call('lesson-file',{review_id:first.id})).private_file_key,file.key);
  await reviewSecureSubmission(p.pool,first.id,'approve',{publish:true});
  await reviewSecureSubmission(p.pool,first.id,'approve',{publish:true});
  row=(await p.db.query('SELECT * FROM photo_uploads_review')).rows[0];assert.equal(row.public_gallery_status,'private','reviewer cannot invent consent');assert.equal(row.points_awarded,1);
  assert.equal((await p.db.query('SELECT id FROM photo_uploads_review WHERE '+securePublicCondition)).rows.length,0,'gallery cannot expose private secure work');
  assert.equal((await p.db.query('SELECT count(*)::int n FROM academy_point_events')).rows[0].n,1);
  const eventId=(await p.db.query('SELECT id FROM academy_point_events')).rows[0].id;
  await reviewSecureSubmission(p.pool,first.id,'approve');assert.equal((await p.db.query('SELECT id FROM academy_point_events')).rows[0].id,eventId,'retry retains event identity');
  assert.equal((await p.call('lesson-visibility',{review_id:first.id,publish:true,publicConsent:true})).status,200);
  assert.equal((await p.call('public-lesson-file',{review_id:first.id})).status,404,'consent alone does not publish');
  await reviewSecureSubmission(p.pool,first.id,'approve',{publish:true});
  assert.equal((await p.call('public-lesson-file',{review_id:first.id})).status,200);
  assert.equal((await p.db.query('SELECT id FROM photo_uploads_review WHERE '+securePublicCondition)).rows.length,1,'consented and approved work is gallery-eligible');
  await p.call('lesson-visibility',{review_id:first.id,publish:false});assert.equal((await p.call('public-lesson-file',{review_id:first.id})).status,404);
  assert.equal((await p.db.query('SELECT points FROM academy_point_events')).rows[0].points,1,'withdrawal retains earned point');
  assert.equal((await p.db.query('SELECT id FROM photo_uploads_review WHERE '+securePublicCondition)).rows.length,0);
  assert.equal((await p.call('lesson-file',{review_id:first.id})).status,200);
  await p.call('lesson-visibility',{review_id:first.id,publish:true,publicConsent:true});
  assert.equal((await p.call('public-lesson-file',{review_id:first.id})).status,404,'renewed consent requires renewed review');
  await p.db.exec("INSERT INTO photo_uploads_review(academy_student_id,course_key,lesson_key,review_status,points_awarded) VALUES(1,'online_tree_planting','lesson_4_co2_increase','approved',8),(1,'online_tree_planting','onboarding','approved',2)");
  const progress=await p.call('lesson-progress');assert.equal(progress.required_count,8);assert.equal(progress.approved_required,1);
  await reviewSecureSubmission(p.pool,first.id,'hide');assert.equal((await p.db.query('SELECT points FROM academy_point_events')).rows[0].points,1);
  await reviewSecureSubmission(p.pool,first.id,'reject',{reason:'Please explain the signs.'});
  assert.equal((await p.call('lesson-progress')).lessons.find(x=>x.lesson_key===lesson).status,'rejected');
  assert.equal((await p.db.query('SELECT count(*)::int n FROM academy_point_events')).rows[0].n,0);
  assert.equal(await reviewSecureSubmission(p.pool,'999','approve'),null);
  assert.equal((await p.db.query("SELECT points_awarded FROM photo_uploads_review WHERE lesson_key='lesson_4_co2_increase'")).rows[0].points_awarded,8);
 }finally{await p.close();}
});
test('reviewer file bridge binds exact route/body and handles provider failures without raw errors',async()=>{
 const p=await fixture();try{
  const first=await p.call('lesson-submit',body());let calls=0;
  const result=await reviewerFile(p.pool,first.id,env,async(url,options)=>{
   calls++;assert.equal(url,'https://ketso-uploader.pages.dev/api/student/academy-file-service');assert.equal(options.redirect,'manual');
   const timestamp=options.headers['X-Academy-Timestamp'];
   assert.equal(options.headers['X-Academy-Signature'],createHmac('sha256',env.ACADEMY_PORTAL_SECRET).update(`${timestamp}\nPOST\n/api/student/academy-file-service\n${options.body}`).digest('hex'));
   assert.equal(JSON.parse(options.body).key,file.key);return new Response('synthetic',{headers:{'Content-Type':'image/png'}});
  });assert.equal(calls,1);assert.equal(result.bytes.toString(),'synthetic');
  await assert.rejects(reviewerFile(p.pool,'999',env,()=>{assert.fail();}),/not found/);
 }finally{await p.close();}
});
test('reviewer proxy requires Basic auth before forwarding private downloads',async()=>{
 let calls=0;
 const handler=createHandler({env:{AUTOMATION_DASHBOARD_USER:'test',AUTOMATION_DASHBOARD_PASSWORD:'secret',ADMIN_GALLERY_KEY:'fixture',KETSO_API_BASE_URL:'https://ptb-tree-map.onrender.com'},fetchImpl:async()=>{calls++;return new Response('bytes',{headers:{'Content-Type':'image/png'}});}});
 const event={httpMethod:'GET',path:'/.netlify/functions/ketso-admin/admin-review/uploads/1/file',headers:{}};
 assert.equal((await handler(event)).statusCode,401);assert.equal(calls,0);
 const r=await handler({...event,headers:{authorization:'Basic '+Buffer.from('test:secret').toString('base64')}});assert.equal(r.statusCode,200,JSON.stringify(r));assert.equal(r.isBase64Encoded,true);assert.equal(r.headers['Cache-Control'],'no-store');
});
test('legacy unsafe read/write boundaries exclude secure rows; public URL remains gated',async()=>{
 const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
 for(const name of ['academy-upload-review','academy-submit-upload']){
  const section=source.slice(source.indexOf(`"/api/${name}"`));assert.match(section.slice(0,section.indexOf('\n});')),/WHERE id = \$1 AND portal_submission_id IS NULL/);
 }
 const gallery=await readFile(new URL('../api/getPhotoReviewGallery.js',import.meta.url),'utf8');assert.match(gallery,/conditions.push\(securePublicCondition\)/);
 const row=publicSecureUpload({id:'3',secure_submission:true,has_private_file:true});assert.equal(row.original_file_url,'https://ketso-uploader.pages.dev/api/student/academy-public-file/3');
});

test('safe diagnostics identify point permission failures and rollback review/points together',async()=>{
 const p=await fixture();try{
  const first=await p.call('lesson-submit',body());const logs=[];
  const denied=Object.assign(new Error('private reflection and database detail'),{code:'42501',detail:'student content',query:'sensitive SQL',parameters:['secret'],constraint:'private-name'});
  const pool={async connect(){return {release(){},async query(sql,values){
   if(sql.startsWith('INSERT INTO academy_point_events'))throw denied;
   return p.client.query(sql,values);
  }};}};
  await assert.rejects(reviewSecureSubmission(pool,first.id,'approve',{reason:'private feedback',logger:{warn(...args){logs.push(args);}}}),error=>error===denied);
  assert.deepEqual(logs,[['academy_secure_review_failed',{action:'approve',stage:'insert_point_event',sqlstate:'42501',rollback:'succeeded'}]]);
  const row=(await p.db.query('SELECT review_status,points_awarded,public_gallery_status FROM photo_uploads_review WHERE id=$1',[first.id])).rows[0];
  assert.deepEqual(row,{review_status:'pending',points_awarded:0,public_gallery_status:'private'});
  await p.db.exec(await readFile(new URL('../docs/sql/academy_secure_review_inspect.sql',import.meta.url),'utf8'));
  assert.equal((await p.db.query('SELECT count(*)::int n FROM academy_point_events')).rows[0].n,0);
  await reviewSecureSubmission(p.pool,first.id,'approve',{logger:{warn(){assert.fail('success must not log');}}});
  await reviewSecureSubmission(p.pool,first.id,'approve');
  assert.equal((await p.db.query('SELECT count(*)::int n FROM academy_point_events')).rows[0].n,1);
 }finally{await p.close();}
});
test('connection and rollback failures log only safe fields and preserve the original error',async()=>{
 const logs=[],error=Object.assign(new Error('password=private'),{code:'a secret code'}),logger={warn(...args){logs.push(args);}};
 await assert.rejects(reviewSecureSubmission({async connect(){throw error;}},'private-id','approve',{logger}),e=>e===error);
 assert.deepEqual(logs.pop(),['academy_secure_review_failed',{action:'approve',stage:'connect',sqlstate:'unknown',rollback:'not_started'}]);
 let released=false;
 const pool={async connect(){return {async query(sql){if(sql==='BEGIN')return {};throw error;},release(){released=true;}};}};
 await assert.rejects(reviewSecureSubmission(pool,'private-id','reject',{logger}),e=>e===error);
 assert.deepEqual(logs.pop(),['academy_secure_review_failed',{action:'reject',stage:'lock_review',sqlstate:'unknown',rollback:'failed'}]);assert.equal(released,true);
 await assert.rejects(reviewSecureSubmission(pool,'private-id','hide',{logger:{warn(){throw Error('logger failure');}}}),e=>e===error);
});

test('public gallery allowlist drops contact, credentials, filenames and reviewer metadata for secure and legacy rows',async()=>{
 const {createPhotoReviewGalleryHandler}=await import('../api/getPhotoReviewGallery.js');
 const privateFields={uploader_email:'hidden@example.invalid',portal_subject:subject,private_file_key:file.key,original_file_name:'hidden@example.invalid.png',reviewed_by:'private reviewer',uploaded_by:'internal',staff_id:'internal',future_secret:'secret'};
 for(const secure_submission of [true,false]){
  const row={...privateFields,id:'17',secure_submission,has_private_file:true,uploader_name:'Consented name',caption:'Voluntary reflection',academy_student_id:'1',original_file_url:'https://example.invalid/legacy.png'};
  let sql,headers={};const handler=createPhotoReviewGalleryHandler({dbPool:{async query(q){sql=q;return {rows:[row]};}}});
  const res={set(k,v){headers[k]=v;},status(){return this;},json(body){this.body=body;return this;}};
  await handler({method:'GET',query:{student_uploads:'1',search:'hidden@example.invalid'}},res);
  const photo=res.body.photos[0];for(const key of Object.keys(privateFields))assert.equal(photo[key],undefined,key);
  assert.equal(photo.uploader_name,'Consented name');assert.equal(photo.academy_student_id,'1');assert.equal(photo.caption,'Voluntary reflection');
  assert.equal(headers['Cache-Control'],'no-store');assert.doesNotMatch(sql,/uploader_email ILIKE/);
  assert.equal(photo.original_file_url,secure_submission?'https://ketso-uploader.pages.dev/api/student/academy-public-file/17':'https://example.invalid/legacy.png');
 }
});

test('legacy contact search requires existing reviewer authentication before any query',async()=>{
 const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
 const start=source.indexOf('app.get("/api/academy-student-search"');
 const route=source.slice(start,source.indexOf('\n});',start)+4);let handler,queries=0;
 const pool={async query(){queries++;return {rows:[{id:1,email:'operator-only@example.invalid'}]};}};
 const app={get(path,fn){handler=fn;}};
 const requireAdmin=(req,res)=>{if(req.headers['x-admin-key']!=='synthetic'){res.status(401).json({ok:false});return false;}return true;};
 Function('app','pool','requireAdmin',route)(app,pool,requireAdmin);
 const res={set(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await handler({headers:{},query:{q:'Synthetic'}},res);assert.equal(res.code,401);assert.equal(queries,0);
 await handler({headers:{'x-admin-key':'synthetic'},query:{q:'Synthetic'}},res);assert.equal(queries,1);assert.equal(res.body.students[0].email,'operator-only@example.invalid');
});

test('public gallery filters legacy unknown consent and secure private/withdrawn work in PostgreSQL',async()=>{
 const p=await fixture();try{
  const {createPhotoReviewGalleryHandler}=await import('../api/getPhotoReviewGallery.js');
  await p.db.exec("INSERT INTO photo_uploads_review(academy_student_id,verification_status,public_gallery_status,consent_given) VALUES(1,'approved','public',NULL),(1,'approved','public',false),(1,'approved','public',true)");
  const first=await p.call('lesson-submit',body());
  const handler=createPhotoReviewGalleryHandler({dbPool:{async query(sql,values){const where=sql.slice(sql.indexOf('WHERE '),sql.indexOf('ORDER BY'));return p.db.query('SELECT id FROM photo_uploads_review '+where,values);}}});
  async function gallery(){const res={set(){},status(){return this;},json(body){this.body=body;}};await handler({method:'GET',query:{student_uploads:'1'}},res);return res.body.photos;}
  assert.equal((await gallery()).length,1);
  await p.call('lesson-visibility',{review_id:first.id,publish:true,publicConsent:true});await reviewSecureSubmission(p.pool,first.id,'approve',{publish:true});assert.equal((await gallery()).length,2);
  await p.call('lesson-visibility',{review_id:first.id,publish:false});assert.equal((await gallery()).length,1);
  assert.equal((await p.db.query('SELECT points FROM academy_point_events')).rows[0].points,1);
 }finally{await p.close();}
});
