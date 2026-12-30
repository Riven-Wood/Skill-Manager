import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Manager} from '../src/core.mjs';
import {syncCatalog,catalogWarning} from '../src/skill-catalog.mjs';
import {skillIndex} from '../src/skill-index.mjs';
import {previewDetach,detachAgent} from '../src/detach.mjs';
import {planEntry,installEntry,inspectEntry,withdrawEntry} from '../src/domain-entries.mjs';

const row=dir=>({name:'same',description:'同名',scope:'user',enabled:true,path:path.join(dir,'SKILL.md')});
function write(dir,body){
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(row(dir).path,'---\nname: same\ndescription: 同名\n---\n'+body);
  return row(dir);
}

function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-entries-')));
  const root=path.join(home,'data'),source=path.join(home,'.codex/skills');
  let manager=new Manager({root,home});
  t.after(()=>{manager.close();fs.rmSync(home,{recursive:true,force:true})});
  const repoId=manager.defaultRepoId;
  manager.connectAgent('codex',{sourceDirs:[source],repoId});
  function publish(repo=repoId){
    const id=randomUUID(),target=path.join(root,'domain-entries',id);
    const entry={id,target,repoId:repo,agentId:'codex',domainId:'uncategorized',domainName:'未分类',
      name:'same',path:path.join(source,'same'),manual:path.join(root,'indexes','manual.md'),condition:'同名'};
    write(target,'自动生成');
    fs.symlinkSync(target,entry.path);
    manager.tx(()=>{manager.state.domainEntries=[entry]});
    return entry;
  }
  return {manager,home,root,repoId,source,publish,restart(){
    manager.close();
    manager=new Manager({root,home});
    return manager;
  }};
}

test('多条链接指向同一领域入口时不导入、不分类、不共享，保留同名的用户技能',t=>{
  const f=fixture(t),{home,source,repoId}=f,entry=f.publish();
  const alias=path.join(source,'alias'),peer=path.join(home,'peer');
  fs.symlinkSync(entry.path,alias);
  const local=write(path.join(source,'user'),'用户正文');
  f.manager.inventoryScan=true;
  f.manager.connectAgent('other',{sourceDirs:[peer]});
  const m=f.restart();
  m.scan({inventoryScan:true});
  syncCatalog(m,repoId,{skills:[row(alias),row(entry.target),row(entry.path),local]});
  const state=m.snapshot();
  assert.equal('domainEntries' in state,false);
  assert.deepEqual(state.skills.map(s=>s.slug),['user']);
  assert.deepEqual(state.catalog.items,[]);
  assert.deepEqual(state.jobs.map(j=>j.skillId),[state.skills[0].id]);
  assert.deepEqual(fs.readdirSync(peer),['user']);
  assert.equal(fs.readlinkSync(entry.path),entry.target);
  assert.equal(fs.readlinkSync(alias),entry.path);
  assert.deepEqual(m.claim('codex','session').skills.map(s=>s.id),[state.skills[0].id]);
});

test('同步工具把已登记的入口变成普通副本后，撤下和重启也不将这些副本收录为技能',t=>{
  const f=fixture(t),{manager:m,home,repoId,source}=f;
  const info={repoId,agentId:'codex',domainId:'uncategorized',domainName:'核对',name:'same',
    manual:path.join(home,'手册.md'),condition:'需要核对时',directory:source,command:"'node' 'cli.mjs' domain"};
  const entry=installEntry(m,info,planEntry(m,info).token);
  const genuine=write(path.join(source,'real-skill'),'同名的用户原件');
  const managed=path.join(source,'copy'),local=path.join(home,'.agents','skills','external');
  const repoCopy=path.join(m.repo(repoId).path,'额外副本');
  for(const dir of [managed,local,repoCopy])fs.cpSync(entry.target,dir,{recursive:true});
  const inventory={skills:[genuine,row(managed),row(local),row(entry.path)]};
  const check=(manager,rows)=>{
    manager.scan({inventoryScan:true});
    syncCatalog(manager,repoId,rows);
    const guide=skillIndex(manager,{op:'get',repoId,agentId:'codex'},rows);
    assert.deepEqual(manager.state.skills.map(s=>s.slug),['real-skill']);
    assert.equal(manager.state.catalog.items.length,0);
    assert.equal(guide.skills.length,1);
    assert.ok(guide.domains.some(d=>d.text.includes('real-skill')));
    assert.ok(!guide.domains.some(d=>d.text.includes(local)||d.text.includes(managed)));
    for(const dir of [managed,local,repoCopy])assert.ok(fs.lstatSync(dir).isDirectory());
  };
  check(m,inventory);
  withdrawEntry(m,entry,inspectEntry(m,entry).token);
  const restarted=f.restart();
  check(restarted,{skills:inventory.skills.slice(0,3)});
  assert.equal(restarted.publicState().retiredDomainEntries,undefined);
  const replacement=write(local,'同名但已改变用途的独立用户技能');
  syncCatalog(restarted,repoId,{skills:[genuine,replacement]});
  assert.equal(restarted.state.catalog.items.length,1);
  assert.equal(restarted.state.catalog.items[0].path,local);
});

