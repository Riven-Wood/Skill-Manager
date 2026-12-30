import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {startServer} from '../src/server.mjs';
import {syncCatalog} from '../src/skill-catalog.mjs';
import {readCodexInventory} from '../src/codex-inventory.mjs';

function skill(dir,name,description='测试用途'){
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'SKILL.md');
  fs.writeFileSync(file,'---\nname: '+name+'\ndescription: '+description+'\n---\n仅供测试的私人正文');
  return {name,description,path:file,scope:'user',enabled:true};
}

async function fixture(t,inventory){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-index-')));
  const root=path.join(home,'data');
  const start=()=>startServer({root,home,watch:false,dispatch:false,inventory});
  let server=await start();
  t.after(async()=>{await server.close();fs.rmSync(home,{recursive:true,force:true})});
  const headers=()=>({'x-skillmanager-token':server.token,'content-type':'application/json'});
  const state=async()=>await (await fetch(server.url+'/api/state?view=library',{headers:headers()})).json();
  const act=async(op,view={},settings,patch={})=>{
    const {repoId='default',agentId='',revision,stamp}=view;
    const request={op,repoId,agentId,revision,stamp,settings,...patch};
    const response=await fetch(server.url+'/api/action',{method:'POST',headers:headers(),
      body:JSON.stringify({method:'skillIndex',args:[request]})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error);
    return data.result;
  };
  return {home,root,act,state,get m(){return server.manager},async restart(){await server.close();server=await start()}};
}

test('preview is read-only, publish survives a restart and only follows the edited skill identity',async t=>{
  const f=await fixture(t);
  const {m,act}=f;
  const empty=await act('get');
  assert.equal(empty.count,0);
  await assert.rejects(act('copy',empty),/没有可用技能/);
  const repo=m.repo('default');
  const one=skill(path.join(repo.path,'实务','合同','one'),'同名','合同初审');
  const two=skill(path.join(repo.path,'资料','two'),'同名','查询资料');
  m.scan();
  const [a,b]=[one,two].map(row=>m.state.skills.find(s=>s.path===path.dirname(row.path)));
  m.updatePersonal(a.id,{note:'不应出现的私人备注',displayName:'合同核对'});
  const first=await act('get');
  const extra='custom-'+randomUUID();
  const settings={domains:[{id:extra,name:'专项复核',condition:'客户要求单独复核'}],
    rules:[{id:a.id,when:'已有初稿',avoid:'尚无材料',extraDomainIds:[extra],
      links:[{id:b.id,type:'together',condition:'需要补全来源'}]}]};
  const before=m.snapshot();
  const preview=await act('preview',first,settings);
  assert.equal(preview.count,2);
  assert.equal(preview.domains.filter(d=>d.skillIds.includes(a.id)).length,2);
  assert.deepEqual(m.snapshot(),before);
  assert.ok(!fs.existsSync(path.join(f.root,'indexes')));
  const saved=await act('save',preview,settings);
  assert.deepEqual(saved.domains,preview.domains);
  const copied=await act('copy',saved);
  assert.equal(copied.revision,saved.revision);
  assert.ok(copied.text.includes(saved.path)&&copied.text.endsWith('我的任务：'));
  assert.ok(!copied.text.includes(one.path)&&!copied.overview.includes('合同核对'));
  assert.equal(fs.readFileSync(saved.path,'utf8'),preview.overview);
  for(const d of copied.domains.filter(d=>d.file)){
    const written=fs.readFileSync(path.join(path.dirname(copied.path),d.file),'utf8');
    assert.equal(written,d.text);
    assert.doesNotMatch(written,/私人备注|私人正文/);
    if(d.id===extra)assert.ok(written.includes(one.path)&&written.includes('已有初稿'));
  }
  assert.equal(m.state.skills.find(s=>s.id===a.id).useCount,before.skills.find(s=>s.id===a.id).useCount);
  assert.equal((await f.state()).skillIndexes,undefined);
  assert.deepEqual(m.state.refs,before.refs);
  assert.deepEqual(m.state.skills,before.skills);
  assert.notEqual(saved.revision,first.revision);
  await assert.rejects(act('save',first,settings),/变化|过期/);
  await f.restart();
  assert.deepEqual((await act('get')).settings,saved.settings);
  f.m.moveSkill(a.id,b.categoryId);
  f.m.updatePersonal(a.id,{displayName:'二次核对'});
  await assert.rejects(act('copy',saved),/变化/);
  const current=await act('copy',await act('get'));
  assert.ok(current.domains.find(d=>d.id===extra).text.includes('二次核对'));
  assert.ok(current.domains.find(d=>d.id===extra).text.includes('已有初稿'));
  assert.equal(f.m.skill(a.id).path,path.dirname(one.path));
  f.m.trashSkills([a.id]);
  const afterTrash=await act('get');
  assert.equal(afterTrash.count,1);
  assert.match(afterTrash.warnings.join(' '),/二次核对/);
  assert.equal(afterTrash.formerNames[a.id],'二次核对');
  assert.ok(!JSON.stringify(afterTrash.domains).includes('二次核对'));
  assert.ok(!afterTrash.domains.some(d=>d.text.includes(one.path)));
  assert.ok(!afterTrash.domains.some(d=>d.text.includes('已有初稿')));
  f.m.restoreSkills([a.id]);
  assert.ok((await act('get')).domains.some(d=>d.text.includes('已有初稿')));
});

test('a changed document, changed link or different scope cannot be published from an old preview',async t=>{
  const f=await fixture(t);
  const {m,act,home}=f;
  const source=path.join(home,'source');
  skill(path.join(source,'one'),'alpha');
  m.connectAgent('local',{sourceDirs:[source]});
  const view=await act('get',{agentId:'local'});
  const before=m.state.lastTx;
  assert.equal(view.count,1);
  await assert.rejects(act('get'),/关联|选择/);
  await assert.rejects(act('get',{agentId:'another'}),/关联|选择/);
  await assert.rejects(act('get',{repoId:'unified',agentId:'local'}),/仓库/);
  await assert.rejects(act('save',view,undefined),/设置|规则/);
  const item=m.state.skills[0],file=path.join(item.path,'SKILL.md');
  const body=fs.readFileSync(file,'utf8'),stat=fs.statSync(file);
  fs.writeFileSync(file,body.replace('私人正文','变更正文'));
  fs.utimesSync(file,stat.atime,stat.mtime);
  await assert.rejects(act('copy',view),/变化/);
  const stale=await act('get',view);
  assert.equal(stale.count,0);
  assert.match(stale.excluded[0].reason,/正文|扫描/);
  fs.writeFileSync(file,body);
  const restored=await act('get',view);
  assert.equal(restored.count,1);
  const ref=m.state.refs[0];
  fs.unlinkSync(ref.path);
  fs.mkdirSync(ref.path);
  await assert.rejects(act('save',restored,restored.settings),/变化/);
  const missing=await act('get',view);
  assert.equal(missing.count,0);
  assert.match(missing.excluded[0].reason,/入口|引用/);
  assert.equal(m.state.lastTx,before);
  assert.ok(fs.statSync(ref.path).isDirectory()&&!fs.lstatSync(ref.path).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(f.root,'indexes')));
});

