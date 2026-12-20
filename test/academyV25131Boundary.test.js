import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import express from 'express';
import {createAcademyHostBoundary,createProductionStaffPilotBoundary,STAFF_PILOT_PREFIX as PREFIX} from '../api/productionStaffPilotBoundary.js';

test('Academy email navigation opens public HTML only; API and legacy boundaries remain closed',async t=>{
  const host='academy.example.invalid',origin='https://'+host;
  const env={KETSO_STAFF_PILOT_RELEASE_APPROVED:'true',KETSO_STAFF_PILOT_ENABLED:'true',KETSO_STAFF_PILOT_READY:'true',KETSO_STAFF_MFA_REQUIRED:'true',KETSO_STAFF_ASSESSMENT_ENABLED:'true',
    KETSO_STAFF_PUBLIC_ORIGIN:origin,KETSO_STAFF_TARGET_DATABASE:'fixture',KETSO_STAFF_TARGET_DB_HOST:'127.0.0.1',KETSO_STAFF_TARGET_DB_PORT:'5432',
    KETSO_ACADEMY_DATABASE_URL:'postgresql://ketso_academy_app@127.0.0.1:5432/fixture',KETSO_STAFF_MFA_KEY:randomBytes(32).toString('hex')};
  const app=express();
  app.use(createAcademyHostBoundary({env,host}));
  app.use(PREFIX,createProductionStaffPilotBoundary({env}));
  app.get('/health',(_q,r)=>r.json({ok:true}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const request=(path,headers={},method='GET')=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path,method,headers:{Host:host,...headers}},res=>{
      const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });req.on('error',reject);req.end();
  });
  const nav={'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'};
  for(const path of ['/',PREFIX+'/workspace']){
    const page=await request(path,nav);
    assert.equal(page.status,200);
    assert.match(page.body.toString(),/ketso-logo\.webp/);
    assert.match(page.headers['content-security-policy'],/img-src 'self'/);
    assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);
    assert.match(page.headers['content-security-policy'],/script-src 'self'/);
    assert.equal(page.headers['referrer-policy'],'no-referrer');
    assert.equal(page.headers['cache-control'],'no-store');
    assert.equal((await request(path,{...nav,'Sec-Fetch-Dest':'iframe'})).status,403);
    assert.equal((await request(path,{...nav,'Sec-Fetch-Mode':'cors'})).status,403);
    assert.equal((await request(path,{...nav,Origin:'https://mail.example.invalid'})).status,403);
    assert.equal((await request(path,nav,'HEAD')).status,403);
    assert.equal((await request(path,nav,'POST')).status,403);
    assert.equal((await request(path+'?code=fixture',nav)).status,400);
  }
  for(const path of ['/auth-config','/accounts','/scope','/me','/proposal-draft','/workspace.js','/workspace.css','/assessment.js','/ketso-logo.webp'])
    assert.equal((await request(PREFIX+path,nav)).status,403,path);
  for(const path of ['/login','/claim','/code-info','/invite','/reset','/assessment/rpc','/assign','/disable'])
    assert.equal((await request(PREFIX+path,{...nav,Origin:origin,'Content-Type':'application/json'},'POST')).status,403,path);
  const logo=await request(PREFIX+'/ketso-logo.webp',{'Sec-Fetch-Site':'same-origin'});
  assert.equal(logo.status,200);
  assert.match(logo.headers['content-type'],/^image\/webp/);
  assert.deepEqual(logo.body,await readFile(new URL('../api/staff-pilot-ui/ketso-logo.webp',import.meta.url)));
  assert.equal((await request('/',{'Sec-Fetch-Site':'none'})).status,200);
  assert.equal((await request(PREFIX+'/auth-config',{'Sec-Fetch-Site':'same-origin'})).status,200);
  assert.equal((await request(PREFIX+'/workspace',{...nav,Host:'legacy.example.invalid'})).status,403);
  assert.equal((await request('/health')).status,404);
  assert.equal((await request('/health',{Host:'legacy.example.invalid'})).status,200);
});