test('临时索引和普通清单按实际文件识别入口，保留同名的外部技能和插件',t=>{
  const {manager:m,home,repoId,publish}=fixture(t),entry=publish();
  const external=write(path.join(home,'external'),'外部正文');
  const plugin={...write(path.join(home,'plugin'),'插件正文'),pluginId:'same@local'};
  const other=path.join(home,'alias');
  fs.mkdirSync(other);
  fs.symlinkSync(row(entry.target).path,row(other).path);
  const inventory={skills:[row(entry.path),row(entry.target),row(other),external,plugin]};
  const scope=skillIndex(m,{op:'get',repoId,agentId:'codex'},inventory);
  assert.deepEqual(scope.skills.map(s=>s.path).sort(),[path.dirname(external.path),path.dirname(plugin.path)]);
  assert.equal(m.state.catalog,undefined);
  syncCatalog(m,repoId,inventory);
  assert.deepEqual(m.state.catalog.items.map(s=>s.source).sort(),['external','plugin']);
  assert.equal(m.state.catalog.items.every(s=>s.name===entry.name),true);
});

test('登记丢失、清单部分失败或读取失败均不恢复私有目录内的入口',t=>{
  const {manager:m,home,repoId,publish}=fixture(t),entry=publish();
  const outside=write(path.join(home,'outside'),'原有技能');
  const previous={id:'stale',name:entry.name,path:entry.target,repoId,readOnly:true};
  m.tx(()=>{delete m.state.domainEntries});
  m.scan();
  assert.deepEqual(m.state.skills,[]);
  syncCatalog(m,repoId,{skills:[row(entry.path),outside]});
  m.state.catalog.items.push(previous);
  syncCatalog(m,repoId,{skills:[],errors:[{message:'部分失败'}]});
  assert.deepEqual(m.state.catalog.items.map(s=>s.path),[path.dirname(outside.path)]);
  m.state.catalog.items.push(previous);
  catalogWarning(m,repoId,'本次读取失败');
  assert.deepEqual(m.state.catalog.items.map(s=>s.path),[path.dirname(outside.path)]);
});

test('曾发布入口的位置由外部技能接管后，清单与扫描仍能识别该技能',t=>{
  const {manager:m,home,repoId,publish}=fixture(t),entry=publish();
  fs.unlinkSync(entry.path);
  const external=path.join(home,'outside');
  write(external,'外部接管');
  fs.symlinkSync(external,entry.path);
  syncCatalog(m,repoId,{skills:[row(entry.path),row(entry.target)]});
  assert.deepEqual(m.state.catalog.items.map(s=>s.path),[external]);
  m.scan();
  syncCatalog(m,repoId,{skills:[row(entry.path),row(entry.target)]});
  assert.equal(m.state.skills.length,1);
  assert.match(m.readSkill(m.state.skills[0].id),/外部接管/);
  assert.equal(m.state.skills[0].codexStatus,'enabled');
  assert.deepEqual(m.state.catalog.items,[]);
});

test('私有目录被替换为链接时，不把链接指向的外部目录当作受控根',t=>{
  const {manager:m,home,repoId,publish}=fixture(t),entry=publish();
  const parent=path.dirname(entry.target),external=path.join(home,'outside');
  fs.renameSync(parent,parent+'-original');
  fs.symlinkSync(external,parent);
  const replacement=write(path.join(external,entry.id),'接管');
  const unrelated=write(path.join(external,'another'),'独立');
  syncCatalog(m,repoId,{skills:[replacement,row(entry.path),unrelated]});
  assert.deepEqual(m.state.catalog.items.map(s=>s.path).sort(),[path.dirname(replacement.path),path.dirname(unrelated.path)].sort());
});

