import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {gzipSync} from 'node:zlib';
test('patched Express dependencies preserve request parsing and reject malformed bodies safely',async()=>{
 const app=express();app.use(express.json());app.use(express.urlencoded({extended:true}));
 app.post('/parse',(req,res)=>res.json({body:req.body,ip:req.ip}));app.get('/health',(_req,res)=>res.json({ok:true}));
 app.use((err,_req,res,_next)=>res.status(err.status||400).json({error:'Invalid request'}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const url='http://127.0.0.1:'+server.address().port;
 const post=(body,headers)=>fetch(url+'/parse',{method:'POST',body,headers,signal:AbortSignal.timeout(5000)});
 try{
  let r=await post('{"name":"Synthetic"}',{'Content-Type':'application/json','X-Forwarded-For':'203.0.113.10'});
  assert.equal(r.status,200);let data=await r.json();assert.equal(data.body.name,'Synthetic');assert.equal(data.ip,'127.0.0.1');
  r=await post('student[name]=Synthetic&courses[]=one&courses[]=two',{'Content-Type':'application/x-www-form-urlencoded'});data=await r.json();assert.deepEqual(data.body.courses,['one','two']);assert.equal(data.body.student.name,'Synthetic');
  r=await post(JSON.stringify({text:'x'.repeat(110000)}),{'Content-Type':'application/json'});assert.equal(r.status,413);
  r=await post(Buffer.concat([gzipSync('{"name":"Synthetic"}'),Buffer.from('invalid trailing bytes')]),{'Content-Type':'application/json','Content-Encoding':'gzip'});assert.ok(r.status>=400&&r.status<500);
  assert.deepEqual(await (await fetch(url+'/health')).json(),{ok:true});
 }finally{await new Promise(r=>server.close(r));}
});
