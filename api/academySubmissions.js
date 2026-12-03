import { createHash, createHmac } from 'node:crypto';
import { ACADEMY_COURSES } from './academyCourses.js';
const fail=(status,message)=>Object.assign(new Error(message),{status});
const course='online_tree_planting', required=ACADEMY_COURSES[course].requiredLessons;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const visible="consent_given=true AND review_status='approved' AND verification_status='approved' AND public_gallery_status='public'";
export const securePublicCondition=`(portal_submission_id IS NULL OR (${visible}))`;
export function publicSecureUpload(row){
 // Deliberate public contract: future database columns cannot become public implicitly.
 const fields=['id','category','linked_entity_type','linked_entity_name','cropped_file_url','original_file_url','mime_type','duration_seconds','review_status','verification_status','public_gallery_status','upload_context','academy_student_id','academy_track','academy_cohort','course_key','lesson_key','submission_section','uploader_name','staff_category','selected_category','staff_name','file_type','caption','ai_description','created_at_utc'];
 const projected=Object.fromEntries(fields.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
 if(!row.secure_submission)return projected;
 const url=row.has_private_file?`https://ketso-uploader.pages.dev/api/student/academy-public-file/${row.id}`:null;
 return {...projected,cropped_file_url:url,original_file_url:url};
}
export async function lessonAccess(client,a,lesson){
 if(!required.includes(lesson))throw fail(400,'Choose an assessed Online Agroforestry lesson.');
 const r=await client.query("SELECT cohort FROM academy_course_enrollments WHERE academy_student_id=$1 AND course_key=$2 AND status IN ('active','completed') LIMIT 1",[a.academy_student_id,course]);
 if(!r.rows.length)throw fail(403,'Active or completed course enrolment is required.');
 return r.rows[0];
}
export async function secureSubmissionAction(client,b,a,action){
 if(action==='lesson-access'){await lessonAccess(client,a,b.lesson_key);return {ok:true};}
 if(action==='lesson-submit'){
  const enrollment=await lessonAccess(client,a,b.lesson_key);
  if(!uuid.test(b.request_id||'')||typeof b.reflection!=='string'||b.reflection.length>10000||typeof b.publish!=='boolean'||(b.publish&&b.publicConsent!==true))throw fail(400,'Invalid submission or publication consent.');
  const file=b.file;
  if(file && (!file.key?.startsWith(`academy/${b.subject}/`)||!uuid.test(file.key.slice(`academy/${b.subject}/`.length))||!['image/jpeg','image/png','application/pdf','text/plain'].includes(file.type)||!Number.isInteger(file.size)||file.size<1||file.size>2*1024*1024||typeof file.name!=='string'||file.name.length>180))throw fail(400,'Invalid private attachment.');
  if(!b.reflection.trim()&&!file)throw fail(400,'Add a reflection or a file.');
  const hash=createHash('sha256').update(JSON.stringify([b.lesson_key,b.reflection.trim(),file||null,b.publish])).digest('hex');
  await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('lesson-submit:'||$1||':'||$2||':'||$3,0))",[b.issuer,b.subject,b.request_id]);
  const prior=await client.query('SELECT id::text,portal_body_hash FROM photo_uploads_review WHERE portal_issuer=$1 AND portal_subject=$2 AND portal_submission_id=$3',[b.issuer,b.subject,b.request_id]);
  if(prior.rows.length){if(prior.rows[0].portal_body_hash!==hash)throw fail(409,'This submission ID has different content. Refresh before submitting new work.');await client.query('COMMIT');return {ok:true,id:prior.rows[0].id};}
  const r=await client.query(`INSERT INTO photo_uploads_review
   (portal_issuer,portal_subject,portal_submission_id,portal_body_hash,private_file_key,
    academy_student_id,course_key,lesson_key,academy_cohort,category,upload_context,upload_type,
    caption,consent_given,public_gallery_status,is_visible_in_gallery,review_status,verification_status,
    points_awarded,file_type,mime_type,original_file_name,original_file_size_bytes,uploader_name,uploader_email,student_confirmed_at)
   SELECT $1,$2,$3,$4,$5,s.id,$6,$7,$8,'academy_upload','academy_secure','lesson_evidence',
    $9,$10,'private',false,'pending','submitted_for_review',0,$11,$12,$13,$14,s.full_name,s.email,now()
   FROM academy_students s WHERE s.id=$15 RETURNING id::text`,
   [b.issuer,b.subject,b.request_id,hash,file?.key||null,course,b.lesson_key,enrollment.cohort,b.reflection.trim(),b.publish,file?.type.startsWith('image/')?'image':file?'document':'text',file?.type||null,file?.name||null,file?.size||null,a.academy_student_id]);
  await client.query('COMMIT');return {ok:true,id:r.rows[0].id};
 }
 if(action==='lesson-progress'){
  const rows=await client.query(`SELECT id::text,lesson_key,review_status,verification_status,points_awarded,caption,
   rejected_reason,consent_given,public_gallery_status,portal_submission_id::text,
   (private_file_key IS NOT NULL) AS has_private_file,original_file_name
   FROM photo_uploads_review WHERE academy_student_id=$1 AND COALESCE(course_key,'online_tree_planting')=$2 ORDER BY created_at_utc DESC NULLS LAST,id DESC`,[a.academy_student_id,course]);
  const lessons=required.map(key=>{const submissions=rows.rows.filter(x=>x.lesson_key===key);return {lesson_key:key,status:submissions.some(x=>x.review_status==='approved')?'approved':submissions.some(x=>['pending','submitted_for_review'].includes(x.review_status)||x.verification_status==='submitted_for_review')?'pending':submissions.some(x=>x.review_status==='rejected')?'rejected':'not_submitted',submissions};});
  return {ok:true,course_key:course,required_count:required.length,approved_required:lessons.filter(x=>x.status==='approved').length,lessons};
 }
 if(action==='lesson-visibility'){
  if(typeof b.publish!=='boolean'||(b.publish&&b.publicConsent!==true))throw fail(400,'Confirm publication consent.');
  // Approval and points remain independent from withdrawal. Republishing requires reviewer approval.
  const r=await client.query(`UPDATE photo_uploads_review SET consent_given=$1,public_gallery_status='private',is_visible_in_gallery=false
   WHERE id=$2 AND academy_student_id=$3 AND portal_submission_id IS NOT NULL RETURNING id::text`,[b.publish,b.review_id,a.academy_student_id]);
  if(!r.rows.length)throw fail(404,'Submission not found.');return {ok:true};
 }
 if(action==='lesson-file'){
  const r=await client.query('SELECT private_file_key,original_file_name,mime_type FROM photo_uploads_review WHERE id=$1 AND academy_student_id=$2 AND portal_submission_id IS NOT NULL',[b.review_id,a.academy_student_id]);
  if(!r.rows[0]?.private_file_key)throw fail(404,'File not found.');return {ok:true,...r.rows[0]};
 }
 throw fail(404,'Unknown lesson operation.');
}
export async function publicLessonFile(client,id){
 if(!/^[1-9]\d*$/.test(String(id)))throw fail(404,'File not found.');
 const r=await client.query(`SELECT private_file_key,original_file_name,mime_type FROM photo_uploads_review WHERE id=$1 AND portal_submission_id IS NOT NULL AND ${visible}`,[id]);
 if(!r.rows[0]?.private_file_key)throw fail(404,'File not found.');return {ok:true,...r.rows[0]};
}
// Runs behind the existing reviewer authentication; new secure rows use the same event identity.
export async function reviewSecureSubmission(pool,id,action,{publish=false,reason=null,logger=console}={}){
 let client,stage='connect';
 try{
  client=await pool.connect();
  stage='begin';
  await client.query('BEGIN');
  stage='lock_review';
  const r=await client.query('SELECT * FROM photo_uploads_review WHERE id=$1 FOR UPDATE',[id]);
  const row=r.rows[0];if(!row?.portal_submission_id){await client.query('ROLLBACK');return null;}
  const approved=action==='approve'||(action==='hide'&&row.review_status==='approved');
  const status=action==='hide'?row.review_status:action==='approve'?'approved':'rejected';
  const isPublic=action==='approve'&&publish&&row.consent_given===true;
  stage='update_review';
  // The CASE uses its own boolean: sharing $2 with a text literal conflicts with varchar status columns.
  await client.query(`UPDATE photo_uploads_review SET review_status=$2,verification_status=$3,public_gallery_status=$4,
   is_visible_in_gallery=$5,points_awarded=$6,reviewed_by='admin',reviewed_at_utc=now(),
   approved_at=CASE WHEN $8::boolean THEN COALESCE(approved_at,now()) ELSE approved_at END,rejected_reason=$7 WHERE id=$1`,
   [id,status,action==='hide'?row.verification_status:status,isPublic?'public':'private',isPublic,approved?1:0,reason,status==='approved']);
  // Serialize under the review row lock: retry updates the same event, never adds another.
  if(approved){
   const values=[row.academy_student_id,`approved_upload_${id}`,id,JSON.stringify({review_id:id,course_key:row.course_key,upload_context:'academy_secure'})];
   stage='update_point_event';
   await client.query("UPDATE academy_point_events SET points=1,metadata=$2::jsonb WHERE source_table='photo_uploads_review' AND source_id=$1",[id,values[3]]);
   stage='insert_point_event';
   await client.query(`INSERT INTO academy_point_events(academy_student_id,event_key,event_label,points,source_table,source_id,metadata)
    SELECT $1,$2,'Approved lesson submission',1,'photo_uploads_review',$3,$4::jsonb
    WHERE NOT EXISTS(SELECT 1 FROM academy_point_events WHERE source_table='photo_uploads_review' AND source_id=$3)`,values);
  }else {stage='delete_point_event';await client.query("DELETE FROM academy_point_events WHERE source_table='photo_uploads_review' AND source_id=$1",[id]);}
  stage='commit';
  await client.query('COMMIT');return {ok:true,upload:{id,review_status:status,points_awarded:approved?1:0,public_gallery_status:isPublic?'public':'private'}};
 }catch(e){
  // Fixed schema only: never serialize errors, messages, SQL, parameters, IDs or student content.
  let rollback='not_started';
  if(client){try{await client.query('ROLLBACK');rollback='succeeded';}catch{rollback='failed';}}
  try{logger.warn('academy_secure_review_failed',{
   action:['approve','reject','hide'].includes(action)?action:'unknown',stage,
   sqlstate:typeof e?.code==='string'&&/^[0-9A-Z]{5}$/.test(e.code)?e.code:'unknown',rollback
  });}catch{} // Diagnostics cannot change the transactional outcome or response.
  throw e;
 }finally{client?.release();}
}
export async function reviewerFile(pool,id,env=process.env,fetchImpl=fetch){
 const r=await pool.query('SELECT private_file_key FROM photo_uploads_review WHERE id=$1 AND portal_submission_id IS NOT NULL',[id]);
 if(!r.rows[0]?.private_file_key)throw fail(404,'File not found.');
 if(env.ACADEMY_PORTAL_ENABLED!=='true'||!env.ACADEMY_PORTAL_ISSUER||!env.ACADEMY_PORTAL_SECRET||env.ACADEMY_PORTAL_SECRET.length<32)throw fail(503,'File service unavailable.');
 const path='/api/student/academy-file-service',timestamp=String(Date.now()),body=JSON.stringify({issuer:env.ACADEMY_PORTAL_ISSUER,key:r.rows[0].private_file_key});
 const signature=createHmac('sha256',env.ACADEMY_PORTAL_SECRET).update(`${timestamp}\nPOST\n${path}\n${body}`).digest('hex');
 const response=await fetchImpl('https://ketso-uploader.pages.dev'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Academy-Timestamp':timestamp,'X-Academy-Signature':signature},body,redirect:'manual',signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw fail(503,'File service unavailable.');
 const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>2*1024*1024)throw fail(503,'File is too large.');
 return {bytes,type:response.headers.get('Content-Type'),disposition:response.headers.get('Content-Disposition')};
}