test('live Codex inventory is isolated, respects disabled and partial states, and never shares plugin entries',async t=>{
  const inventory={skills:[],errors:[]};
  let fail=false;
  const f=await fixture(t,async()=>{
    if(fail)throw Error('清单服务不可用');
    return structuredClone(inventory);
  });
  const {m,act,home}=f;
  const source=path.join(home,'.codex','skills');
  const own=skill(path.join(source,'own'),'alpha');
  const extra=skill(path.join(home,'.codex','plugins','cache','store','pkg','1','skills','plugin'),'plugin');
  const inactive=skill(path.join(source,'inactive'),'disabled');
  inactive.enabled=false;
  inventory.skills.push(own,extra,inactive);
  m.connectAgent('codex',{sourceDirs:[source]});
  m.connectAgent('local',{sourceDirs:[path.join(home,'local')]});
  const peer=m.createRepo('其他仓库');
  const other=skill(path.join(peer.path,'other'),'only-peer');
  m.scan();
  inventory.skills.push(other);
  const before=m.snapshot();
  const codex=await act('get',{agentId:'codex'});
  assert.equal(codex.count,2);
  assert.deepEqual(codex.skills.filter(s=>s.readOnly).map(s=>s.name),['plugin']);
  assert.equal(codex.excluded.length,1);
  assert.ok(!JSON.stringify(codex).includes('only-peer'));
  const local=await act('get',{agentId:'local'});
  assert.deepEqual(local.skills.map(s=>s.name).sort(),['alpha','disabled']);
  assert.equal(local.count,2);
  assert.deepEqual(m.snapshot(),before);
  await assert.rejects(act('get',{agentId:'codex',repoId:peer.id}),/关联/);
  await assert.rejects(act('copy',codex,undefined,{agentId:'local'}),/变化/);
  const copied=await act('copy',codex);
  assert.ok(copied.domains.some(d=>d.text.includes(extra.path)));
  assert.deepEqual(m.state.skills,before.skills);
  assert.deepEqual(m.state.refs,before.refs);
  own.enabled=false;
  await assert.rejects(act('copy',copied),/变化/);
  assert.equal((await act('get',codex)).count,1);
  inventory.skills.splice(inventory.skills.indexOf(own),1);
  inventory.errors.push({message:'未能核验'});
  const partial=await act('get',codex);
  assert.match(partial.excluded.find(row=>row.id===m.state.skills.find(s=>s.name==='alpha').id).reason,/待确认/);
  fail=true;
  await assert.rejects(act('copy',partial),/清单/);
  assert.equal((await act('get',local)).count,2);
  fail=false;
  inventory.errors=[];
  m.setUnifiedRepos([peer.id,'default']);
  const awaiting=await act('get',{agentId:'codex',repoId:peer.id});
  assert.equal(awaiting.count,0);
  assert.match(awaiting.excluded[0].reason,/缺少共享入口/);
  syncCatalog(m,'default',inventory);
  const shared=await act('get',{agentId:'codex',repoId:peer.id});
  assert.equal(shared.count,1);
  assert.deepEqual(shared.skills.map(s=>s.name),['only-peer']);
  m.setUnifiedRepos([]);
  await assert.rejects(act('copy',shared),/关联/);
});

