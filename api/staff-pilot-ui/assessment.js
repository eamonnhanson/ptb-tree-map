'use strict';
// Workspace extension, loaded only from same origin. All user material is text,
// never inserted with innerHTML. Auth token remains in parent page memory.
window.KetsoAssessment=(()=>{
  let ctx,root,listing,detail,version,externalApproval=null,tab='learn',selected=1,filter='',diffOnly=false,editorDirty=false;
  const E=(tag,text,props={})=>{const el=document.createElement(tag);if(text!==undefined&&text!==null)el.textContent=String(text);for(const [k,v] of Object.entries(props)){if(k==='class')el.className=v;else if(k==='checked')el.checked=v;else if(k==='value')el.value=v;else if(k==='disabled')el.disabled=v;else el.setAttribute(k,v);}return el;};
  const add=(parent,...children)=>{parent.append(...children.filter(Boolean));return parent;};
  const text=(s)=>E('p',s);
  const title=(s)=>E('h2',s);
  const statusLabel=s=>({meets:'Voldoet',partly_meets:'Voldoet gedeeltelijk',missing:'Ontbreekt'}[s]||'Niet beoordeeld');
  const chip=s=>E('span',statusLabel(s),{class:'assessment-status '+(s||'neutral')});
  const field=(label,value='',type='text',max=2000)=>{const container=E('label',label,{class:'assessment-field'}),input=type==='textarea'?E('textarea',undefined,{rows:'3',maxlength:String(max)}):E('input',undefined,{type,maxlength:String(max)});input.value=value??'';container.append(input);return {container,input};};
  const select=(label,items,value)=>{const container=E('label',label,{class:'assessment-field'}),input=E('select');for(const [id,name] of items)input.append(E('option',name,{value:id}));if(value!==undefined)input.value=value;container.append(input);return {container,input};};
  const check=(label,value,change)=>{const c=E('input',undefined,{type:'checkbox',checked:value}),l=E('label',undefined,{class:'assessment-check'});add(l,c,E('span',label));c.onchange=()=>change?.(c.checked);return l;};
  const panel=(name)=>{const p=E('section',undefined,{class:'assessment-section'});if(name)p.append(title(name));return p;};
  const canLeave=()=>!editorDirty||window.confirm('Er zijn niet-opgeslagen wijzigingen. Wil je deze verwerpen?');
  const btn=(label,fn,primary=false)=>{const b=E('button',label,{type:'button',class:primary?'primary':''});b.onclick=()=>ctx.run(b,async()=>{if(editorDirty&&!['Save criterion','Save and next','Copy AI draft into editable tutor review'].includes(label)){if(!canLeave())return;editorDirty=false;}return fn();});return b;};
  const rpc=async(action,payload={})=>(await ctx.request('assessment/rpc',{action,payload})).data;
  const params=()=>({assignment_id:detail.assignment.id,submission_id:detail.submission?.id});
  const getDetail=async(id=detail.assignment.id,submission_id)=>{detail=await rpc('detail',{assignment_id:id,...(submission_id?{submission_id}:{})});version=null;externalApproval=null;if(ctx.externalApproval&&detail.assignment.tutor&&detail.submission){try{externalApproval=(await ctx.request('assessment/external-approval',params())).data.approved;}catch{externalApproval=false;}}renderDetail();};
  const clear=()=>{if(root){root.replaceChildren();root.hidden=true;}ctx=null;listing=null;detail=null;version=null;editorDirty=false;};
  async function mount(options){
    ctx=options;root=document.getElementById('assessment-module');
    try{listing=await rpc('list');root.hidden=false;renderHome();}catch(e){root.hidden=true;if(e.status!==404)ctx.msg('De leermodule is tijdelijk niet beschikbaar.',true);}
  }
  async function refreshHome(){listing=await rpc('list');renderHome();}
  function header(name){root.replaceChildren();add(root,E('h2',name,{class:'assessment-heading'}),btn('Alle opdrachten',refreshHome));}
  function renderHome(){
    detail=null;version=null;root.replaceChildren();
    const learner=ctx.role==='learner',tr=ctx.tr||((nl)=>nl);
    const assignments=panel(learner?tr('Mijn trainingen','My training'):tr('Opdrachten','Assignments'));
    if(!listing.assignments.length)assignments.append(text(learner?tr('Je hebt nog geen training toegewezen gekregen. Je begeleider kan een training aan je toewijzen.','No training has been assigned to you yet. Your tutor can assign a training.'):tr('Er zijn nog geen opdrachten.','There are no assignments yet.')));
    for(const a of listing.assignments)assignments.append(btn(a.title,()=>{tab='learn';selected=1;filter='';diffOnly=false;return getDetail(a.id);}));
    if(learner){root.append(assignments);return;}
    const c=panel(tr('Trainingen beheren','Manage training'));
    c.append(text(tr('Maak of publiceer een checklist met lesmateriaal en toetsvragen. Wijs de gepubliceerde training vervolgens toe aan studenten.','Create or publish a checklist with learning material and quiz questions. Then assign the published training to students.')));
    if(!listing.versions.some(v=>v.title==='Voorstellen schrijven en donorcommunicatie'))add(c,btn('Concepttraining voorstellen schrijven toevoegen',async()=>{const draft=await ctx.request('proposal-draft');const r=await rpc('create_checklist',draft.data);version=await rpc('version_detail',{version_id:r.id});await refreshListing();renderVersion();}));
    for(const v of listing.versions)add(c,btn(v.title+' · v'+v.version+' · '+({draft:'concept',published:'gepubliceerd',retired:'ingetrokken'}[v.state]||v.state),async()=>{version=await rpc('version_detail',{version_id:v.id});renderVersion();}));
    const k=field('Unieke checklistcode (kleine letters en streepjes)','', 'text',80),t=field('Naam van de checklist','', 'text',200);
    add(c,k.container,t.container,btn('Checklist maken',async()=>{const r=await rpc('create_checklist',{key:k.input.value,title:t.input.value,criteria:[{number:1,chapter:'Algemeen',wording:'Beschrijf het eerste criterium',instructions:'',active:true}],learning:{materials:[],questions:[]}});version=await rpc('version_detail',{version_id:r.id});renderVersion();}));
    if(!ctx.learningOnly){const f=E('input',undefined,{type:'file',accept:'.docx,.pdf','aria-label':'Choose teaching file'});add(c,title('Private teaching files'),f,btn('Upload teaching file',async()=>{await upload('material',null,f.files[0]);await refreshHome();}));}
    root.append(c,assignments);
    const create=panel('Opdracht maken');const published=listing.versions.filter(v=>v.state==='published');
    if(published.length&&ctx.learners.length){
      const choice=select('Gepubliceerde checklistversie',published.map(v=>[v.id,v.title+' v'+v.version])),name=field('Naam van de opdracht','', 'text',200),members=new Set();
      add(create,choice.container,name.container);for(const l of ctx.learners)create.append(check(l.login_name,false,on=>on?members.add(l.account_id):members.delete(l.account_id)));
      create.append(btn('Opdracht maken',async()=>{const r=await rpc('create_assignment',{version_id:choice.input.value,title:name.input.value,learners:[...members]});tab='learn';await getDetail(r.id);},true));
    }else create.append(text('Publiceer een checklist en koppel eerst studenten via Accountbeheer.'));
    root.append(create);
  }
  function bindInput(parent,label,obj,key,max=2000,type='text'){const f=field(label,obj[key],type,max);f.input.oninput=()=>{obj[key]=f.input.value;};parent.append(f.container);return f;}
  function renderVersion(){
    header(version.title+' · versie '+version.version+' · '+({draft:'concept',published:'gepubliceerd',retired:'ingetrokken'}[version.state]||version.state));
    const editable=version.state==='draft';const source=panel('Checklist');
    if(!editable){
      for(const c of version.criteria)source.append(text(String(c.number).padStart(2,'0')+'. '+c.wording+(c.active?'':' (inactief)')));
      const metadata=listing.versions.find(x=>x.id===version.id);
      if(metadata?.editable)source.append(btn('Nieuwe conceptversie',async()=>{const r=await rpc('new_version',{version_id:version.id});version=await rpc('version_detail',{version_id:r.id});await refreshListing();renderVersion();}));
      root.append(source);return;
    }
    bindInput(source,'Naam van de checklist',version,'title',200);
    for(const c of version.criteria){
      const block=E('details');block.append(E('summary',String(c.number).padStart(2,'0')+' · '+c.wording+(c.active?'':' (inactief)')));
      bindInput(block,'Hoofdstuk of categorie',c,'chapter',200);bindInput(block,'Criterium',c,'wording',1500,'textarea');bindInput(block,'Beoordelingsinstructie',c,'instructions',1500,'textarea');block.append(check('Actief in deze versie',c.active,on=>c.active=on));source.append(block);
    }
    source.append(btn('Criterium toevoegen',()=>{version.criteria.push({number:Math.max(...version.criteria.map(c=>c.number))+1,chapter:'Nieuwe categorie',wording:'Nieuw criterium',instructions:'',active:true});renderVersion();}));root.append(source);
    const mats=panel('Lesmateriaal');
    version.learning.materials.forEach((m,i)=>{
      const block=E('details');block.append(E('summary',m.title+(m.enabled?'':' (uitgeschakeld)')));
      bindInput(block,'Titel',m,'title',200);
      const kind=select('Type',[['link','Link'],['video','Video'],['text','Leestekst'],...(!ctx.learningOnly||m.kind==='file'?[['file','Vertrouwelijk bestand']]:[])],m.kind);kind.input.onchange=()=>{m.kind=kind.input.value;renderVersion();};block.append(kind.container);
      if(m.kind==='file'&&ctx.learningOnly){block.append(text('Vertrouwelijke bestanden zijn nog niet beschikbaar. Laat dit materiaal uitgeschakeld.'));}else if(m.kind==='file'){const choices=select('Choose private teaching file',listing.materials.map(f=>[f.id,f.filename]),m.asset_id);choices.input.onchange=()=>m.asset_id=choices.input.value;block.append(choices.container);}
      else bindInput(block,m.kind==='text'?'Leestekst':'HTTPS-link',m,m.kind==='text'?'text':'url',m.kind==='text'?20000:1008,m.kind==='text'?'textarea':'text');
      if(m.verification)block.append(text(m.verification));
      add(block,check('Opnemen in training',m.enabled,on=>m.enabled=on),check('Gecontroleerd en goedgekeurd door begeleider',m.approved,on=>m.approved=on),
        btn('Omhoog',()=>{if(i>0){[version.learning.materials[i-1],version.learning.materials[i]]=[m,version.learning.materials[i-1]];renderVersion();}}),
        btn('Omlaag',()=>{if(i+1<version.learning.materials.length){[version.learning.materials[i+1],version.learning.materials[i]]=[m,version.learning.materials[i+1]];renderVersion();}}),
        btn('Verwijderen uit concept',()=>{version.learning.materials.splice(i,1);renderVersion();}));
      mats.append(block);
    });
    mats.append(btn('Lesmateriaal toevoegen',()=>{version.learning.materials.push({kind:'text',title:'Nieuwe leestekst',text:'Voer de leestekst in',enabled:true,approved:false});renderVersion();}));root.append(mats);
    const quiz=panel('Toetsvragen (concept tot goedkeuring)');
    for(const [i,q] of version.learning.questions.entries()){
      const block=E('details');block.append(E('summary',q.prompt+(q.approved?' (goedgekeurd)':' (concept)')));
      const type=select('Vraagtype',[['multiple_choice','Meerkeuze'],['true_false','Waar of onwaar'],['short_answer','Kort geschreven antwoord'],['scenario','Praktijksituatie']],q.type);
      type.input.onchange=()=>{q.type=type.input.value;if(q.type==='true_false')q.options=['True','False'];if(q.type==='multiple_choice')q.options=['Optie 1','Optie 2'];if(['short_answer','scenario'].includes(q.type))delete q.options;q.approved=false;renderVersion();};block.append(type.container);
      bindInput(block,'Vraag',q,'prompt',2000,'textarea');
      if(q.type==='multiple_choice'){const opts=field('Antwoordopties (één per regel)',(q.options||[]).join('\n'),'textarea',3000);opts.input.oninput=()=>q.options=opts.input.value.split('\n').filter(Boolean);block.append(opts.container);}
      bindInput(block,'Juist antwoord of beoordelingsrichtlijn',q,'answer',2000,'textarea');bindInput(block,'Uitleg bij het antwoord',q,'explanation',2000,'textarea');
      if(q.source)block.append(text(q.source));
      add(block,check('Goedgekeurd door begeleider',q.approved,on=>q.approved=on),btn('Conceptvraag verwijderen',()=>{version.learning.questions.splice(i,1);renderVersion();}));quiz.append(block);
    }
    quiz.append(btn('Conceptvraag toevoegen',()=>{version.learning.questions.push({id:'q-'+Date.now(),type:'short_answer',prompt:'Nieuwe vraag',answer:'Verwacht antwoord',explanation:'Licht het antwoord toe',origin:'tutor',approved:false});renderVersion();}));
    if(!ctx.learningOnly)quiz.append(btn('Generate AI draft questions',async()=>{if(ctx.externalApproval&&!window.confirm('Send the checklist and approved course text to OpenAI? Confirm the material is cleared for external processing.'))return;const r=await ctx.request('assessment/ai-quiz-draft',{version_id:version.id,external_approval:ctx.externalApproval===true});version.learning.questions.push(...r.data);renderVersion();}));
    root.append(quiz);
    const save=()=>rpc('save_draft',{version_id:version.id,title:version.title,criteria:version.criteria,learning:version.learning});
    add(root,btn('Concept opslaan',async()=>{await save();ctx.msg('Concept opgeslagen.');},true),btn('Goedgekeurde versie publiceren',async()=>{await save();await rpc('publish',{version_id:version.id});await refreshHome();ctx.msg('Checklistversie gepubliceerd.');}));
  }
  async function refreshListing(){listing=await rpc('list');}
  async function upload(kind,assignment,file){
    if(!file)throw new Error('Choose a Word or PDF file.');
    if(file.size>2*1024*1024)throw new Error('Maximum file size is 2 MiB.');
    const r=await fetch(new URL('assessment/upload/'+kind+(assignment?'/'+assignment:''),ctx.api),{method:'POST',headers:{Authorization:'Bearer '+ctx.token(),'Content-Type':'application/octet-stream','X-Document-Name':encodeURIComponent(file.name)},body:file,cache:'no-store',credentials:'omit'});
    const result=await r.json();if(!r.ok)throw Object.assign(new Error(result.error||'Upload failed'),{status:r.status});return result.data;
  }
  async function download(id,name){
    const r=await fetch(new URL('assessment/download/'+id,ctx.api),{headers:{Authorization:'Bearer '+ctx.token()},credentials:'omit',cache:'no-store'});
    if(!r.ok)throw Object.assign(new Error('File unavailable'),{status:r.status});
    saveBlob(await r.blob(),name||'ketso-document');
  }
  function saveBlob(blob,name){
    const href=URL.createObjectURL(blob),a=E('a',undefined,{href,download:name});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),1000);
  }
  function renderDetail(){
    editorDirty=false;
    header(detail.assignment.title);
    root.append(text(detail.version.title+' · checklistversie '+detail.version.version+(detail.submission?' · document version '+detail.submission.revision:'')));
    const rev=detail.revisions;
    if(!ctx.learningOnly&&rev.length){const picker=select('Document version',rev.map(r=>[r.id,'Version '+r.revision+(r.finalized_at?' · approved':' · in review')]),detail.submission?.id);picker.input.onchange=()=>ctx.run(picker.input,()=>{if(!canLeave()){picker.input.value=detail.submission?.id;return;}return getDetail(detail.assignment.id,picker.input.value);});root.append(picker.container);}
    const nav=E('nav',undefined,{class:'assessment-nav'});for(const [id,label] of [['learn','Lesmateriaal'],['quiz','Kennistoets'],...(!ctx.learningOnly?[['assess',detail.assignment.tutor?'Compare & review':'Self-assessment'],['progress','Progress']]:[])]){const b=btn(label,()=>{tab=id;renderDetail();});b.setAttribute('aria-pressed',String(tab===id));nav.append(b);}root.append(nav);
    if(tab==='learn')renderLearn();else if(tab==='quiz')renderQuiz();else if(tab==='assess')renderAssess();else renderProgress();
  }
  function renderLearn(){
    const p=panel('Lesmateriaal');
    for(const m of detail.learning.materials){
      if(m.kind==='file'&&ctx.learningOnly)p.append(text(m.title+' · Vertrouwelijk bestand nog niet beschikbaar.'));else if(m.kind==='file')p.append(btn(m.title,()=>download(m.asset_id,m.title+(m.title.toLowerCase().includes('guide')?'.pdf':'.docx'))));
      else if(m.kind==='text')add(p,E('h3',m.title),text(m.text));
      else {let safe;try{safe=new URL(m.url);}catch{}if(safe?.protocol==='https:')p.append(E('a',m.title,{href:safe.href,target:'_blank',rel:'noopener noreferrer'}));}
    }
    root.append(p);
    if(ctx.learningOnly)return;
    const docs=panel('Proposal document');
    if(detail.submission){const s=detail.submission;add(docs,text(s.filename),btn('Download version '+s.revision,()=>download(s.asset_id,s.filename)),text(s.extraction.complete?'Text extraction complete within parser limits.':'Some material requires manual verification.'));for(const w of s.extraction.warnings)docs.append(E('p',w,{class:'assessment-warning'}));const extracts=E('details');extracts.append(E('summary','Extracted text, table rows and image text'));for(const seg of s.extraction.segments)add(extracts,E('h4',seg.locator),text(seg.text));docs.append(extracts);}
    if(!detail.submission||detail.submission.finalized_at){
      const file=E('input',undefined,{type:'file',accept:'.docx,.pdf','aria-label':'Choose proposal document'});add(docs,file,btn(detail.submission?'Upload revised proposal':'Upload initial proposal',async()=>{const r=await upload('document',detail.assignment.id,file.files[0]);await getDetail(detail.assignment.id,r.submission_id);}));
    }
    if(detail.assignment.tutor){
      if(detail.assignment.reference_asset_id)docs.append(btn('Download private tutor reference',()=>download(detail.assignment.reference_asset_id,'tutor-reference.pdf')));
      const ref=E('input',undefined,{type:'file',accept:'.docx,.pdf','aria-label':'Choose private tutor reference'});add(docs,E('h3','Private reference assessment'),text('Only the assigned tutor can access this file. It is not sent to the AI coach.'),ref,btn('Upload reference',async()=>{await upload('reference',detail.assignment.id,ref.files[0]);await getDetail();}));
    }
    root.append(docs);
  }
  function renderQuiz(){
    const p=panel('Kennistoets');
    if(!detail.learning.questions.length){p.append(text('Voor deze training is geen kennistoets vereist.'));root.append(p);return;}
    if(!detail.assignment.tutor){
      const fields={};for(const q of detail.learning.questions){
        const f=['multiple_choice','true_false'].includes(q.type)?select(q.prompt,[['','Kies een antwoord'],...q.options.map(o=>[o,q.type==='true_false'?({True:'Waar',False:'Onwaar'}[o]||o):o])]):field(q.prompt,'','textarea',2000);p.append(f.container);fields[q.id]=f.input;
      }
      p.append(btn('Toets inleveren',async()=>{await rpc('quiz_submit',{assignment_id:detail.assignment.id,answers:Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.value]))});await getDetail();},true));
    }
    for(const at of detail.quiz_attempts){
      const block=E('details');block.append(E('summary','Poging '+new Date(at.submitted_at).toLocaleString('nl-NL')));
      const manual={};for(const q of detail.learning.questions){
        add(block,E('h4',q.prompt),text('Antwoord: '+at.answers[q.id]));
        const auto=at.automatic_feedback[q.id];if(auto?.answer!==undefined)add(block,text((auto.correct?'Correct. ':'Onjuist. ')+auto.explanation),text('Verwacht antwoord: '+auto.answer));
        else if(at.tutor_feedback?.[q.id])add(block,chip(at.tutor_feedback[q.id].status),text(at.tutor_feedback[q.id].explanation));
        else if(detail.assignment.tutor){
          const state=select('Oordeel begeleider',[['meets','Voldoet'],['partly_meets','Voldoet gedeeltelijk'],['missing','Ontbreekt']]),note=field('Toelichting begeleider','','textarea');
          add(block,text('Richtlijn: '+q.answer),state.container,note.container);manual[q.id]={state:state.input,note:note.input};
        }else block.append(text('Wacht op beoordeling door begeleider.'));
      }
      if(Object.keys(manual).length)block.append(btn('Beoordeling opslaan',async()=>{await rpc('quiz_review',{assignment_id:detail.assignment.id,attempt_id:at.id,feedback:Object.fromEntries(Object.entries(manual).map(([id,f])=>[id,{status:f.state.value,explanation:f.note.value}]))});await getDetail();}));
      p.append(block);
    }root.append(p);
  }
  function rows(){
    const s=detail.submission,crit=detail.version.criteria.filter(c=>c.active);
    const self=s.self;return crit.map(c=>({c,learners:self.map(l=>l.entries[c.number]),ai:s.ai[c.number],tutor:s.tutor_entries[c.number]}));
  }
  const differing=r=>new Set([...r.learners,r.ai,r.tutor].filter(Boolean).map(e=>e.status)).size>1;
  function renderAssess(){
    const p=panel(detail.assignment.tutor?'Assessment comparison':'Independent assessment');
    if(!detail.submission){p.append(text('Upload a proposal first.'));root.append(p);return;}
    const s=detail.submission,tutor=detail.assignment.tutor,own=s.self[0]?.entries||{},submitted=!!s.self[0]?.submitted_at,all=rows(),ownCount=Object.keys(own).length;
    if(!tutor)add(p,text(ownCount+' / '+all.length+' criteria saved'),text(submitted?'Your independent judgement is submitted and locked.':'Assess every active criterion before submitting. Provide evidence and explain your judgement.'),text(s.all_submitted?'All independent assessments are submitted.':'AI and tutor comparison remains locked until all participants submit.'));
    else add(p,text(Object.keys(s.ai).length+' / '+all.length+' AI criteria generated'),E('progress',undefined,{max:all.length,value:Object.keys(s.ai).length,'aria-label':'AI assessment progress'}),text(Object.keys(s.tutor_entries).length+' / '+all.length+' tutor criteria saved'),text(s.all_submitted?'Independent assessments complete. Compare the evidence before making your own judgement.':'Waiting for all participants to submit. Individual entries are hidden.'),...detail.participants.map(l=>text(l.login+': '+(l.submitted?'Submitted':'Pending'))));
    const chapters=[...new Set(all.map(r=>r.c.chapter))];const chapter=select('Filter by chapter',[['','All chapters'],...chapters.map(h=>[h,h])],filter);chapter.input.onchange=()=>{if(!canLeave()){chapter.input.value=filter;return;}filter=chapter.input.value;renderDetail();};p.append(chapter.container);
    if(tutor)p.append(check('Show only differing assessments',diffOnly,on=>{if(!canLeave()){const box=p.querySelector('input[type=checkbox]');if(box)box.checked=diffOnly;return;}diffOnly=on;renderDetail();}));
    const tbl=E('table',undefined,{class:'assessment-table'}),hd=E('tr');add(hd,E('th','Criterion'));
    if(tutor){for(const l of detail.participants)hd.append(E('th',l.login));add(hd,E('th','AI draft'),E('th','Tutor'));}
    else add(hd,E('th','My judgement'),...(s.all_submitted?[E('th','AI draft'),E('th','Tutor final')]:[]));
    tbl.append(add(E('thead'),hd));const body=E('tbody');const visible=all.filter(r=>(!filter||r.c.chapter===filter)&&(!diffOnly||!tutor||differing(r)));
    for(const r of visible){const tr=E('tr');const cell=E('td');cell.append(btn(String(r.c.number).padStart(2,'0')+' '+r.c.wording,()=>{selected=r.c.number;renderDetail();document.getElementById('assessment-selected')?.scrollIntoView({block:'start'});}));tr.append(cell);
      if(tutor){for(const l of detail.participants){const self=s.self.find(x=>x.learner_id===l.id);tr.append(add(E('td'),chip(self?.entries[r.c.number]?.status)));}add(tr,add(E('td'),chip(r.ai?.status)),add(E('td'),chip(r.tutor?.status)));}
      else{tr.append(add(E('td'),chip(r.learners[0]?.status)));if(s.all_submitted)add(tr,add(E('td'),chip(r.ai?.status)),add(E('td'),chip(r.tutor?.status)));}
      body.append(tr);
    }tbl.append(body);p.append(add(E('div',undefined,{class:'assessment-scroll'}),tbl));root.append(p);
    const r=visible.find(x=>x.c.number===selected)||visible[0]||all[0];if(!r)return;
    const editor=panel('Criterion '+r.c.number);editor.id='assessment-selected';editor.tabIndex=-1;
    const queue=visible.length?visible:all, pos=queue.findIndex(x=>x.c.number===r.c.number);
    const jump=n=>{selected=n;renderDetail();document.getElementById('assessment-selected')?.focus({preventScroll:true});};
    const nav=E('div',undefined,{class:'criterion-nav'});
    const prev=btn('Previous',()=>jump(queue[pos-1].c.number)),next=btn('Next',()=>jump(queue[pos+1].c.number));
    prev.disabled=pos<=0;next.disabled=pos>=queue.length-1;
    const pick=select('Jump to criterion',queue.map(x=>[String(x.c.number),String(x.c.number).padStart(2,'0')+' · '+x.c.chapter]),String(r.c.number));
    pick.input.onchange=()=>{if(!canLeave()){pick.input.value=String(r.c.number);return;}jump(Number(pick.input.value));};
    add(nav,prev,E('span',(pos+1)+' of '+queue.length),next);add(editor,nav,pick.container,text(r.c.wording),r.c.instructions?text(r.c.instructions):null);
    if(tutor&&s.all_submitted)for(const l of detail.participants){const entry=s.self.find(x=>x.learner_id===l.id)?.entries[r.c.number];if(entry)add(editor,E('h3',l.login),chip(entry.status),text(entry.evidence+' '+(entry.locator||'')),text(entry.explanation),text(entry.improvement),entry.question?text('Question: '+entry.question):null);}
    if(s.all_submitted&&r.ai)add(editor,E('h3',r.ai.source==='synthetic_fixture'?'Synthetic AI fixture':'AI draft assessment'),chip(r.ai.status),text(r.ai.evidence+' '+(r.ai.locator||'')),text(r.ai.explanation),text(r.ai.improvement),text(r.ai.uncertainty||''));
    const existing=tutor?r.tutor:r.learners[0];
    const mustQuiz=!tutor&&detail.learning.questions.length>0&&detail.quiz_attempts.length===0;
    const canEdit=tutor?s.all_submitted&&!s.finalized_at:!submitted&&!s.finalized_at&&!mustQuiz;
    if(mustQuiz)add(editor,text('Complete the quiz before starting your self-assessment.'),btn('Go to quiz',()=>{tab='quiz';renderDetail();}));
    if(canEdit){
      const status=select('Assessment',[['','Choose judgement'],['meets','Voldoet'],['partly_meets','Voldoet gedeeltelijk'],['missing','Ontbreekt']],existing?.status||''),evidence=field('Supporting evidence',existing?.evidence,'textarea'),locator=field('Page or section',existing?.locator,'text',200),explanation=field('Explain judgement',existing?.explanation,'textarea'),improvement=field('Suggested improvement',existing?.improvement,'textarea'),question=field(tutor?'Feedback / mentoring question':'Question for tutor',existing?.question,'textarea',1000);
      add(editor,status.container,evidence.container,locator.container,explanation.container,improvement.container,question.container);
      editor.addEventListener('input',e=>{if(e.target!==pick.input)editorDirty=true;});
      if(tutor&&r.ai)editor.append(btn('Copy AI draft into editable tutor review',()=>{status.input.value=r.ai.status;evidence.input.value=r.ai.evidence||'';locator.input.value=r.ai.locator||'';explanation.input.value=r.ai.explanation;improvement.input.value=r.ai.improvement||'';editorDirty=true;}));
      const saveCriterion=async(advance)=>{
        const entry={number:r.c.number,status:status.input.value,evidence:evidence.input.value,locator:locator.input.value,explanation:explanation.input.value,improvement:improvement.input.value,question:question.input.value};
        await rpc(tutor?'save_tutor':'save_self',{...params(),entries:[entry]});
        // Only update local state after authoritative database success; avoid
        // downloading a large full checklist for each save on slow connections.
        if(tutor)s.tutor_entries[r.c.number]=entry;
        else {if(!s.self.length)s.self.push({learner_id:ctx.accountId,entries:{},submitted_at:null});s.self[0].entries[r.c.number]=entry;}
        editorDirty=false;
        const nextNumber=advance&&pos<queue.length-1?queue[pos+1].c.number:r.c.number;
        jump(nextNumber);ctx.msg('Criterion '+r.c.number+' saved.');
      };
      editor.append(btn('Save criterion',()=>saveCriterion(false),true));
      if(pos<queue.length-1)editor.append(btn('Save and next',()=>saveCriterion(true),true));
    }else if(existing)add(editor,E('h3',tutor?'Oordeel begeleider':'My submitted judgement'),chip(existing.status),text(existing.evidence+' '+(existing.locator||'')),text(existing.explanation),text(existing.improvement),text(existing.question||''));
    if(!tutor&&s.finalized_at&&r.tutor)add(editor,E('h3','Approved tutor judgement'),chip(r.tutor.status),text(r.tutor.explanation),text(r.tutor.improvement));
    if(tutor&&s.all_submitted){
      const owner=select('Assign improvement to',detail.participants.map(l=>[l.id,l.login])),task=field('Improvement action','','textarea'),due=field('Deadline','','date');
      add(editor,title('Improvement action'),owner.container,task.container,due.container,btn('Assign action',async()=>{await rpc('add_action',{...params(),number:r.c.number,learner_id:owner.input.value,instruction:task.input.value,due_on:due.input.value});await getDetail(detail.assignment.id,s.id);}));
    }
    root.insertBefore(editor,p);
    if(!tutor&&!submitted&&!mustQuiz)root.append(btn('Submit complete independent assessment',async()=>{await rpc('submit_self',params());await getDetail(detail.assignment.id,s.id);},true));
    if(tutor&&s.all_submitted&&!s.finalized_at){
      if(ctx.externalApproval){const p=panel('Revision-specific AI processing approval');
        add(p,text('Local simulation only: no documents are sent to any provider. The real workflow requires clearance for this specific revision. Tutor reference and learner assessments are excluded.'),
          text(externalApproval?'Approved for this revision.':'Not approved for this revision.'));
        if(externalApproval)p.append(btn('Withdraw external processing approval',async()=>{await ctx.request('assessment/external-approval',{...params(),approved:false});await getDetail(detail.assignment.id,s.id);}));
        else {const ref=field('Approval record reference (no personal information)','','text',128);let confirmed=false;
          add(p,ref.container,check('I confirm that this revision is cleared for external AI processing.',false,on=>confirmed=on),btn('Record approval',async()=>{if(!confirmed)throw new Error('Confirm approval first.');await ctx.request('assessment/external-approval',{...params(),approved:true,approval_ref:ref.input.value});await getDetail(detail.assignment.id,s.id);}));}
        root.append(p);}
      if((!ctx.externalApproval||externalApproval)&&Object.keys(s.ai).length<all.length)root.append(btn('Generate next 10 mock AI criteria',async()=>{const result=await ctx.request('assessment/ai-assess',params());await getDetail(detail.assignment.id,s.id);ctx.msg(Object.keys(detail.submission.ai).length+' of '+all.length+' AI criteria generated.');}));
      root.append(btn('Approve complete tutor assessment',async()=>{if(!window.confirm('Lock this tutor assessment for document version '+s.revision+'?'))return;await rpc('finalize',params());await getDetail(detail.assignment.id,s.id);},true));}
  }
  function renderProgress(){
    const p=panel('Version comparison and actions');const s=detail.submission;
    if(!s){p.append(text('No document yet.'));root.append(p);return;}
    const approved=s.comparison;
    if(approved.length>=2){
      const first=approved[0],last=approved[approved.length-1],rank={missing:0,partly_meets:1,meets:2},records=detail.version.criteria.filter(c=>c.active).map(c=>{const f=first.entries[c.number]?.status,l=last.entries[c.number]?.status;return {c,f,l,change:rank[l]>rank[f]?'Improved':rank[l]<rank[f]?'Weaker':rank[l]===rank[f]?'Unchanged':'Not comparable'};});
      for(const label of ['Improved','Unchanged','Weaker','Not comparable']){const count=records.filter(r=>r.change===label).length;const bar=E('progress',undefined,{max:records.length,value:count,'aria-label':label});add(p,text(label+': '+count),bar);}
      const table=E('table',undefined,{class:'assessment-table'});table.append(add(E('tr'),E('th','Criterion'),E('th','Original v'+first.revision),E('th','Latest v'+last.revision),E('th','Change')));
      for(const r of records)table.append(add(E('tr'),E('td',r.c.number+'. '+r.c.wording),add(E('td'),chip(r.f)),add(E('td'),chip(r.l)),E('td',r.change)));p.append(add(E('div',undefined,{class:'assessment-scroll'}),table));
    }else p.append(text('Upload and approve a revised version to compare progress.'));
    add(p,title('Improvement actions'));
    for(const a of s.actions){add(p,text('Criterion '+a.criterion+' · '+a.state+' · due '+a.due_on),text(a.instruction),a.reflection?text('Reflection: '+a.reflection):null);
      if(!detail.assignment.tutor&&a.state!=='closed'){const f=field('Your reflection',a.reflection,'textarea');add(p,f.container,btn('Submit reflection',async()=>{await rpc('reflect_action',{assignment_id:detail.assignment.id,submission_id:a.submission_id,action_id:a.id,reflection:f.input.value});await getDetail(detail.assignment.id,s.id);}));}
      if(detail.assignment.tutor&&a.state==='submitted')p.append(btn('Close reviewed action',async()=>{await rpc('close_action',{assignment_id:detail.assignment.id,submission_id:a.submission_id,action_id:a.id});await getDetail(detail.assignment.id,s.id);}));
    }
    p.append(btn('Export authorized assessment CSV',()=>{
      const csv=v=>{let str=String(v??'');if(/^[\s\u0000-\u001f]*[=+@-]/.test(str))str="'"+str;return '"'+str.replaceAll('"','""')+'"';};
      const table=[['Document version','Checklist version','Criterion','Chapter','Wording','Assessment','Status','Evidence','Locator','Explanation','Improvement','Question / uncertainty']];
      for(const r of rows()){
        const push=(kind,e)=>{if(e)table.push([s.revision,detail.version.version,r.c.number,r.c.chapter,r.c.wording,kind,e.status,e.evidence,e.locator,e.explanation,e.improvement,e.question||e.uncertainty]);};
        s.self.forEach(x=>push(detail.assignment.tutor?(detail.participants.find(l=>l.id===x.learner_id)?.login||'Learner'):'Self',x.entries[r.c.number]));push('AI draft',r.ai);push('Tutor',r.tutor);
      }
      saveBlob(new Blob([table.map(row=>row.map(csv).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),'ketso-assessment-v'+s.revision+'.csv');
    }));root.append(p);
  }
  return {mount,clear,canLeave};
})();