test('大小写不敏感的磁盘按同一私有目录识别不同写法',t=>{
  const {manager:m,root,repoId,publish}=fixture(t);
  fs.mkdirSync(path.join(root,'Domain-Entries'));
  if(!fs.existsSync(path.join(root,'domain-entries')))return t.skip('磁盘区分大小写');
  const entry=publish();
  m.scan();
  syncCatalog(m,repoId,{skills:[row(entry.path),row(fs.realpathSync.native(entry.target))]});
  assert.deepEqual(m.state.skills,[]);
  assert.deepEqual(m.state.catalog.items,[]);
});

test('领域入口断开或丢失时仍能共享同名技能，保留原位置供撤下',t=>{
  const {manager:m,source,repoId,publish}=fixture(t),entry=publish();
  fs.renameSync(entry.target,entry.target+'-moved');
  m.scan();
  assert.equal(fs.readlinkSync(entry.path),entry.target);
  assert.deepEqual(m.state.skills,[]);
  fs.unlinkSync(entry.path);
  const skill=path.join(m.repo(repoId).path,entry.name);
  write(skill,'同名正文');
  m.scan();
  assert.equal(fs.existsSync(entry.path),false);
  assert.equal(m.state.refs.length,1);
  const [ref]=m.state.refs;
  assert.equal(path.dirname(ref.path),source);
  assert.equal(fs.realpathSync(ref.path),skill);
});

test('从回收站恢复原路径时仍保留丢失的领域入口位置',t=>{
  const {manager:m,source,publish}=fixture(t);
  write(path.join(source,'same'),'原技能');
  m.scan();
  const [skill]=m.state.skills;
  m.trashSkills([skill.id]);
  const entry=publish();
  fs.unlinkSync(entry.path);
  assert.throws(()=>m.restoreSkills([skill.id]),/撤下/);
  assert.equal(fs.existsSync(entry.path),false);
  assert.equal(m.state.trash[0].id,skill.id);
  m.tx(()=>{m.state.domainEntries=[]});
  m.restoreSkills([skill.id]);
  assert.equal(fs.realpathSync(entry.path),skill.path);
});

test('发布后拒绝从旧预览停止管理及切换 Codex 仓库，允许无关的 Agent 调整',t=>{
  const {manager:m,home,repoId,publish}=fixture(t);
  const plan=previewDetach(m,{agentId:'codex'});
  const entry=publish();
  const other=m.createRepo('独立').id;
  m.connectAgent('other',{sourceDirs:[path.join(home,'other')]});
  m.bindAgent('other',other);
  assert.equal(m.bindAgent('codex',repoId).repoId,repoId);
  assert.throws(()=>m.bindAgent('codex',other),/撤下/);
  assert.throws(()=>detachAgent(m,plan),/撤下/);
  const unrelated=previewDetach(m,{agentId:'other'});
  detachAgent(m,unrelated);
  assert.deepEqual(m.state.agents.map(a=>a.id),['codex']);
  assert.equal(fs.readlinkSync(entry.path),entry.target);
  m.tx(()=>{m.state.domainEntries=[]});
  assert.equal(m.bindAgent('codex',other).repoId,other);
});

test('仅在解除共享会使 Codex 失去已发布索引范围时要求先撤下',t=>{
  const {manager:m,repoId,publish}=fixture(t);
  const other=m.createRepo('联合').id,third=m.createRepo('其他').id;
  m.setUnifiedRepos([repoId,other]);
  publish(other);
  m.setUnifiedRepos([repoId,other,third]);
  m.setUnifiedRepos([other,repoId]);
  assert.throws(()=>m.setUnifiedRepos([other,third]),/撤下/);
  assert.throws(()=>m.setUnifiedRepos([]),/撤下/);
  assert.deepEqual(m.state.unifiedRepoIds,[other,repoId]);
  m.tx(()=>{m.state.domainEntries[0].repoId=repoId});
  m.setUnifiedRepos([other,third]);
  assert.deepEqual(m.state.unifiedRepoIds,[other,third]);
});
