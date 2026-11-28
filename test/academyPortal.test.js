import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHmac} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import express from 'express';
import {verifyPortalRequest,createAcademyPortalRouter} from '../api/academyPortal.js';
const secret='synthetic-test-key-not-a-real-secret-000000';
test('portal authentication binds exact bytes, route, method, issuer and freshness',()=>{
 const env={ACADEMY_PORTAL_ENABLED:'true',ACADEMY_PORTAL_SECRET:secret,ACADEMY_PORTAL_ISSUER:'synthetic'};
 const rawBody=JSON.stringify({issuer:'synthetic',subject:'11111111-1111-4111-8111-111111111111'}),timestamp=String(Date.now());
 const req={method:'POST',originalUrl:'/api/academy-portal/register',rawBody,body:JSON.parse(rawBody)};
 const signature=createHmac('sha256',secret).update(`${timestamp}\nPOST\n${req.originalUrl}\n${rawBody}`).digest('hex');
 req.get=k=>k==='X-Academy-Timestamp'?timestamp:signature;
 assert.equal(verifyPortalRequest(req,env).issuer,'synthetic');
 for(const change of [{rawBody:rawBody+' '},{method:'GET'},{originalUrl:'/api/academy-portal/profile'}])assert.throws(()=>verifyPortalRequest({...req,...change},env),/authentication/);
 assert.throws(()=>verifyPortalRequest(req,env,()=>Number(timestamp)+61000),/authentication/);
 assert.throws(()=>verifyPortalRequest(req,{...env,ACADEMY_PORTAL_ENABLED:'false'}),/unavailable/);
});
test('synthetic PostgreSQL: migration, multi-course registration, replay, secure linking and CRM reuse',async()=>{
 const db=new PGlite();
 try{
 await db.exec(`CREATE TABLE academy_students(id serial PRIMARY KEY,zoho_contact_id text UNIQUE,ketso_student_id integer,full_name text,first_name text,last_name text,email text,whatsapp text,academy_batch text,cohort text,track text,primary_stream text,status text,onboarding_status text,upload_token text,created_at_utc timestamptz,updated_at_utc timestamptz);
 CREATE TABLE academy_course_enrollments(id bigserial PRIMARY KEY,academy_student_id bigint REFERENCES academy_students(id),course_key text,cohort text,status text,enrollment_token text UNIQUE,enrolled_at timestamptz DEFAULT now());
 CREATE UNIQUE INDEX enrollment_identity ON academy_course_enrollments(academy_student_id,course_key,COALESCE(cohort,''));`);
 for(const name of ['023_donor_investor_enrollment_function.sql','027_academy_portal.sql','028_academy_portal_crm_bridge.sql'])await db.exec(await readFile(new URL('../docs/sql/'+name,import.meta.url),'utf8'));
 const fields=['synthetic','11111111-1111-4111-8111-111111111111','learner@example.invalid','Synthetic Learner',['online_tree_planting','arboriculture_1'],null,false,null,'11111111-1111-4111-8111-111111111112','hash1'];
 const call=v=>db.query('SELECT register_academy_portal($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result',v);
 const first=(await call(fields)).rows[0].result;
 assert.equal(first.enrolments.length,2);
 assert.deepEqual((await call(fields)).rows[0].result,first);
 assert.equal((await db.query('SELECT count(*)::int n FROM academy_students')).rows[0].n,1);
 await assert.rejects(call([...fields.slice(0,9),'different-hash']),/Idempotency conflict/);
 await db.query("UPDATE academy_course_enrollments SET status='completed' WHERE course_key='arboriculture_1'");
 await call([...fields.slice(0,8),'11111111-1111-4111-8111-111111111113','hash2']);
 assert.equal((await db.query("SELECT status FROM academy_course_enrollments WHERE course_key='arboriculture_1'")).rows[0].status,'completed');
 await db.query("SELECT * FROM process_academy_student_from_crm('synthetic-zoho',NULL,NULL,'Synthetic Learner','learner@example.invalid')");
 assert.equal((await db.query('SELECT count(*)::int n FROM academy_students')).rows[0].n,1);
 await db.query("INSERT INTO academy_students(full_name,email,upload_token) VALUES('Existing Synthetic','existing@example.invalid','personal-proof')");
 const existing=[...fields];existing[1]='22222222-2222-4222-8222-222222222222';existing[2]='existing@example.invalid';existing[8]='22222222-2222-4222-8222-222222222223';
 await assert.rejects(call(existing),/Personal course token/);
 existing[5]='personal-proof';await call(existing);
 const attacker=[...existing];attacker[1]='33333333-3333-4333-8333-333333333333';attacker[8]='33333333-3333-4333-8333-333333333334';
 await assert.rejects(call(attacker),/unique constraint/);
 assert.equal((await db.query('SELECT count(*)::int n FROM academy_portal_accounts')).rows[0].n,2);
 await db.exec('CREATE TABLE photo_uploads_review(academy_student_id bigint,course_key text,lesson_key text,points_awarded int,review_status text)');
 const app=express();app.use(express.json({verify(req,_res,b){req.rawBody=b.toString();}}));
 app.use('/api/academy-portal',createAcademyPortalRouter({async connect(){return {query:(...args)=>db.query(...args),release(){}};}},{ACADEMY_PORTAL_ENABLED:'true',ACADEMY_PORTAL_SECRET:secret,ACADEMY_PORTAL_ISSUER:'synthetic'}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const api=async(action,fields={})=>{const body=JSON.stringify({issuer:'synthetic',subject:fields.subject||'11111111-1111-4111-8111-111111111111',...fields}),timestamp=String(Date.now()),path='/api/academy-portal/'+action;return fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{'Content-Type':'application/json','X-Academy-Timestamp':timestamp,'X-Academy-Signature':createHmac('sha256',secret).update(`${timestamp}\nPOST\n${path}\n${body}`).digest('hex')},body});};
 try{
  assert.equal((await api('profile',{subject:'99999999-9999-4999-8999-999999999999'})).status,404);
  assert.equal((await api('public-photo',{student_id:first.student_id})).status,404);
  assert.deepEqual(await (await api('public-profile',{student_id:first.student_id})).json(),{managed:true,visible:false});
  assert.equal((await api('profile-update',{name:'Central name',consent:true,revision:0,photo_key:'portrait/11111111-1111-4111-8111-111111111111/11111111-1111-4111-8111-111111111115.jpg'})).status,200);
  const publicData=await (await api('public-profiles',{course:'arboriculture_1'})).json();assert.equal(publicData.students[0].full_name,'Central name');assert.deepEqual(Object.keys(publicData.students[0]).sort(),['full_name','id']);
  assert.equal((await api('public-photo',{student_id:first.student_id})).status,200);
  assert.equal((await api('profile-update',{name:'Stale name',consent:true,revision:0})).status,409);
  assert.equal((await api('profile-update',{name:'Central name',consent:false,revision:1})).status,200);
  assert.equal((await api('public-photo',{student_id:first.student_id})).status,404);
  assert.deepEqual(await (await api('public-profile',{student_id:first.student_id})).json(),{managed:true,visible:false});
  assert.equal((await (await api('public-profiles',{course:'arboriculture_1'})).json()).students.length,0);
 }finally{await new Promise(resolve=>server.close(resolve));}

 }finally{await db.close();}
});
