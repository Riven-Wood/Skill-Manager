import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {startServer} from '../src/server.mjs';
import {readCodexInventory} from '../src/codex-inventory.mjs';
import {metadata} from '../src/skill-files.mjs';

const scope={repoId:'default',agentId:'codex'};
function createSkill(dir,name){
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: 复核订单的数量和单价\n---\n请复算后报告差额。');
}
async function fixture(t,native=false){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"sm-entry's ")));
  assert.notEqual(home,os.homedir());
  const root=path.join(home,'store'),source=path.join(home,'.codex','skills');
  const original=path.join(source,'sm-tally');
  createSkill(original,'sm-tally');
  const flags={};
  const inventory=async options=>{
    if(flags.offline)throw Error('离线测试');
    if(native)return readCodexInventory(options);
    const skills=fs.readdirSync(source).flatMap(name=>{
      if(name===flags.missing)return [];
      const dir=path.join(source,name),info=metadata(dir);
      return [{path:path.join(dir,'SKILL.md'),scope:'user',name:info.name,
        description:info.description,enabled:name!==flags.disabled}];
    });
    return {skills,errors:flags.partial?[{path:'',message:'载入失败'}]:[]};
  };
  const start=()=>startServer({root,home,inventory,watch:false,dispatch:false});
  let server=await start();
  t.after(async()=>{await server?.close();fs.rmSync(home,{recursive:true,force:true})});
  const call=async(method,...args)=>{
    const response=await fetch(server.url+'/api/action',{method:'POST',
      headers:{'x-skillmanager-token':server.token,'content-type':'application/json'},
      body:JSON.stringify({method,args})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    return data.result;
  };
  server.manager.updatePreferences({autoClassify:false,autoDiscover:false});
  await call('connectAgent','codex',{sourceDirs:[source]});
  const index=(op='get',options={})=>call('skillIndex',{op,...scope,...options});
  const act=(op,options={})=>call('domainEntry',{op,...scope,...options});
  const first=await index();
  const domainId=first.domains.find(d=>d.file).id;
  const settings={rules:[],domains:[{id:domainId,condition:'对订单的总价进行核算时使用。'}]};
  const {stamp,revision}=await index('save',{stamp:first.stamp,revision:first.revision,settings});
  const request={stamp,revision,domainId};
  const plan=await act('preview',request);
  const install=async()=>{
    const {entries}=await act('install',{...request,token:plan.token});
    return entries[0];
  };
  const withdraw=async id=>{
    const preview=await act('preview',{id});
    return act('withdraw',{id,token:preview.token});
  };
  const cli=id=>promisify(execFile)(process.execPath,[fileURLToPath(new URL('../src/cli.mjs',import.meta.url)),'domain',id],
    {env:{...process.env,SKILLMANAGER_ROOT:root},timeout:30000});
  return {home,root,original,source,flags,plan,request,call,act,index,settings,install,withdraw,cli,
    get manager(){return server.manager},async stop(){await server.close()},async restart(){await server.close();server=await start()}};
}

test('a domain entry is opt-in, stays separate after rescans and restart, and resolves only a verified manual',async t=>{
  const f=await fixture(t);
  const {act,plan,index,request}=f;
  assert.ok(!fs.existsSync(plan.path));
  assert.equal((await act('list')).entries.length,0);
  assert.equal(path.dirname(plan.path),f.source);
  assert.ok(fs.existsSync(plan.manual));
  const shared=fs.realpathSync(f.original);
  await assert.rejects(act('install',request),/预览|确认/);
  await assert.rejects(act('preview',{...request,stamp:'stale'}),/变化|重新/);
  await assert.rejects(act('preview',{...request,agentId:'other'}),/Codex|范围/);
  await assert.rejects(act('preview',{...request,directory:f.home}),/参数/);
  const entry=await f.install();
  assert.equal(entry.status,'可使用');
  assert.equal(entry.path,plan.path);
  assert.equal(entry.manual,plan.manual);
  assert.equal(f.manager.publicState().domainEntries,undefined);
  const body=fs.readFileSync(path.join(plan.path,'SKILL.md'),'utf8');
  assert.ok(body.includes('domain '+entry.id)&&!body.includes(entry.manual));
  assert.equal((await f.cli(entry.id)).stdout.trim(),plan.manual);
  assert.throws(()=>f.manager.connectAgent('other',{sourceDirs:[f.source]}),/领域入口/);
  assert.ok(!f.manager.state.agents.some(a=>a.id==='other'));
  await assert.rejects(f.install(),/已发布|已登记|重复/);
  await f.call('scan');
  await f.restart();
  await f.call('scan');
  assert.equal((await act('list')).entries[0].status,'可使用');
  assert.deepEqual(f.manager.state.skills.map(s=>s.name),['sm-tally']);
  assert.equal(f.manager.state.refs.length,1);
  assert.equal(f.manager.state.catalog.items.length,0);
  assert.equal((await index()).stamp,request.stamp);
  assert.equal(fs.realpathSync(f.original),shared);
  fs.appendFileSync(plan.manual,'\n用户补充');
  await assert.rejects(f.cli(entry.id),/索引目录|手册/);
  assert.ok((await act('list')).entries[0].issue);
  f.flags.offline=true;
  assert.ok((await act('list')).issue);
  assert.deepEqual((await f.withdraw(entry.id)).entries,[]);
  assert.equal(fs.existsSync(plan.path),false);
  assert.ok(fs.readFileSync(plan.manual,'utf8').endsWith('用户补充'));
  assert.equal(fs.realpathSync(f.original),shared);
  await assert.rejects(f.cli(entry.id),/不存在|撤下/);
  await f.stop();
  await assert.rejects(f.cli(entry.id),/启动|打开/);
  assert.ok(!fs.existsSync(path.join(f.root,'service.json')));
});

test('an enabled entry cannot bypass current inventory, domain changes or stale receipts',async t=>{
  const f=await fixture(t);
  const {flags,act,index,request,settings}=f;
  const entry=await f.install();
  const resolve=()=>act('resolve',{id:entry.id});
  flags.disabled=entry.name;
  await assert.rejects(resolve(),/停用/);
  assert.equal((await act('list')).entries[0].status,'已停用');
  delete flags.disabled;
  flags.missing=entry.name;
  await assert.rejects(resolve(),/未识别/);
  delete flags.missing;
  flags.partial=true;
  await assert.rejects(resolve(),/不完整|无法核对/);
  delete flags.partial;
  flags.disabled='sm-tally';
  await assert.rejects(resolve(),/手册|可用技能/);
  delete flags.disabled;
  assert.equal(await resolve(),entry.manual);
  const edited={...settings,domains:[{id:request.domainId,condition:'另一种条件'}]};
  await index('save',{stamp:request.stamp,revision:request.revision,settings:edited});
  await assert.rejects(resolve(),/条件|重新发布/);
  const preview=await act('preview',{id:entry.id});
  const target=fs.realpathSync(entry.path);
  fs.unlinkSync(entry.path);
  createSkill(entry.path,entry.name);
  await assert.rejects(act('withdraw',{id:entry.id,token:preview.token}),/变化|预览|确认/);
  const second=await act('preview',{id:entry.id});
  assert.ok(second.effects.some(s=>s.includes('保留')));
  await f.withdraw(entry.id);
  assert.ok(fs.lstatSync(entry.path).isDirectory());
  assert.ok(fs.existsSync(target));
  await f.call('scan');
  assert.equal((await index()).skills.filter(s=>s.name===entry.name).length,1);
});

if(process.env.SM_ISOLATED_CODEX==='1')test('Codex discovers the real native link without adding a managed or external alias to the guide',async t=>{
  const f=await fixture(t,true);
  const {home,call,plan}=f;
  const native=async()=>(await readCodexInventory({home})).skills.filter(s=>s.scope==='user');
  const before=await native();
  const entry=await f.install();
  assert.equal(entry.status,'可使用',entry.issue);
  assert.deepEqual((await native()).map(s=>s.name).sort(),[...before.map(s=>s.name),entry.name].sort());
  const other=path.join(home,'.agents','skills','other-name');
  fs.mkdirSync(path.dirname(other),{recursive:true});
  fs.symlinkSync(fs.realpathSync(entry.path),other,'dir');
  for(const onlyExternal of [false,true]){
    if(onlyExternal)fs.renameSync(entry.path,path.join(home,'temporarily-moved'));
    await call('scan');
    const index=await f.index();
    assert.equal(index.skills.length,1);
    assert.equal(index.skills[0].name,'sm-tally');
    assert.ok((await native()).some(s=>s.enabled&&s.name===entry.name));
    assert.deepEqual(f.manager.state.catalog.items,[]);
    assert.equal(f.manager.state.skills.length,1);
    assert.equal(f.manager.state.refs.length,1);
    assert.ok(!index.domains.some(d=>d.text.includes(entry.name)||d.text.includes(fs.realpathSync(other))));
    if(onlyExternal)await assert.rejects(f.cli(entry.id),/链接|替换|入口|移动/);
  }
  fs.renameSync(path.join(home,'temporarily-moved'),entry.path);
  fs.unlinkSync(other);
  assert.equal((await f.cli(entry.id)).stdout.trim(),entry.manual);
  const file=fs.realpathSync(path.join(entry.path,'SKILL.md'));
  fs.writeFileSync(path.join(home,'.codex','config.toml'),'[[skills.config]]\npath = '+JSON.stringify(file)+'\nenabled = false\n');
  await assert.rejects(f.cli(entry.id),/停用/);
  await f.withdraw(entry.id);
  assert.ok(!fs.existsSync(plan.path));
  assert.deepEqual((await native()).map(s=>s.name),before.map(s=>s.name));
});
