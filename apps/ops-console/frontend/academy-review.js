import {element as el,clear} from './view.js';
const api='/.netlify/functions/academy-review';
const list=document.querySelector('#review-list'), message=document.querySelector('#review-message'), filter=document.querySelector('#review-status'), refresh=document.querySelector('#review-refresh');
let labels={},version=0;
async function request(operation,options={}){
 const response=await fetch(api+'?operation='+operation,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(20000),...options});
 const data=await response.json();if(!response.ok||!data.ok)throw Error(response.status===401?'Sign in again to review Academy work.':data.error||'Review service unavailable.');return data;
}
function text(tag,value){return el(tag,{text:value});}
function card(row){
 const box=el('article',{className:'card'}),actions=el('div',{className:'review-actions'});
 box.append(text('h2',labels[row.lesson_key]||row.lesson_key),text('p',(row.uploader_name||'Student')+' · Submission '+row.id),text('p','Status: '+row.verification_status+' · Points: '+(row.points_awarded||0)+' · Visibility: '+row.public_gallery_status),text('h3','Student reflection'),el('p',{className:'review-reflection',text:row.caption||'No typed reflection.'}));
 if(row.has_private_file)box.append(el('a',{text:'Download private evidence',className:'button secondary',attributes:{href:api+'?operation=file&id='+encodeURIComponent(row.id),target:'_blank',rel:'noopener noreferrer'}}));
 box.append(text('p','Publication consent: '+(row.consent_given?'yes':'no')+'. Downloaded copies cannot be recalled.'));
 if(row.rejected_reason)box.append(text('p','Review note: '+row.rejected_reason));
 const reason=el('textarea',{attributes:{rows:'2',maxlength:'1000'}}),label=el('label',{text:'Optional review note (up to 1,000 characters)'});label.append(reason);box.append(label);
 let busy=false;
 for(const [title,operation,visibility]of [['Approve privately','approve','private'],...(row.consent_given?[['Approve for public display','approve','public']]:[]),['Reject','reject'],['Hide from public display','hide']]){
  const button=el('button',{text:title,className:'button secondary',attributes:{type:'button'}});
  button.addEventListener('click',async()=>{
   if(busy||!confirm(title+' for submission '+row.id+'?'))return;
   busy=true;for(const b of actions.querySelectorAll('button'))b.disabled=true;
   message.textContent='Saving review…';
   try{await request(operation,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:row.id,visibility,reason:reason.value})});await load('Review saved.');}
   catch(error){message.textContent=error.message+' Refresh the queue to check the current result.';}
   // Keep old controls locked after uncertain outcomes; refresh is the safe recovery path.
  });actions.append(button);
 }
 box.append(actions);return box;
}
async function load(prefix=''){
 const current=++version;refresh.disabled=true;clear(list);message.textContent=prefix+' Loading queue…';
 try{
  const data=await request('uploads&status='+encodeURIComponent(filter.value));if(current!==version)return;
  for(const row of data.uploads)list.append(card(row));
  message.textContent=prefix+' '+(data.uploads.length?data.uploads.length+' secure submission(s).':'No secure submissions match this status.');
 }catch(error){if(current===version)message.textContent=prefix+' '+error.message;}
 finally{if(current===version)refresh.disabled=false;}
}
refresh.addEventListener('click',()=>load());filter.addEventListener('change',()=>load());
request('courses').then(data=>{labels=data.lessons;}).catch(()=>{}).finally(()=>load());
