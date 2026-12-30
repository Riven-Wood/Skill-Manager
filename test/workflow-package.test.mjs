import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {Manager} from '../src/core.mjs';
import {digest,identity,metadata} from '../src/skill-files.mjs';
import {previewPackage,savePackage,packageAction} from '../src/workflow-package.mjs';

const repoId='default';
const review={passed:true,summary:'条件和材料均保留',issues:[]};
function setup(t,{secondHeader='',conflict=false}={}){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-deep-')));
  const m=new Manager({home,root:path.join(home,'store')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const repo=m.repo(repoId);
  for(const slug of ['one','two']){
    const dir=path.join(repo.path,slug);
    fs.mkdirSync(path.join(dir,'references'),{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+slug+'\ndescription: 摘要\nallowed-tools: Read\n'+(slug==='two'?secondHeader:'')+'---\n示例正文'+slug);
    fs.writeFileSync(path.join(dir,'references',conflict?'same.md':slug+'.md'),slug);
  }
  m.scan();
  const sources=m.state.skills.map(s=>({...s,body:m.readSkill(s.id)}));
  const [a,b]=sources.map(s=>s.id),plan={name:'资料复核',goal:'检查交付',mode:'deep',summary:'先检查再汇总',conflicts:[],gaps:[],
    steps:[
      {title:'两份材料核对',sourceIds:[a,b],purpose:'检查资料',condition:'',body:'先核对 [要点](references/one.md) 和 `references/two.md`。'},
      {title:'归纳',sourceIds:[a],purpose:'归纳报告',condition:'要求总结时',body:'按核对结果撰写报告。'}
    ]};
  const preview=()=>previewPackage(m,repoId,plan,sources);
  const save=()=>savePackage(m,repoId,plan,sources,review);
  const folder=path.join(m.root,'workflows',repoId,plan.name);
  return {m,plan,sources,preview,save,folder};
}

test('deep workflow preview and saved package agree, reuse assets locally and survive source removal',t=>{
  const {m,plan,sources,preview,save,folder}=setup(t);
  const p=preview();
  assert(!fs.existsSync(folder));
  assert.deepEqual(p.modules.map(s=>s.assets),[2,1]);
  assert.deepEqual(p.modules.map(s=>s.relative),['modules/01/SKILL.md','modules/02/SKILL.md']);
  assert(p.manual.includes('要求总结时')&&!p.manual.includes(plan.steps[0].body));
  assert(!p.manual.includes(m.root));
  const saved=save();
  assert.equal(saved.mode,'deep');
  assert.equal(saved.path,folder);
  assert(!JSON.stringify(saved).includes(plan.steps[0].body));
  for(const s of sources)assert.equal(digest(s.path),s.hash);
  assert.equal(fs.readFileSync(path.join(folder,'SKILL.md'),'utf8'),p.manual);
  for(const [i,item] of p.modules.entries()){
    const file=path.join(folder,item.relative);
    assert.equal(fs.readFileSync(file,'utf8'),item.document);
    assert.equal(metadata(path.dirname(file)).name,'step-0'+(i+1));
    assert.match(item.document,/allowed-tools: Read/);
    assert.equal(fs.readFileSync(path.join(path.dirname(file),'references','one.md'),'utf8'),'one');
    assert.notEqual(identity(path.join(path.dirname(file),'references','one.md')),identity(path.join(sources.find(s=>s.name==='one').path,'references','one.md')));
  }
  m.scan();m.reloadCommittedState();
  assert.equal(m.state.skills.length,2);
  m.trashSkills(sources.map(s=>s.id));
  const current=m.state.workflows[0];
  const read=packageAction(m,current,'read');
  assert.deepEqual(read,{...p,path:folder});
  const call=packageAction(m,current,'copy');
  assert(call.text.includes(folder+'/SKILL.md')&&!call.text.includes('modules/'));
  assert.deepEqual(packageAction(m,current,'remove'),{removed:true});
  assert(!fs.existsSync(folder));
  assert.equal(m.state.workflows.length,0);
  assert.equal(m.state.trash.length,2);
  assert.throws(()=>packageAction(m,current,'copy'));
});

test('review failure, stale sources and out-of-scope members cannot create a package',t=>{
  const {m,plan,sources,save,folder}=setup(t);
  assert.throws(()=>savePackage(m,repoId,plan,sources,{passed:false,issues:['缺少依据']}),/复核/);
  assert.throws(()=>savePackage(m,m.createRepo('另一仓库').id,plan,sources,review),/仓库/);
  m.skill(sources[0].id).codexStatus='disabled';
  assert.throws(save,/停用/);
  delete m.skill(sources[0].id).codexStatus;
  fs.writeFileSync(path.join(sources[0].path,'SKILL.md'),'已修改');
  assert.throws(save,/变化/);
  assert(!fs.existsSync(folder));
});

test('reject conflicting resources and incompatible headers before saving',t=>{
  assert.throws(setup(t,{conflict:true}).preview,/冲突/);
  assert.throws(setup(t,{secondHeader:'license: MIT\n'}).preview,/头部/);
});

test('unsafe references and missing attachments stop a deep workflow',t=>{
  const {plan,preview}=setup(t);
  for(const file of ['../another/SKILL.md','~/source/SKILL.md','references/missing.md','%2E%2E/target.md']){
    plan.steps[0].body='[链接]('+file+')';
    assert.throws(preview,/引用|路径|资料/);
  }
  plan.steps[0].body='打开 `./missing.md`';
  assert.throws(preview,/引用|路径|资料/);
  plan.steps[0].body='核对[在线资料](https://example.org/resource)和[本地资料](./references/two.md)。';
  assert.equal(preview().modules.length,2);
});

test('foreign and changed packages are not overwritten, copied or archived',t=>{
  const {m,folder,save}=setup(t);
  fs.mkdirSync(folder,{recursive:true});
  assert.throws(save,/占用/);
  fs.rmdirSync(folder);
  const saved=save();
  assert.throws(save,/同名|占用/);
  fs.writeFileSync(path.join(folder,'modules/01/references/one.md'),'外部改写');
  for(const op of ['read','copy','remove'])assert.throws(()=>packageAction(m,saved,op),/变化|修改/);
  assert.equal(fs.readFileSync(path.join(folder,'modules/01/references/one.md'),'utf8'),'外部改写');
  assert.equal(m.state.workflows.length,1);
});

test('database write failure rolls back installation and archive',t=>{
  const {m,folder,save}=setup(t);
  const original=m.save;
  m.save=()=>{throw Error('临时故障')};
  assert.throws(save,/临时故障/);
  assert(!fs.existsSync(folder));
  assert(!fs.existsSync(m.journal));
  m.save=original;
  const saved=save(),hash=digest(folder);
  m.save=()=>{throw Error('临时故障')};
  assert.throws(()=>packageAction(m,saved,'remove'),/临时故障/);
  assert.equal(digest(folder),hash);
  assert.equal(m.state.workflows.length,1);
  assert(!fs.existsSync(m.journal));
});

test('accept byte-order marks in source snapshots and reject attachment symlinks',t=>{
  const {m,plan,sources,save,folder}=setup(t);
  const first=sources[0];
  const file=path.join(first.path,'SKILL.md');
  fs.writeFileSync(file,'\uFEFF'+first.body);
  m.scan();
  first.body=fs.readFileSync(file,'utf8');
  first.hash=m.skill(first.id).hash;
  const preview=()=>previewPackage(m,repoId,plan,sources);
  assert.equal(preview().modules.length,2);
  fs.symlinkSync('references/one.md',path.join(first.path,'alias.md'));
  m.scan();
  first.hash=m.skill(first.id).hash;
  assert.throws(save,/符号链接/);
  assert(!fs.existsSync(folder));
});

test('symlink substitution and an untracked user file both block archival',t=>{
  const {m,save,folder}=setup(t);
  const saved=save();
  const dir=path.dirname(folder);
  const moved=path.join(dir,'elsewhere');
  fs.renameSync(folder,moved);
  fs.symlinkSync(moved,folder,'dir');
  for(const op of ['copy','remove'])assert.throws(()=>packageAction(m,saved,op),/链接/);
  fs.unlinkSync(folder);
  fs.renameSync(moved,folder);
  const foreign=path.join(folder,'未登记的文件.txt');
  fs.writeFileSync(foreign,'不能移动');
  assert.throws(()=>packageAction(m,saved,'remove'),/变化/);
  assert.equal(fs.readFileSync(foreign,'utf8'),'不能移动');
});
