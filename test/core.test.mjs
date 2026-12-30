import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Manager } from '../src/core.mjs';

function fixture(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'skillmanager-'));
  let m=new Manager({root:path.join(base,'data'),home:base});
  t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true});});
  const make=(root,name,body='合同审查',extra='original')=>{
    const p=path.join(root,name);fs.mkdirSync(path.join(p,'references'),{recursive:true});
    fs.writeFileSync(path.join(p,'SKILL.md'),`---\nname: ${name}\ndescription: |\n  ${body}\n---\n# ${name}\n${body}\n`);
    fs.writeFileSync(path.join(p,'references','note.txt'),extra);return p;
  };
  return {base,get m(){return m},make,restart(){m.close();m=new Manager({root:path.join(base,'data'),home:base});return m}};
}

test('two agents share the same real files and five-level moves keep both references valid',t=>{
  const f=fixture(t),a=path.join(f.base,'a'),b=path.join(f.base,'b');
  f.make(a,'contract');f.make(b,'contract');
  f.m.connectAgent('a',{name:'A',kind:'generic',sourceDirs:[a]});
  f.m.connectAgent('b',{name:'B',kind:'generic',sourceDirs:[b]});
  assert.equal(f.m.snapshot().skills.length,1);
  let parentId=null;
  for(const name of ['法律','诉讼','民事','合同纠纷','买卖合同']) parentId=f.m.createCategory({repoId:f.m.defaultRepoId,name,parentId}).id;
  const skill=f.m.snapshot().skills[0];f.m.moveSkill(skill.id,parentId);
  const real=fs.realpathSync(path.join(a,'contract'));
  assert.equal(real,fs.realpathSync(path.join(b,'contract')));
  assert.equal(real,skill.path);
  assert.equal(f.m.skill(skill.id).categoryId,parentId);
  assert.equal(fs.existsSync(path.join(f.m.repo('default').path,'法律')),false);
  fs.writeFileSync(path.join(a,'contract','references','note.txt'),'changed');
  assert.equal(fs.readFileSync(path.join(b,'contract','references','note.txt'),'utf8'),'changed');
  const law=f.m.snapshot().categories.find(x=>x.name==='法律');f.m.updateCategory(law.id,{name:'法律业务'});
  assert.equal(f.m.category(law.id).name,'法律业务');
  assert.equal(fs.realpathSync(path.join(b,'contract')),real);
  assert.equal(fs.realpathSync(path.join(a,'contract')),real);
});

test('manual move invalidates an in-flight classification and survives rescan and restart',t=>{
  const f=fixture(t),a=path.join(f.base,'a');f.make(a,'contract');f.m.connectAgent('a',{sourceDirs:[a]});
  const batch=f.m.claim('a','session-1');
  const category=f.m.createCategory({repoId:f.m.defaultRepoId,name:'我常用的'});
  const skill=f.m.snapshot().skills[0];f.m.moveSkill(skill.id,category.id);
  assert.throws(()=>f.m.applyClassification({batchId:batch.id,lease:batch.lease,assignments:[{skillId:skill.id,categoryId:null}]}),/失效|手动|变化/);
  f.m.scan();f.restart();
  const saved=f.m.snapshot().skills[0];assert.equal(saved.categoryId,category.id);assert.equal(saved.manual,true);
  assert.equal(f.m.claim('a','session-2'),null);
});

test('first enrollment and new skills queue once; market/system folders are excluded',t=>{
  const f=fixture(t),a=path.join(f.base,'a');f.make(a,'first');f.make(path.join(a,'.system'),'builtin');
  f.make(path.join(a,'skills-marketplace'),'market');f.m.connectAgent('a',{sourceDirs:[a]});
  assert.equal(f.m.snapshot().skills.length,1);assert.equal(f.m.snapshot().jobs.filter(x=>x.status==='pending').length,1);
  f.make(a,'second');f.m.scan();f.m.scan();
  assert.equal(f.m.snapshot().skills.length,2);assert.equal(f.m.snapshot().jobs.filter(x=>x.status==='pending').length,2);
});

