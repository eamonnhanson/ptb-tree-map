import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const script=await readFile(new URL('../api/staff-pilot-ui/assessment.js',import.meta.url),'utf8');
// Minimal DOM fixture for verifying the actual role-dependent render function;
// browser layout and full interaction remain covered by the Chromium rehearsal.
class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.hidden=true;this.textContent='';}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(name,value){this[name]=value;}
}
function all(node){return [node,...node.children.flatMap(all)];}
async function render(role,assignments=[]){
  const root=new Element('section');
  const window={};
  vm.runInNewContext(script,{window,document:{createElement:tag=>new Element(tag),getElementById:()=>root}});
  await window.KetsoAssessment.mount({role,learningOnly:true,learners:[],request:async(route,body)=>{
    assert.equal(route,'assessment/rpc');assert.equal(body.action,'list');
    return {data:{assignments,versions:[],materials:[]}};
  },msg:e=>assert.fail(e)});
  assert.equal(root.hidden,false);
  return all(root);
}
test('Unassigned learner sees a truthful empty training state and no management actions',async()=>{
  const els=await render('learner');
  assert.ok(els.some(e=>e.tagName==='h2'&&e.textContent==='Mijn trainingen'));
  assert.ok(els.some(e=>e.textContent.includes('nog geen training toegewezen')));
  assert.equal(els.filter(e=>e.tagName==='button').length,0);
  assert.ok(!els.some(e=>e.textContent==='Trainingen beheren'));
});
test('Assigned learner sees only the assigned training',async()=>{
  const els=await render('learner',[{id:'fixture-assignment',title:'Oefentraining'}]);
  assert.ok(els.some(e=>e.tagName==='button'&&e.textContent==='Oefentraining'));
  assert.ok(!els.some(e=>e.textContent.includes('nog geen training toegewezen')));
  assert.ok(!els.some(e=>e.textContent==='Trainingen beheren'));
});
test('Tutor and administrator see checklist creation and assignment management',async()=>{
  for(const role of ['tutor','admin']){
    const els=await render(role);
    for(const text of ['Trainingen beheren','Checklist maken','Opdracht maken','Concepttraining voorstellen schrijven toevoegen'])
      assert.ok(els.some(e=>e.textContent===text),role+': '+text);
    assert.ok(!els.some(e=>e.textContent==='Mijn trainingen'));
    assert.ok(!els.some(e=>e.tagName==='input'&&e.type==='file'));
  }
});