test('a peer must obey live Codex disable rules when using a shared repository',async t=>{
  const inventory={skills:[],errors:[]};
  const {m,home,act}=await fixture(t,async()=>structuredClone(inventory));
  const source=path.join(home,'source');
  const entry=skill(path.join(source,'shared'),'shared');
  inventory.skills.push(entry);
  m.connectAgent('codex',{sourceDirs:[source]});
  const peer=m.createRepo('其他仓库');
  m.connectAgent('peer',{sourceDirs:[path.join(home,'peer')],repoId:peer.id});
  m.setUnifiedRepos(['default',peer.id]);
  syncCatalog(m,'default',inventory);
  const before=await act('get',{agentId:'peer'});
  assert.equal(before.count,1);
  entry.enabled=false;
  await assert.rejects(act('copy',before),/变化/);
  const after=await act('get',before);
  assert.equal(after.count,0);
  assert.match(after.excluded[0].reason,/停用/);
});

test('an external namesake in a replacement directory cannot inherit a pinned rule or a dependency',async t=>{
  const inventory={skills:[],errors:[]};
  const {m,home,act}=await fixture(t,async()=>structuredClone(inventory));
  const source=path.join(home,'source'),dir=path.join(home,'external');
  inventory.skills.push(skill(path.join(source,'one'),'one'),skill(dir,'two'));
  m.connectAgent('codex',{sourceDirs:[source]});
  const view=await act('get',{agentId:'codex'});
  const a=view.skills.find(s=>!s.readOnly),b=view.skills.find(s=>s.readOnly);
  const saved=await act('save',view,{domains:[],rules:[{id:b.id,when:'仅限原资料库'},
    {id:a.id,links:[{id:b.id,type:'required',condition:'必须核对原资料库'}]}]});
  assert.equal(saved.count,2);
  fs.renameSync(dir,dir+'-old');
  inventory.skills.pop();
  assert.equal((await act('get',view)).count,0);
  inventory.skills.push(skill(dir,'two'));
  const fresh=await act('get',view);
  assert.equal(fresh.count,1);
  assert.notEqual(fresh.skills.find(s=>s.readOnly).id,b.id);
  assert.match(fresh.excluded.find(s=>s.id===a.id).reason,/必需/);
  assert.ok(!fresh.domains.some(d=>d.text.includes('原资料库')));
  fs.renameSync(dir,dir+'-new');
  fs.renameSync(dir+'-old',dir);
  const restored=await act('get',view);
  assert.equal(restored.count,2);
  assert.ok(restored.domains.some(d=>d.text.includes('仅限原资料库')));
});

