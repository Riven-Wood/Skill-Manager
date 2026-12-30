import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Manager} from '../src/core.mjs';
import {syncCatalog} from '../src/skill-catalog.mjs';
import {workflowAction} from '../src/workflows.mjs';
import {metadata} from '../src/skill-files.mjs';

const file=flow=>path.join(flow.path,'SKILL.md');
function setup(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-flow-')));
  const m=new Manager({home,root:path.join(home,'data')});
  t.after(()=>{m.close();fs.rmSync(home,{force:true,recursive:true})});
  const repoId='default';
  for(const name of ['first','second']){
    const dir=path.join(m.repo(repoId).path,name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: '+name+' 的简介\n---\n机密正文');
  }
  m.scan();
  const [first,second]=['first','second'].map(slug=>m.state.skills.find(s=>s.slug===slug));
  const draft={repoId,name:'审核',goal:'核对内容并交付报告',steps:[
    {skillId:second.id,purpose:'核对',condition:'有附件'},
    {skillId:first.id,purpose:'',condition:''}
  ]};
  const run=(op,data=draft)=>workflowAction(m,{...data,op});
  return {m,first,second,draft,run,repoId};
}

test('workflow previews the exact guide, references original files in order and copies one entry',t=>{
  const {m,first,second,run,draft,repoId}=setup(t);
  const snapshot=m.state.skills.map(s=>[s.id,s.path,s.hash]);
  const preview=run('preview');
  assert(!fs.existsSync(preview.path));
  const saved=run('save',{...draft,path:'/tmp/foreign',steps:draft.steps.map(s=>({...s,label:'伪造'}))});
  assert.deepEqual(preview,run('read',saved));
  assert.equal(metadata(saved.path).name,draft.name);
  assert.equal(fs.readFileSync(file(saved),'utf8'),preview.manual);
  assert(preview.manual.includes(file(first))&&preview.manual.includes(file(second)));
  assert(preview.manual.indexOf(file(second))<preview.manual.indexOf(file(first)));
  assert.match(preview.manual,/有附件/);
  assert.match(preview.manual,/first 的简介/);
  assert.doesNotMatch(preview.manual,/机密正文|伪造|second 的简介/);
  const next=run('save',{...draft,name:'复核'});
  m.moveSkill(first.id,m.createCategory({repoId,name:'文档'}).id);
  m.scan();m.reloadCommittedState();
  assert.deepEqual(m.state.skills.map(s=>[s.id,s.path,s.hash]),snapshot);
  for(const flow of [saved,next]){
    const {text}=run('copy',flow);
    assert(text.includes(file(flow)));
    assert(!text.includes(file(first))&&!text.includes(file(second)));
    assert.equal(text.match(/SKILL\.md/g)?.length,1);
  }
});

test('copy blocks missing or inactive steps and refreshes paths only after a successful scan',t=>{
  const {m,first,run}=setup(t);
  const saved=run('save');
  const original=run('read',saved);
  for(const status of ['disabled','pending','missing']){
    m.skill(first.id).codexStatus=status;
    assert.throws(()=>run('copy',saved),/第 2 步.*first/);
    assert.throws(()=>run('save',saved),/first/);
    assert.deepEqual(run('read',saved),original);
  }
  delete m.skill(first.id).codexStatus;
  m.trashSkills([first.id]);
  assert.throws(()=>run('copy',saved),/第 2 步.*first/);
  m.restoreSkills([first.id]);
  run('copy',saved);
  const current=m.skill(first.id);
  const old=file(current);
  fs.renameSync(current.path,current.path+'-new');
  assert.throws(()=>run('copy',saved),/第 2 步.*first/);
  m.scan();
  run('copy',saved);
  const {manual}=run('read',saved);
  assert(!manual.includes(old));
  assert(manual.includes(file(m.skill(first.id))));
});

test('reject invalid names, duplicate steps, cross-repository input and forged paths',t=>{
  const {m,run,draft,first}=setup(t);
  const other=m.createRepo('第二仓库');
  for(const patch of [
    {name:'../bad'},{name:'.'},{name:' '},{name:'x'.repeat(61)},{goal:' '},
    {repoId:'unified'},{repoId:other.id},{steps:[]},{steps:[null]},
    {steps:[{skillId:first.id,condition:17}]},{steps:[draft.steps[0],draft.steps[0]]},
    {id:'../../x',revision:1},{revision:9}
  ])assert.throws(()=>run('save',{...draft,...patch}));
  const saved=run('save');
  assert.throws(()=>run('save'),/同名|已存在/);
  for(const op of ['read','copy','save','remove'])assert.throws(()=>run(op,{...saved,repoId:other.id}));
  assert.equal(m.state.workflows.length,1);
});

test('archive on rename and removal, reject stale writes and roll back failed transactions',t=>{
  const {m,first,run}=setup(t);
  const saved=run('save');
  const manual=run('read',saved).manual;
  assert.throws(()=>m.tx(()=>{
    run('save',{...saved,goal:'新目标'});throw Error('模拟故障');
  }),/模拟故障/);
  assert.equal(run('read',saved).manual,manual);
  const renamed=run('save',{...saved,name:'报告',goal:'交付'});
  assert(!fs.existsSync(saved.path));
  assert(fs.existsSync(file(renamed)));
  assert.throws(()=>run('save',saved),/变化|修改|更新/);
  assert.throws(()=>run('remove',saved));
  const current=run('read',renamed).manual;
  assert.deepEqual(run('remove',renamed),{removed:true});
  assert(!fs.existsSync(file(renamed)));
  assert(fs.existsSync(file(first)));
  const backups=path.join(m.root,'backups');
  const archived=fs.readdirSync(backups,{recursive:true}).filter(s=>s.endsWith('/SKILL.md'))
    .map(s=>fs.readFileSync(path.join(backups,s),'utf8'));
  assert(archived.includes(manual)&&archived.includes(current));
  m.reloadCommittedState();
  assert.equal(m.state.workflows.length,0);
});

test('external changes, symlinks and occupied directories are left untouched',t=>{
  const {m,run,draft}=setup(t);
  const dir=path.join(m.root,'workflows');
  const foreign=path.join(m.root,'foreign');
  fs.mkdirSync(foreign);fs.symlinkSync(foreign,dir);
  assert.throws(()=>run('save'));
  assert.deepEqual(fs.readdirSync(foreign),[]);
  fs.unlinkSync(dir);
  const saved=run('save');
  fs.writeFileSync(file(saved),'外部修改');
  for(const op of ['copy','save','remove'])assert.throws(()=>run(op,saved));
  assert.equal(fs.readFileSync(file(saved),'utf8'),'外部修改');
  const occupied=run('preview',{...draft,name:'可用'}).path;
  fs.mkdirSync(occupied);
  assert.throws(()=>run('save',{...draft,name:'可用'}));
  assert.deepEqual(fs.readdirSync(occupied),[]);
});

test('enabled read-only entries are reusable and follow verified plugin version changes',t=>{
  const {m,run,repoId,draft}=setup(t);
  function publish(version,enabled){
    const dir=path.join(m.home,'.codex/plugins/cache/store/example',version,'skills/lookup');
    fs.mkdirSync(dir,{recursive:true});
    const entry=path.join(dir,'SKILL.md');
    fs.writeFileSync(entry,'---\nname: lookup\ndescription: 查找\n---\n仅引用');
    syncCatalog(m,repoId,{skills:[{scope:'user',enabled,name:'lookup',path:entry}]});
    return entry;
  }
  const old=publish('1',true);
  const saved=run('save',{...draft,steps:[{skillId:m.state.catalog.items[0].id}]});
  assert(run('read',saved).manual.includes(old));
  const latest=publish('2',true);
  run('copy',saved);
  const {manual}=run('read',saved);
  assert(manual.includes(latest)&&!manual.includes(old));
  publish('2',false);
  assert.throws(()=>run('copy',saved),/停用/);
});

test('removing a workflow archives only its guide and never moves unrelated files',t=>{
  const {run}=setup(t);
  const saved=run('save');
  const other=path.join(saved.path,'我的资料.txt');
  fs.writeFileSync(other,'保留');
  run('remove',saved);
  assert.equal(fs.readFileSync(other,'utf8'),'保留');
  assert(!fs.existsSync(file(saved)));
});

test('directory substitution and symlinked guides block all writes and copy',t=>{
  const {run}=setup(t);
  const saved=run('save');
  const moved=saved.path+'-old';
  fs.renameSync(saved.path,moved);
  fs.mkdirSync(saved.path);
  fs.linkSync(path.join(moved,'SKILL.md'),file(saved));
  for(const op of ['copy','save','remove'])assert.throws(()=>run(op,saved),/目录/);
  fs.unlinkSync(file(saved));
  fs.rmdirSync(saved.path);
  fs.renameSync(moved,saved.path);
  fs.renameSync(file(saved),file(saved)+'.bak');
  fs.symlinkSync(file(saved)+'.bak',file(saved));
  for(const op of ['copy','save','remove'])assert.throws(()=>run(op,saved),/链接/);
  assert(fs.lstatSync(file(saved)).isSymbolicLink());
});

test('rollback preserves the old guide and leaves no extra directory after a failed rename or creation',t=>{
  const {m,run,draft}=setup(t);
  const initial=run('preview');
  const rollback=request=>assert.throws(()=>m.tx(()=>{
    run('save',request);
    throw Error('保存失败');
  }),/保存失败/);
  rollback(draft);
  assert(!fs.existsSync(initial.path));
  const saved=run('save');
  const changed={...saved,name:'新名称'};
  const next=run('preview',changed);
  rollback(changed);
  assert(!fs.existsSync(next.path));
  assert.deepEqual(run('read',saved),initial);
  m.reloadCommittedState();
  assert.deepEqual(run('read',saved),initial);
});
