import { secureSubmissionAction, publicLessonFile } from './academySubmissions.js';
import { privateCourseProgress } from './academyProgress.js';
import {createHmac, timingSafeEqual, createHash} from 'node:crypto';
import {Router} from 'express';
const fail=(status,message)=>Object.assign(new Error(message),{status});
export function verifyPortalRequest(req,env=process.env,clock=Date.now){
 const secret=env.ACADEMY_PORTAL_SECRET,issuer=env.ACADEMY_PORTAL_ISSUER;
 if(env.ACADEMY_PORTAL_ENABLED!=='true'||!secret||secret.length<32||!issuer)throw fail(503,'Academy integration is unavailable.');
 const timestamp=req.get('X-Academy-Timestamp')||'',signature=req.get('X-Academy-Signature')||'';
 if(!/^\d{13}$/.test(timestamp)||Math.abs(clock()-Number(timestamp))>60000||!req.rawBody)throw fail(401,'Invalid service authentication.');
 const signed=`${timestamp}\n${req.method}\n${req.originalUrl}\n${req.rawBody}`;
 const expected=createHmac('sha256',secret).update(signed).digest('hex');
 if(!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(expected),Buffer.from(signature)))throw fail(401,'Invalid service authentication.');
 if(req.body.issuer!==issuer||!/^[-a-f0-9]{36}$/.test(req.body.subject||''))throw fail(401,'Invalid service identity.');
 return req.body;
}
// Portraits remain in PostgreSQL; only an explicit portal replacement takes precedence.
async function canonicalPortrait(client,id,publicOnly=false){
 const r=await client.query(`SELECT to_jsonb(p) AS photo FROM photo_uploads_review p WHERE academy_student_id=$1
 AND (to_jsonb(p)->>'lesson_key'='onboarding' OR to_jsonb(p)->>'category' IN ('student_onboarding','academy_onboarding') OR to_jsonb(p)->>'upload_context'='academy_onboarding')
 AND COALESCE(to_jsonb(p)->>'file_type','image')='image'
 AND COALESCE(to_jsonb(p)->>'review_status','') NOT IN ('rejected','deleted')
 ORDER BY to_jsonb(p)->>'created_at_utc' DESC NULLS LAST,to_jsonb(p)->>'id' DESC LIMIT 1`,[id]);
 const p=r.rows[0]?.photo;
 const visible=p?.public_gallery_status==='public'&&(p?.verification_status==='approved'||p?.review_status==='approved');
 const url=p?.cropped_file_url||p?.original_file_url;
 return {photo_url:(!publicOnly||visible)&&typeof url==='string'&&/^https:\/\//.test(url)?url:null,visible};
}
export function createAcademyPortalRouter(pool,env=process.env){
 const router=Router();
 router.post('/:action',async(req,res)=>{
  res.set('Cache-Control','no-store');
  let client;
  try{
   const b=verifyPortalRequest(req,env),action=req.params.action;
   client=await pool.connect();
   if(action==='connect'||action==='register'){
    // Only the signed service can assert this; the uploader derives it from its verified session.
    const verified=b.email_verified===true;
    // Deployed clients omit the assertion: retain their original token-checked registration.
    // An explicit false/malformed assertion is never a downgrade to the legacy path.
    if((action==='connect'&&!verified)||(b.email_verified!==undefined&&!verified))throw fail(403,'Verify your account email before linking.');
    if(typeof b.email!=='string'||b.email!==b.email.trim().toLowerCase())throw fail(400,'Invalid registration.');
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('academy-email:'||$1,0))",[b.email]);
    const matches=await client.query(`SELECT s.id::text,s.full_name,COALESCE(NULLIF(s.upload_token,''),(SELECT e.enrollment_token FROM academy_course_enrollments e WHERE e.academy_student_id=s.id AND e.enrollment_token IS NOT NULL ORDER BY e.enrolled_at LIMIT 1)) AS upload_token FROM academy_students s WHERE lower(trim(s.email))=$1`,[b.email]);
    if(matches.rows.length>1)throw fail(409,'Multiple profiles match this email. Contact staff to resolve your identity.');
    const existing=matches.rows[0];
    if(b.expected_id&&b.expected_id!==existing?.id)throw fail(409,'Canonical identity conflict. Contact staff.');
    if(action==='connect'){
     if(!existing)throw fail(404,'No existing Academy profile. Choose your registration preferences.');
     const prior=await client.query('SELECT academy_student_id::text,verified_email FROM academy_portal_accounts WHERE issuer=$1 AND subject=$2',[b.issuer,b.subject]);
     if(prior.rows.length){
      const a=prior.rows[0];
      if(a.verified_email!==b.email||a.academy_student_id!==existing.id||(b.expected_id&&b.expected_id!==existing.id))throw fail(409,'Identity conflict. Contact staff.');
      await client.query('COMMIT');return res.json({ok:true,student_id:existing.id});
     }
     const portrait=await canonicalPortrait(client,existing.id);
     Object.assign(b,{name:existing.full_name,courses:[],consent:portrait.visible===true,photo_key:null,request_id:b.subject});
    }
    // Keep legacy SQL token protection. Resolve proof internally only after verified, unique email matching.
    if(verified)b.token=existing?.upload_token||null;

    if(typeof b.email!=='string'||typeof b.name!=='string'||!Array.isArray(b.courses)||typeof b.consent!=='boolean'||!/^[-a-f0-9]{36}$/.test(b.request_id||''))throw fail(400,'Invalid registration.');
    if(b.photo_key!==null&&!/^portrait\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.jpg$/.test(b.photo_key||''))throw fail(400,'Invalid photograph.');
    // Verification is authorization metadata, not a change to an existing registration intent.
    const {token,expected_id,email_verified,...stable}=b;
    const hash=createHash('sha256').update(JSON.stringify(stable)).digest('hex');
    const r=await client.query('SELECT register_academy_portal($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',[b.issuer,b.subject,b.email,b.name,b.courses,b.token||null,b.consent,b.photo_key,b.request_id,hash,b.expected_id||null]);
    await client.query('COMMIT');
    return res.json({ok:true,...r.rows[0].result});
   }
   if(action==='public-profiles'){
    if(!['online_tree_planting','arboriculture_1','donor_investor_funding'].includes(b.course))throw fail(400,'Unknown course.');
    const rows=await client.query(`SELECT s.id::text,s.full_name FROM academy_students s JOIN academy_portal_accounts a ON a.academy_student_id=s.id WHERE a.public_profile=true AND EXISTS(SELECT 1 FROM academy_course_enrollments e WHERE e.academy_student_id=s.id AND e.course_key=$1 AND e.status IN ('active','completed')) ORDER BY s.id LIMIT 200`,[b.course]);
    return res.json({ok:true,students:rows.rows});
   }
   if(action==='public-profile'){
    if(!/^[0-9]+$/.test(b.student_id||''))throw fail(404,'Not found.');
    const rows=await client.query('SELECT a.public_profile,s.id::text,s.full_name FROM academy_portal_accounts a JOIN academy_students s ON s.id=a.academy_student_id WHERE s.id=$1',[b.student_id]);
    if(!rows.rows.length)return res.json({managed:false});
    if(!rows.rows[0].public_profile)return res.json({managed:true,visible:false});
    const courses=await client.query("SELECT DISTINCT course_key FROM academy_course_enrollments WHERE academy_student_id=$1 AND status IN ('active','completed')",[b.student_id]);
    return res.json({managed:true,visible:true,student:{id:rows.rows[0].id,full_name:rows.rows[0].full_name},courses:courses.rows.map(c=>c.course_key)});
   }
   if(action==='public-photo'){
    if(!/^[0-9]+$/.test(b.student_id||''))throw fail(404,'Not found.');
    const rows=await client.query('SELECT photo_key FROM academy_portal_accounts WHERE academy_student_id=$1 AND public_profile=true',[b.student_id]);
    if(!rows.rows.length)throw fail(404,'Not found.');
    // Old uploaders dereference photo_key unconditionally; preserve their previous 404.
    if(!rows.rows[0].photo_key&&b.photo_url_supported!==true)throw fail(404,'Not found.');
    const portrait=rows.rows[0].photo_key?{}:await canonicalPortrait(client,b.student_id,true);
    if(!rows.rows[0].photo_key&&!portrait.photo_url)throw fail(404,'Not found.');
    return res.json({ok:true,photo_key:rows.rows[0].photo_key,photo_url:portrait.photo_url||null});
   }
   if(action==='public-lesson-file')return res.json(await publicLessonFile(client,b.review_id));
   const link=await client.query('SELECT * FROM academy_portal_accounts WHERE issuer=$1 AND subject=$2',[b.issuer,b.subject]);
   if(!link.rows.length)throw fail(404,'Academy profile is not linked.');
   const a=link.rows[0];
   if(action.startsWith('lesson-'))return res.json(await secureSubmissionAction(client,b,a,action));
   if(action==='profile-update'){
    if(typeof b.name!=='string'||b.name.trim().length<2||b.name.length>150||typeof b.consent!=='boolean'||!Number.isInteger(b.revision))throw fail(400,'Invalid profile.');
    if(b.photo_key!=null&&!/^portrait\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.jpg$/.test(b.photo_key))throw fail(400,'Invalid photograph.');
    await client.query('BEGIN');
    const updated=await client.query('UPDATE academy_portal_accounts SET public_profile=$1,revision=revision+1,photo_key=COALESCE($5,photo_key) WHERE issuer=$2 AND subject=$3 AND revision=$4 RETURNING revision',[b.consent,b.issuer,b.subject,b.revision,b.photo_key||null]);
    if(!updated.rows.length)throw fail(409,'Profile changed. Reload before saving.');
    await client.query('UPDATE academy_students SET full_name=$1,updated_at_utc=now() WHERE id=$2',[b.name.trim(),a.academy_student_id]);
    await client.query('COMMIT');return res.json({ok:true,...updated.rows[0]});
   }
   if(action!=='profile')throw fail(404,'Unknown operation.');
   const student=await client.query('SELECT id::text,full_name FROM academy_students WHERE id=$1',[a.academy_student_id]);
   const courses=await client.query('SELECT course_key,cohort,status,enrollment_token FROM academy_course_enrollments WHERE academy_student_id=$1 ORDER BY enrolled_at',[a.academy_student_id]);
   const reviews=await client.query(`SELECT id::text,course_key,lesson_key,review_status,verification_status,points_awarded,
    COALESCE(to_jsonb(p)->>'approved_at',to_jsonb(p)->>'reviewed_at_utc') AS awarded_at
    FROM photo_uploads_review p WHERE academy_student_id=$1
    ORDER BY created_at_utc DESC NULLS LAST,id DESC`,[a.academy_student_id]);
   const progress=privateCourseProgress(reviews.rows,courses.rows);
   const portrait=a.photo_key?{}:await canonicalPortrait(client,a.academy_student_id);
   return res.json({ok:true,photo_url:portrait.photo_url||null,student:student.rows[0],enrolments:courses.rows,progress_version:2,progress,public_profile:a.public_profile,photo_key:a.photo_key,revision:a.revision});
  }catch(e){
   if(client)await client.query('ROLLBACK').catch(()=>{});
   const status=e.status||({'42501':403,'23505':409,'22023':400}[e.code])||503;
   // No SQL messages, identity, request body, signatures or tokens in logs/responses.
   res.status(status).json({error:e.status?e.message:status===403?'Your verified identity could not be linked. Contact staff.':status===409?'Identity or request conflict. Contact staff.':'Academy integration is unavailable.'});
  }finally{client?.release();}
 });
 return router;
}
