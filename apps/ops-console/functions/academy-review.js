import { authenticate, json } from './_shared/http.js';
const base = 'https://ptb-tree-map.onrender.com';
const statuses = new Set(['pending', 'submitted_for_review', 'approved', 'rejected', 'all']);
const fields = ['id','course_key','lesson_key','uploader_name','caption','review_status','verification_status','points_awarded','consent_given','public_gallery_status','has_private_file','secure_submission','rejected_reason'];
const getHeader = (event, name) => Object.entries(event.headers || {}).find(([key]) => key.toLowerCase() === name)?.[1];

export function createHandler({ fetchImpl = globalThis.fetch, env = process.env } = {}) {
  return async event => {
    const denied = authenticate(event);
    if (denied) return denied; // Protect direct function URLs as well as the edge-protected page.
    if (!env.ADMIN_GALLERY_KEY) return json(503, { ok:false, error:'Academy reviewer access is not configured.' });
    const query = event.queryStringParameters || {}, operation = query.operation;
    let path, body;
    if (event.httpMethod === 'GET') {
      if (operation === 'courses') path = '/api/academy-courses';
      else if (operation === 'uploads' && statuses.has(query.status || 'submitted_for_review')) {
        path = '/api/academy-moderation-queue?course_key=online_tree_planting&status=' + encodeURIComponent(query.status || 'submitted_for_review');
      } else if (operation === 'file' && /^[1-9]\d*$/.test(query.id || '')) path = '/api/academy-secure-file/' + query.id;
    } else if (event.httpMethod === 'POST') {
      // Browser Basic credentials are ambient: require same-origin JSON for every mutation.
      let origin;
      try { origin = new URL(event.rawUrl).origin; } catch { return json(403,{ok:false,error:'Request origin is not allowed.'}); }
      if (getHeader(event,'origin') !== origin || !getHeader(event,'content-type')?.startsWith('application/json')) return json(403,{ok:false,error:'Same-origin JSON is required.'});
      if (event.isBase64Encoded || typeof event.body !== 'string' || Buffer.byteLength(event.body)>3000) return json(400,{ok:false,error:'Invalid review request.'});
      let input; try { input = JSON.parse(event.body); } catch { return json(400,{ok:false,error:'Invalid JSON.'}); }
      if (!input || !['approve','reject','hide'].includes(operation) || !/^[1-9]\d*$/.test(String(input.id || ''))) return json(400,{ok:false,error:'Invalid review action.'});
      if (operation === 'approve' && !['private','public'].includes(input.visibility)) return json(400,{ok:false,error:'Choose a visibility.'});
      if (input.reason != null && (typeof input.reason !== 'string' || input.reason.length>1000)) return json(400,{ok:false,error:'Reason must be at most 1,000 characters.'});
      path = '/api/academy-' + operation + '-upload';
      body = {review_id:String(input.id),reviewed_by:'ops-console',...(operation==='approve'?{public_gallery_status:input.visibility}:{rejected_reason:input.reason || null})};
    } else return json(405,{ok:false,error:'Method not allowed.'},{Allow:'GET, POST'});
    if (!path) return json(400,{ok:false,error:'Unknown review operation.'});
    try {
      const response = await fetchImpl(base + path, { method:body?'POST':'GET', redirect:'manual', signal:AbortSignal.timeout(15000), headers:{'X-Admin-Key':env.ADMIN_GALLERY_KEY,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})}, ...(body?{body:JSON.stringify(body)}:{}) });
      if (!response.ok) return json(response.status===404?404:503,{ok:false,error:body?'Review could not be confirmed. Refresh the queue before retrying.':'Academy review service is unavailable.'});
      if (operation==='file') {
        const reader=response.body.getReader(), chunks=[]; let size=0;
        while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2*1024*1024){await reader.cancel();throw Error('limit');}chunks.push(Buffer.from(value));}
        const type=response.headers.get('Content-Type'),extension={'image/jpeg':'jpg','image/png':'png','application/pdf':'pdf','text/plain':'txt'}[type];
        return { statusCode:200, isBase64Encoded:true, headers:{'Content-Type':extension?type:'application/octet-stream','Content-Disposition':`attachment; filename="academy-evidence${extension?'.'+extension:''}"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':'sandbox','Referrer-Policy':'no-referrer'}, body:Buffer.concat(chunks).toString('base64') };
      }
      const data=await response.json();
      if(data.ok!==true)throw Error('invalid response');
      if(operation==='uploads') {
        if(!Array.isArray(data.uploads))throw Error('invalid queue');
        return json(200,{ok:true,uploads:data.uploads.filter(x=>x.secure_submission===true).map(row=>Object.fromEntries(fields.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])))});
      }
      if(operation==='courses') {
        const course=data.courses?.online_tree_planting;
        if(!course?.lessons)throw Error('invalid registry');
        return json(200,{ok:true,lessons:course.lessons});
      }
      return json(200,{ok:true});
    } catch { return json(503,{ok:false,error:body?'Review outcome is uncertain. Refresh the queue before retrying.':'Academy review service is unavailable.'}); }
  };
}
export const handler=createHandler();
