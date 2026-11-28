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
export function createAcademyPortalRouter(pool,env=process.env){
 const router=Router();
 router.post('/:action',async(req,res)=>{
  res.set('Cache-Control','no-store');
  let client;
  try{
   const b=verifyPortalRequest(req,env),action=req.params.action;
   client=await pool.connect();
   if(action==='register'){
    if(typeof b.email!=='string'||typeof b.name!=='string'||!Array.isArray(b.courses)||typeof b.consent!=='boolean'||!/^[-a-f0-9]{36}$/.test(b.request_id||''))throw fail(400,'Invalid registration.');
    if(b.photo_key!==null&&!/^portrait\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.jpg$/.test(b.photo_key||''))throw fail(400,'Invalid photograph.');
    const {token,expected_id,...stable}=b;
    const hash=createHash('sha256').update(JSON.stringify(stable)).digest('hex');
    const r=await client.query('SELECT register_academy_portal($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS result',[b.issuer,b.subject,b.email,b.name,b.courses,b.token||null,b.consent,b.photo_key,b.request_id,hash,b.expected_id||null]);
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
    if(!rows.rows[0]?.photo_key)throw fail(404,'Not found.');
    return res.json({ok:true,photo_key:rows.rows[0].photo_key});
   }
   const link=await client.query('SELECT * FROM academy_portal_accounts WHERE issuer=$1 AND subject=$2',[b.issuer,b.subject]);
   if(!link.rows.length)throw fail(404,'Academy profile is not linked.');
   const a=link.rows[0];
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
   const progress=await client.query("SELECT COALESCE(course_key,'online_tree_planting') AS course_key,count(DISTINCT lesson_key)::int AS approved_lessons,COALESCE(sum(points_awarded),0)::int AS points FROM photo_uploads_review WHERE academy_student_id=$1 AND review_status='approved' GROUP BY COALESCE(course_key,'online_tree_planting')",[a.academy_student_id]);
   return res.json({ok:true,student:student.rows[0],enrolments:courses.rows,progress:progress.rows,public_profile:a.public_profile,photo_key:a.photo_key,revision:a.revision});
  }catch(e){
   if(client)await client.query('ROLLBACK').catch(()=>{});
   const status=e.status||({'42501':403,'23505':409,'22023':400}[e.code])||503;
   // No SQL messages, identity, request body, signatures or tokens in logs/responses.
   res.status(status).json({error:e.status?e.message:status===403?'Use your personal course token to link your existing profile.':status===409?'Identity or request conflict. Contact staff.':'Academy integration is unavailable.'});
  }finally{client?.release();}
 });
 return router;
}