test('only one agent may claim a repository batch; model results create nested categories without moving files',t=>{
  const f=fixture(t),a=path.join(f.base,'a'),b=path.join(f.base,'b');f.make(a,'contract');fs.mkdirSync(b);
  f.m.connectAgent('a',{sourceDirs:[a]});f.m.connectAgent('b',{sourceDirs:[b]});
  const batch=f.m.claim('a','s1');assert.equal(f.m.claim('b','s2'),null);
  const {id,path:original}=f.m.snapshot().skills[0];
  f.m.applyClassification({batchId:batch.id,lease:batch.lease,assignments:[{skillId:id,categoryPath:['法律','合同','买卖合同']} ]});
  const leaf=f.m.category(f.m.skill(id).categoryId),parent=f.m.category(leaf.parentId);
  assert.deepEqual([f.m.category(parent.parentId).name,parent.name,leaf.name],['法律','合同','买卖合同']);
  assert.equal(fs.realpathSync(path.join(b,'contract')),original);
  assert.equal(fs.realpathSync(path.join(a,'contract')),original);
  assert.equal(fs.existsSync(path.join(f.m.repo('default').path,'法律')),false);
  f.m.scan();assert.equal(f.m.claim('a','s3'),null);
});

test('moving a category under its descendant and path traversal are rejected without changing disk',t=>{
  const f=fixture(t),r=f.m.defaultRepoId;
  const a=f.m.createCategory({repoId:r,name:'法律'}),b=f.m.createCategory({repoId:r,name:'合同',parentId:a.id});
  assert.throws(()=>f.m.updateCategory(a.id,{parentId:b.id}),/自身|循环|子分类/);
  assert.throws(()=>f.m.createCategory({repoId:r,name:'../outside'}),/名称/);
  assert.equal(f.m.snapshot().categories.find(x=>x.id===a.id).parentId,null);
});

test('same-named skills with different auxiliary files are never merged or overwritten',t=>{
  const f=fixture(t),a=path.join(f.base,'a'),b=path.join(f.base,'b');
  f.make(a,'contract','审查','A');f.make(b,'contract','审查','B');
  f.m.connectAgent('a',{sourceDirs:[a]});f.m.connectAgent('b',{sourceDirs:[b]});
  assert.equal(f.m.snapshot().skills.length,2);
  assert.equal(fs.readFileSync(path.join(a,'contract','references','note.txt'),'utf8'),'A');
  assert.equal(fs.readFileSync(path.join(b,'contract','references','note.txt'),'utf8'),'B');
});

test('changing an agent repository preserves the old library and another agent binding',t=>{
  const f=fixture(t),a=path.join(f.base,'a'),b=path.join(f.base,'b');f.make(a,'contract');fs.mkdirSync(b);
  f.m.connectAgent('a',{sourceDirs:[a]});f.m.connectAgent('b',{sourceDirs:[b]});
  const old=fs.realpathSync(path.join(a,'contract')),repo=f.m.createRepo('私人仓库');
  f.m.bindAgent('a',repo.id);
  assert.ok(!fs.existsSync(path.join(a,'contract')));assert.equal(fs.realpathSync(path.join(b,'contract')),old);assert.ok(fs.existsSync(old));
});

test('an externally replaced agent link is never overwritten by a category move',t=>{
  const f=fixture(t),a=path.join(f.base,'a');f.make(a,'contract');f.m.connectAgent('a',{sourceDirs:[a]});
  fs.unlinkSync(path.join(a,'contract'));f.make(a,'contract','用户的新目录');
  const cat=f.m.createCategory({repoId:f.m.defaultRepoId,name:'新位置'}),skill=f.m.snapshot().skills[0];
  f.m.moveSkill(skill.id,cat.id);
  assert.equal(f.m.skill(skill.id).path,skill.path);
  assert.equal(f.m.snapshot().referenceIssues.length,1);
  const moved=path.join(f.m.repo('default').path,'moved');
  fs.renameSync(skill.path,moved);
  assert.throws(()=>f.m.scan(),/接管|替换|冲突/);
  assert.match(fs.readFileSync(path.join(moved,'SKILL.md'),'utf8'),/合同审查/);
  assert.ok(fs.readFileSync(path.join(a,'contract','SKILL.md'),'utf8').includes('用户的新目录'));
  assert.equal(f.m.snapshot().skills[0].categoryId,cat.id);
});

test('external move within repository preserves identity and classification policy',t=>{
  const f=fixture(t),a=path.join(f.base,'a');f.make(a,'contract');f.m.connectAgent('a',{sourceDirs:[a]});
  const skill=f.m.snapshot().skills[0],original=fs.realpathSync(path.join(a,'contract'));
  const repo=f.m.snapshot().repos[0],dir=path.join(repo.path,'我的分类','细分');fs.mkdirSync(dir,{recursive:true});
  fs.renameSync(original,path.join(dir,'contract'));f.m.scan();
  const updated=f.m.snapshot().skills.find(x=>x.id===skill.id);
  assert.equal(updated.identity,skill.identity);
  assert.equal(updated.manual,skill.manual);
  assert.equal(updated.categoryId,skill.categoryId);
  assert.equal(fs.realpathSync(path.join(a,'contract')),path.join(dir,'contract'));
});
