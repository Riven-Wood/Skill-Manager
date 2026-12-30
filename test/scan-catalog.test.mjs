import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {startServer} from '../src/server.mjs';
import {createLibrary} from '../web/library.mjs';

function install(dir,name,description='用途') {
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'SKILL.md');
  fs.writeFileSync(file,'---\nname: '+name+'\ndescription: '+description+'\n---\n'+name+' 正文');
  return {name,description,enabled:true,path:file,scope:'user'};
}

async function fixture(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-rescan-')));
  const root=path.join(home,'data'),source=path.join(home,'.codex/skills');
  const old=install(path.join(source,'旧库','one'),'one');
  const data={skills:[old],errors:[]};
  const inventory=async()=>{
    if(data.failure)throw Error('本机清单暂不可用');
    return data;
  };
  const start=()=>startServer({home,root,watch:false,dispatch:false,inventory});
  let server=await start();
  t.after(async()=>{await server.close();fs.rmSync(home,{recursive:true,force:true})});
  const call=async(method,...args)=>{
    const r=await fetch(server.url+'/api/action',{method:'POST',headers:{'content-type':'application/json','x-skillmanager-token':server.token},body:JSON.stringify({method,args})});
    const json=await r.json();
    if(!r.ok)throw Error(json.error);
    return json.result;
  };
  await call('connectAgent','codex',{sourceDirs:[source]});
  const state=()=>server.manager.snapshot();
  const view=()=>createLibrary(state(),'default');
  return {source,old,data,home,state,view,call,scan:()=>call('scan'),restart:async()=>{await server.close();server=await start()}};
}

test('manual scan follows enabled paths across aliases, updates files and ignores embedded and disabled skills for classification',async t=>{
  const f=await fixture(t);
  const initial=f.state().skills[0];
  await f.call('updatePersonal',initial.id,{favorite:true,displayName:'个人名称'});
  const nested=install(path.join(initial.path,'vendor','nested'),'nested');
  const extra=install(path.join(f.source,'two'),'two');
  const system=install(path.join(f.home,'.codex/skills/.system/private'),'private');
  f.data.skills=[{...f.old,path:fs.realpathSync(f.old.path),enabled:false},nested,{...extra,enabled:false},{...system,scope:'system'}];
  const first=await f.scan();
  assert.equal(first.summary.disabled,2);
  assert.equal(first.summary.available,1);
  assert.deepEqual(f.view().items.map(i=>i.name),['nested']);
  assert.equal(f.view().items[0].source,'external');
  assert.ok(f.state().jobs.every(j=>j.status!=='pending'));
  assert.equal(f.state().skills.length,2);
  f.data.skills[0].enabled=true;
  f.data.skills[2].enabled=true;
  const summary=(await f.scan()).summary;
  assert.equal(summary.added,0);
  assert.equal(summary.enabled,2);
  assert.equal(summary.available,3);
  assert.equal(f.state().jobs.filter(j=>j.status==='pending').length,1);
  install(path.dirname(f.old.path),'one-new','新版本');
  assert.equal((await f.scan()).summary.updated,1);
  const after=f.state().skills.find(s=>s.id===initial.id);
  assert.deepEqual([after.name,after.description,after.categoryId,after.displayName,after.favorite],['one-new','新版本',initial.categoryId,'个人名称',true]);
  assert.equal((await f.scan()).summary.updated,0);
});

test('plugin skills follow only the host-listed version and retain favorites without writing to the plugin',async t=>{
  const f=await fixture(t);
  function plugin(version) {
    const base=path.join(f.home,'.codex/plugins/cache/source/pkg',version);
    const item=install(path.join(base,'skills','search'),'search','检索');
    fs.mkdirSync(path.join(base,'.codex-plugin'));
    fs.writeFileSync(path.join(base,'.codex-plugin/plugin.json'),JSON.stringify({version,interface:{displayName:'类案裁判规则检索'}}));
    return {...item,pluginId:'pkg@source',name:'pkg:search'};
  }
  const original=plugin('1.0.0');
  f.data.skills.push(original);
  await f.scan();
  const item=f.state().catalog.items[0];
  assert.equal(item.version,'1.0.0');
  assert.equal(item.readOnly,true);
  assert.equal(f.view().results({category:'all',query:'类案',searchScope:'library'})[0].id,item.id);
  await f.call('recordUsage',item.id);
  await f.call('updatePersonal',item.id,{favorite:true});
  await assert.rejects(f.call('editSkill',item.id,'changed'));
  await assert.rejects(f.call('moveSkill',item.id,null));
  await assert.rejects(f.call('updatePersonal',item.id,{displayName:'改名'}));
  f.data.skills[1]=plugin('2.0.0');
  assert.equal((await f.scan()).summary.updated,1);
  const changed=f.state().catalog.items[0];
  assert.equal(changed.id,item.id);
  assert.ok(changed.favorite&&changed.lastUsedAt);
  assert.ok(changed.path.endsWith('2.0.0/skills/search'));
  assert.equal(f.state().refs.length,1);
  await f.restart();
  f.data.failure=true;
  assert.match((await f.scan()).warning,/保留上次/);
  assert.equal(f.state().catalog.items[0].id,item.id);
  f.data.failure=false;
  f.data.skills=[f.old];
  assert.equal((await f.scan()).summary.removed,1);
  assert.equal(f.state().catalog.warning,undefined);
  assert.equal(f.state().catalog.items.length,0);
  assert.ok(fs.readFileSync(original.path,'utf8').includes('search 正文'));
});

test('a removed Codex link does not block unrelated imports, recreate that link or erase the retained copy',async t=>{
  const f=await fixture(t);
  const skill=f.state().skills[0];
  const current=install(path.join(f.source,'new'),'new');
  fs.unlinkSync(path.dirname(f.old.path));
  f.data.skills=[current];
  const {summary}=await f.scan();
  assert.equal(summary.available,1);
  assert.equal(summary.missing,1);
  assert.equal(f.state().referenceIssues.length,1);
  assert.equal(fs.existsSync(path.dirname(f.old.path)),false);
  assert.ok(fs.existsSync(path.join(skill.path,'SKILL.md')));
  assert.equal(f.view().items[0].name,'new');
  assert.equal(f.state().skills.length,2);
});
