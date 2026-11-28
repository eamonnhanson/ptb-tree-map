// Explicit opt-in: only the named disposable Docker container, never a database URL.
import {spawn,execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const container='ketso-portal-concurrency';
const config=JSON.parse(execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
assert.equal(config.HostConfig.NetworkMode,'none','Test container must have no network');
assert.ok(['postgres:17','postgres:16.16'].includes(config.Config.Image),'Use an approved isolated PostgreSQL test image');
const args=['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','ketso_synthetic'];
function sql(text){return new Promise((resolve,reject)=>{const p=spawn('docker',args),out=[],err=[];p.stdout.on('data',c=>out.push(c));p.stderr.on('data',c=>err.push(c));p.on('error',reject);p.on('close',code=>code?reject(Error(Buffer.concat(err).toString())):resolve(Buffer.concat(out).toString().trim()));p.stdin.end("SET statement_timeout='20s';\n"+text);});}
assert.equal(await sql('SELECT current_database()'),'ketso_synthetic');
assert.equal(await sql("SELECT count(*) FROM pg_tables WHERE schemaname='public'"),'0','Use a fresh disposable container');
await sql(`CREATE TABLE academy_students(id serial PRIMARY KEY,zoho_contact_id text UNIQUE,ketso_student_id integer,full_name text,first_name text,last_name text,email text,whatsapp text,academy_batch text,cohort text,track text,primary_stream text,status text,onboarding_status text,upload_token text,created_at_utc timestamptz,updated_at_utc timestamptz);
CREATE TABLE academy_course_enrollments(id bigserial PRIMARY KEY,academy_student_id bigint NOT NULL REFERENCES academy_students(id),course_key text NOT NULL CHECK(course_key IN ('online_tree_planting','arboriculture_1','donor_investor_funding')),cohort text,status text NOT NULL CHECK(status IN ('invited','active','completed','withdrawn')),enrollment_token text UNIQUE,enrolled_at timestamptz DEFAULT now(),completed_at timestamptz);
CREATE UNIQUE INDEX academy_course_enrollments_identity_idx ON academy_course_enrollments(academy_student_id,course_key,COALESCE(cohort,''::text));
CREATE INDEX academy_course_enrollments_student_idx ON academy_course_enrollments(academy_student_id);
CREATE INDEX academy_course_enrollments_token_idx ON academy_course_enrollments(enrollment_token);
CREATE TABLE academy_point_events(id serial PRIMARY KEY,academy_student_id bigint,points int,metadata jsonb);
INSERT INTO academy_students(id,full_name,email,cohort,upload_token) SELECT g,'Synthetic '||g,'student'||g||'@example.invalid','cohort-'||(g%3),'legacy-'||g FROM generate_series(1,660) g;
SELECT setval('academy_students_id_seq',2000);
INSERT INTO academy_course_enrollments(academy_student_id,course_key,cohort,status,enrollment_token,completed_at) SELECT g,CASE WHEN g<=10 THEN 'donor_investor_funding' WHEN g%2=0 THEN 'arboriculture_1' ELSE 'online_tree_planting' END,CASE WHEN g%3=0 THEN NULL WHEN g%3=1 THEN '' ELSE 'cohort-'||(g%3) END,(ARRAY['active','invited','withdrawn','completed'])[1+g%4],CASE WHEN g%23=0 THEN NULL ELSE 'token-'||g END,CASE WHEN g%4=3 THEN '2025-01-01'::timestamptz ELSE NULL END FROM generate_series(1,660) g;
INSERT INTO academy_point_events(academy_student_id,points,metadata) SELECT g,g%100,jsonb_build_object('historical',true) FROM generate_series(1,660) g;`);
const snapshot=()=>sql("SELECT md5(jsonb_agg(to_jsonb(e) ORDER BY id)::text) FROM academy_course_enrollments e WHERE academy_student_id<=660; SELECT md5(jsonb_agg(to_jsonb(p) ORDER BY id)::text) FROM academy_point_events p; SELECT md5(jsonb_agg(to_jsonb(s) ORDER BY id)::text) FROM academy_students s WHERE id<=660; SELECT indexname||':'||indexdef FROM pg_indexes WHERE tablename='academy_course_enrollments' ORDER BY indexname;");
const before=await snapshot();
const old=readFileSync(new URL('../docs/sql/023_donor_investor_enrollment_function.sql',import.meta.url),'utf8').replace("'arboriculture_1',\n    'donor_investor_funding'","'arboriculture_1'");
await sql(old);
await assert.rejects(sql("SELECT enroll_academy_student(1,'donor_investor_funding',NULL,NULL,'active')"),/Unknown academy course/);
for(const file of ['027_academy_portal.sql','028_academy_portal_crm_bridge.sql','029_academy_enrollment_concurrency.sql'])await sql(readFileSync(new URL('../docs/sql/'+file,import.meta.url),'utf8'));
assert.equal(await snapshot(),before,'Migrations must not change any historical row, points or index');
await sql("SELECT enroll_academy_student(academy_student_id,course_key,cohort,'replacement-not-allowed','active') FROM academy_course_enrollments WHERE academy_student_id<=660");
assert.equal(await snapshot(),before,'Retries preserve all 660 historical enrolments and points');
await sql("INSERT INTO academy_students(id,full_name,email,cohort,upload_token) SELECT g,'Race learner','race'||g||'@example.invalid','Genuine cohort','proof-'||g FROM generate_series(1001,1006) g;");
const race=async(statement,n=16)=>{
 const results=await Promise.all(Array.from({length:n},()=>sql('BEGIN; SELECT pg_backend_pid(); SELECT to_jsonb(e) FROM '+statement+' e; SELECT pg_sleep(0.03); COMMIT;')));
 const pids=results.map(r=>r.split('\n')[0]);assert.equal(new Set(pids).size,n,'Must use distinct PostgreSQL connections');
 return results.map(r=>JSON.parse(r.split('\n')[1]));
};
let rows=await race("enroll_academy_student(1001,'donor_investor_funding','2027',NULL,'active')");assert.equal(new Set(rows.map(r=>r.id)).size,1);assert.equal(new Set(rows.map(r=>r.enrollment_token)).size,1);
const cohorts=await Promise.all(['2028','2029'].map(c=>race(`enroll_academy_student(1001,'donor_investor_funding','${c}',NULL,'invited')`,8)));assert.notEqual(cohorts[0][0].id,cohorts[1][0].id);
const nulls=await Promise.all([race("enroll_academy_student(1002,'arboriculture_1',NULL,NULL,'active')",8),race("enroll_academy_student(1002,'arboriculture_1','',NULL,'active')",8)]);assert.equal(new Set(nulls.flat().map(r=>r.id)).size,1);
await assert.rejects(sql("SELECT enroll_academy_student(1003,'online_tree_planting',NULL,'token-1','active')"),/duplicate key/);
assert.equal(await sql('SELECT count(*) FROM academy_course_enrollments WHERE academy_student_id=1003'),'0');
// Wait for an actual open writer transaction, not an arbitrary client scheduling delay.
async function directRace(student,commit){
 const writer=sql(`SET application_name='ketso_direct_writer'; BEGIN; INSERT INTO academy_course_enrollments(academy_student_id,course_key,cohort,status,enrollment_token) VALUES(${student},'donor_investor_funding','direct','completed','direct-${student}'); SELECT pg_sleep(2); ${commit?'COMMIT':'ROLLBACK'};`);
 for(let n=0;n<40;n++){if(await sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='ketso_direct_writer' AND wait_event='PgSleep'")==='1')break;if(n===39)throw Error('Writer barrier not reached');}
 const readers=await race(`enroll_academy_student(${student},'donor_investor_funding','direct',NULL,'active')`,8);await writer;
 assert.equal(new Set(readers.map(r=>r.id)).size,1);assert.equal(readers[0].status,commit?'completed':'active');
}
await directRace(1004,true);await directRace(1005,false);
const portal="register_academy_portal('synthetic','11111111-1111-4111-8111-111111111111','race1006@example.invalid','Race learner',ARRAY['online_tree_planting','arboriculture_1','donor_investor_funding'],'proof-1006',false,NULL,'22222222-2222-4222-8222-222222222222','stable-hash')";
const portalResults=await Promise.all(Array.from({length:12},()=>sql('BEGIN; SELECT pg_backend_pid(); SELECT '+portal+'; COMMIT;')));
assert.equal(new Set(portalResults.map(r=>r.split('\n')[0])).size,12);
assert.equal(new Set(portalResults.map(r=>r.split('\n')[1])).size,1);
assert.equal(await sql('SELECT count(*) FROM academy_course_enrollments WHERE academy_student_id=1006'),'3');
assert.equal(await sql("SELECT count(*) FROM academy_course_enrollments WHERE academy_student_id=1006 AND cohort='Genuine cohort'"),'3');
assert.equal(await snapshot(),before);
// Verify the exact generated grants against an otherwise unprivileged synthetic role.
await sql(`CREATE ROLE web_ro NOLOGIN;
 CREATE TABLE photo_uploads_review(academy_student_id bigint,course_key text,lesson_key text,points_awarded int,review_status text);
 REVOKE EXECUTE ON FUNCTION register_academy_portal(text,text,text,text,text[],text,boolean,text,uuid,text,text) FROM PUBLIC;
 REVOKE EXECUTE ON FUNCTION enroll_academy_student(bigint,text,text,text,text) FROM PUBLIC;`);
const accessSQL=readFileSync(new URL('../docs/sql/academy_portal_web_ro_access.sql',import.meta.url),'utf8');
const missing=(await sql(accessSQL)).split('\n').map(line=>line.split('|').at(-1)).filter(line=>line.startsWith('GRANT '));
assert.ok(missing.length>0);await sql('BEGIN;'+missing.join('\n')+'COMMIT;');
assert.equal((await sql(accessSQL)).split('\n').filter(line=>line.split('|').at(-1).startsWith('GRANT ')).length,0);
await sql(`SET ROLE web_ro;
 SELECT register_academy_portal('synthetic','33333333-3333-4333-8333-333333333333','role-test@example.invalid','Role Test',ARRAY['donor_investor_funding'],NULL,false,NULL,'44444444-4444-4444-8444-444444444444','role-hash');
 UPDATE academy_portal_accounts SET public_profile=true,photo_key='synthetic-key',revision=revision+1 WHERE subject='33333333-3333-4333-8333-333333333333';
 UPDATE academy_students SET full_name='Updated Synthetic',updated_at_utc=now() WHERE email='role-test@example.invalid';
 SELECT enroll_academy_student(1001,'donor_investor_funding','2027',NULL,'active');
 SELECT academy_student_id,course_key,lesson_key,points_awarded,review_status FROM photo_uploads_review;`);
for(const forbidden of [
 'DELETE FROM academy_students WHERE id=1001',
 "UPDATE academy_students SET email='changed@example.invalid' WHERE id=1001",
 "UPDATE academy_course_enrollments SET status='withdrawn' WHERE academy_student_id=1001",
 'INSERT INTO academy_point_events(academy_student_id,points) VALUES(1001,100)',
 "SELECT setval('academy_students_id_seq',9000)",
 'CREATE TABLE public.forbidden_table(id int)'
])await assert.rejects(sql('SET ROLE web_ro;'+forbidden),/permission denied/);
assert.equal(await snapshot(),before);
console.log('PASS minimal web_ro grants: registration, profile writes and row locking allowed; email/status rewrites, deletion, point writes, sequence reset and schema creation denied.');
console.log('PASS PostgreSQL '+await sql('SHOW server_version')+': 16-connection identical enrolment; two real cohorts; NULL/empty identity; token collision; committed/rolled-back direct writers; 12-connection portal replay; all 660 historical rows, points and five indexes unchanged.');