test('a replaced shared entry and unregistered folders in another repository cannot become read-only choices',async t=>{
  const inventory={skills:[],errors:[]};
  const {m,home,act}=await fixture(t,async()=>structuredClone(inventory));
  const source=path.join(home,'source'),dir=path.join(source,'one');
  inventory.skills.push(skill(dir,'one'));
  m.connectAgent('codex',{sourceDirs:[source]});
  const peer=m.createRepo('第二仓库');
  m.setUnifiedRepos(['default',peer.id]);
  const [managed]=m.state.skills;
  const nested=skill(path.join(managed.path,'nested'),'nested');
  m.scan();
  inventory.skills.push(nested);
  const before=await act('get',{agentId:'codex'});
  assert.equal(before.count,2);
  fs.unlinkSync(dir);
  inventory.skills[0]=skill(dir,'未确认的替换项');
  inventory.skills.push(skill(path.join(peer.path,'new'),'另一仓库未登记项'));
  const changed=await act('get',before);
  assert.equal(changed.count,0);
  assert.doesNotMatch(JSON.stringify(changed),/另一仓库未登记项|未确认的替换项/);
  assert.ok(changed.warnings.length);
  fs.renameSync(dir,dir+'-moved');
  fs.symlinkSync(dir+'-moved',dir);
  const another=await act('get',before);
  assert.equal(another.count,0);
  assert.ok(!another.domains.some(d=>d.text.includes(dir+'-moved')));
});

if(process.env.SM_ISOLATED_CODEX==='1')test('a real Codex inventory sees no new skill after publication and a later disable blocks old index calls',async t=>{
  const f=await fixture(t,readCodexInventory);
  const {m,home,act}=f;
  assert.notEqual(home,os.homedir());
  const source=path.join(home,'.codex','skills');
  const original=skill(path.join(source,'sm-selection-original'),'sm-selection-original');
  m.connectAgent('codex',{sourceDirs:[source]});
  const read=async()=> (await readCodexInventory({home})).skills.filter(s=>s.scope==='user').map(s=>[s.name,s.path,s.enabled]).sort();
  const before=await read();
  assert.ok(before.some(([name,,enabled])=>name===original.name&&enabled));
  const launch=await act('get',{agentId:'codex'});
  const published=await act('copy',launch);
  assert.ok(fs.existsSync(published.path));
  assert.deepEqual(await read(),before);
  const shared=fs.realpathSync(original.path);
  for(const file of [original.path,shared]){
    const config='[[skills.config]]\npath = '+JSON.stringify(file)+'\nenabled = false\n';
    const configPath=path.join(home,'.codex/config.toml');
    fs.writeFileSync(configPath,config);
    await assert.rejects(act('copy',published),/变化/);
    const disabled=await act('get',launch);
    const id=disabled.skills.find(s=>s.name===original.name).id;
    assert.match(disabled.excluded.find(row=>row.id===id).reason,/停用/);
    assert.ok(!disabled.domains.some(d=>d.text.includes(shared)));
    assert.equal(fs.readFileSync(configPath,'utf8'),config);
    assert.equal(fs.realpathSync(original.path),shared);
  }
});
