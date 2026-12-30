import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {startServer} from '../src/server.mjs';

const body = text => '---\nname: shared\ndescription: 共享编辑\n---\n' + text;

async function setup(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '技能 编辑-')));
  const server = await startServer({root:path.join(home,'data'),home,watch:false,dispatch:false});
  t.after(async () => {
    await server.close();
    fs.rmSync(home,{recursive:true,force:true});
  });
  const folder = path.join(home,'agent','shared');
  fs.mkdirSync(folder,{recursive:true});
  const file = path.join(folder,'SKILL.md');
  fs.writeFileSync(file,body('初稿'),{mode:0o600});
  server.manager.connectAgent('test',{sourceDirs:[path.dirname(folder)]});
  const {id} = server.manager.state.skills[0];
  const headers = {'x-skillmanager-token':server.token,'content-type':'application/json'};
  const read = async () => (await fetch(server.url+'/api/skill?id='+id,{headers})).json();
  const save = (text, version) => fetch(server.url+'/api/action',{
    method:'POST',headers,body:JSON.stringify({method:'editSkill',args:[id,body(text),version]})
  });
  return {file,read,save};
}

test('a stale editor cannot overwrite an external edit before the next scan',async t=>{
  const {file,read,save} = await setup(t);
  const draft = await read();
  fs.writeFileSync(file,body('外部编辑'));
  const response = await save('旧窗口',draft.version);
  assert.equal(fs.readFileSync(file,'utf8'),body('外部编辑'));
  assert.match((await response.json()).error,/正文已变化/);
  assert.equal(response.status,409);
  const latest = await read();
  assert.notEqual(latest.version,draft.version);
  assert.equal((await save('合并后的正文',latest.version)).status,200);
  assert.equal(fs.statSync(file).mode & 0o777,0o600);
  assert.equal(fs.readFileSync(file,'utf8'),body('合并后的正文'));
});

test('only one of two editors can save against the same version',async t=>{
  const {file,read,save} = await setup(t);
  const [a,b] = await Promise.all([read(),read()]);
  const responses = await Promise.all([save('甲',a.version),save('乙',b.version)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  assert.equal(fs.readFileSync(file,'utf8'),body(responses[0].ok?'甲':'乙'));
});

test('a partially saved external document remains untouched even if its YAML is incomplete',async t=>{
  const {file,read,save} = await setup(t);
  const {version} = await read();
  const incomplete = '---\nname: shared\ndescr';
  fs.writeFileSync(file,incomplete);
  assert.equal((await save('完成',version)).status,409);
  assert.equal(fs.readFileSync(file,'utf8'),incomplete);
});
