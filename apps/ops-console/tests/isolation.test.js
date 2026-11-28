import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { outsideOps } from "../scripts/isolation.mjs";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("isolation policy rejects backend, SQL and mixed changes", () => {
 assert.deepEqual(outsideOps(['apps/ops-console/frontend/app.js']),[]);
 for(const file of ['server.js','docs/sql/029_academy_enrollment_concurrency.sql','api/academyPortal.js'])
  assert.deepEqual(outsideOps(['apps/ops-console/frontend/app.js',file]),[file]);
});

test("independent Netlify directories cannot publish root applications", () => {
  const config = readFileSync(path.join(appRoot, "netlify.toml"), "utf8");
  assert.match(config, /publish = "dist"/);
  assert.match(config, /functions = "functions"/);
  assert.match(config, /edge_functions = "edge-functions"/);
  assert.doesNotMatch(config, /frontend\/automation-dashboard|\.\.\/\.\.\/frontend|\.\.\/\.\.\/netlify/);
});

test("new API contains only read-only SQL transaction and SELECT queries", () => {
  const repository = readFileSync(path.join(appRoot, "functions/_shared/repository.js"), "utf8");
  const database = readFileSync(path.join(appRoot, "functions/_shared/db.js"), "utf8");
  assert.match(database, /BEGIN READ ONLY/);
  assert.doesNotMatch(`${repository}\n${database}`, /\b(insert|update|delete|drop|alter|truncate|grant|revoke)\b/i);
});

test('Git isolation inspection detects allowed, mixed and committed backend changes', async()=>{
 const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {execFileSync}=await import('node:child_process');
 const {inspectIsolation}=await import('../scripts/isolation.mjs');
 const root=mkdtempSync(path.join(tmpdir(),'ketso-isolation-'));
 const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
 try{
  git('init');git('config','user.name','Synthetic Test');git('config','user.email','synthetic@example.invalid');
  mkdirSync(path.join(root,'apps/ops-console'),{recursive:true});
  writeFileSync(path.join(root,'apps/ops-console/test.txt'),'base');writeFileSync(path.join(root,'server.js'),'base');
  git('add','.');git('commit','-m','synthetic baseline');git('update-ref','refs/remotes/origin/main','HEAD');
  writeFileSync(path.join(root,'apps/ops-console/test.txt'),'ops change');
  assert.deepEqual(outsideOps(inspectIsolation(root).workingFiles),[]);
  writeFileSync(path.join(root,'server.js'),'backend change');
  assert.deepEqual(outsideOps(inspectIsolation(root).workingFiles),['server.js']);
  git('add','.');git('commit','-m','mixed changes');
  assert.deepEqual(outsideOps(inspectIsolation(root).branchFiles),['server.js']);
 }finally{rmSync(root,{recursive:true,force:true});}
});
