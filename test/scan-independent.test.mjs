import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';

function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-independent-')));
  const m=new Manager({home,root:path.join(home,'db')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  return {m,repo:m.repo('default').path,source:path.join(home,'agent')};
}

function install(dir,name=path.basename(dir)){
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: sample\n---\n');
  return dir;
}

test('a parent rename or physical move preserves logical categories and repairs agent and nested locations',t=>{
  const {m,repo,source}=fixture(t);
  const entry=install(path.join(source,'old','example'));
  install(path.join(entry,'nested'));
  m.connectAgent('local',{sourceDirs:[source]});
  const [skill]=m.state.skills;
  const categoryId=skill.categoryId;
  m.tx(()=>{m.state.catalog={repoId:'default',items:[{id:'child',path:path.join(skill.path,'nested'),ownerId:skill.id,repoId:'default',readOnly:true}]}});
  fs.renameSync(path.join(repo,'old'),path.join(repo,'renamed'));
  m.scan();
  assert.equal(m.category(categoryId).name,'old');
  assert.equal(skill.categoryId,categoryId);
  const next=path.join(repo,'storage','renamed-skill');
  fs.mkdirSync(path.dirname(next));
  fs.renameSync(skill.path,next);
  m.scan();
  assert.equal(m.state.categories.length,1);
  assert.equal(m.skill(skill.id).path,next);
  assert.equal(m.skill(skill.id).categoryId,categoryId);
  assert.equal(m.state.catalog.items[0].path,path.join(next,'nested'));
  assert.equal(fs.realpathSync(entry),next);
});

test('rescan never reconstructs deleted categories or empty folder names',t=>{
  const {m,repo}=fixture(t);
  const dir=install(path.join(repo,'imported','one'));
  fs.mkdirSync(path.join(repo,'empty'));
  m.scan();
  const skill=m.state.skills[0],categoryId=skill.categoryId;
  assert.equal(m.category(categoryId).name,'imported');
  assert.equal(m.state.categories.length,1);
  m.moveSkill(skill.id,null);
  m.deleteCategory(categoryId);
  m.reloadCommittedState();
  m.scan();
  assert.equal(m.skill(skill.id).categoryId,null);
  assert.equal(m.skill(skill.id).path,dir);
  assert.deepEqual(m.state.categories,[]);
});

test('physical suite folders are never inferred as display categories',t=>{
  const {m,repo,source}=fixture(t);
  install(path.join(repo,'套件','docs','one'));
  const entry=install(path.join(source,'套件','docs','two'));
  m.connectAgent('local',{sourceDirs:[source]});
  m.scan();
  assert.equal(m.state.skills.length,2);
  assert.equal(fs.realpathSync(entry),path.join(repo,'套件','docs','two'));
  assert.deepEqual(m.state.categories,[]);
  assert.ok(m.state.skills.every(s=>s.categoryId===null&&!s.manual&&s.suite==='docs'));
  m.reloadCommittedState();
  m.scan();
  assert.deepEqual(m.state.categories,[]);
  assert.ok(m.state.skills.every(s=>s.suite==='docs'));
});

test('physical import cannot write through a symlink or inside an existing skill',t=>{
  const {m,repo,source}=fixture(t);
  const outer=install(path.join(repo,'outer'));
  const entry=install(path.join(source,'outer','intruder'));
  assert.throws(()=>m.connectAgent('local',{sourceDirs:[source]}),/冲突|技能目录/);
  assert(!fs.existsSync(path.join(outer,'intruder')));
  assert(fs.lstatSync(entry).isDirectory());
  fs.renameSync(outer,path.join(repo,'original'));
  const target=path.join(m.home,'outside');
  fs.mkdirSync(target);
  fs.symlinkSync(target,outer);
  assert.throws(()=>m.connectAgent('local',{sourceDirs:[source]}),/链接|冲突/);
  assert.deepEqual(fs.readdirSync(target),[]);
  assert(fs.lstatSync(entry).isDirectory());
});

test('a new sibling in an existing storage folder cannot resurrect its deleted category',t=>{
  const {m,repo}=fixture(t);
  const original=install(path.join(repo,'legacy','one'));
  m.scan();
  const {id,categoryId}=m.state.skills[0];
  m.moveSkill(id,null);
  m.deleteCategory(categoryId);
  install(path.join(path.dirname(original),'two'));
  m.scan();
  assert.equal(m.state.skills.length,2);
  assert.deepEqual(m.state.categories,[]);
});

test('a reserved folder retains its known skill without importing other entries',t=>{
  const {m,repo}=fixture(t);
  install(path.join(repo,'legacy','samples','one'));
  m.scan();
  const old=m.state.skills[0].id;
  const cache=path.join(repo,'cache');
  fs.renameSync(path.join(repo,'legacy'),cache);
  install(path.join(cache,'unrelated','other'));
  for(let n=0;n<2;n++){
    const {issues}=m.scan();
    assert.equal(m.state.skills.length,1);
    assert.equal(m.skill(old).path,path.join(cache,'samples','one'));
    assert.ok(issues.some(i=>i.path===cache&&i.error.includes('保留目录')));
  }
});

test('suite names come only from the exact physical suite location, never the logical category or slug',t=>{
  const {m,repo,source}=fixture(t);
  const outside=install(path.join(repo,'other','套件','docs','tool'));
  const deep=install(path.join(repo,'套件','docs','tools','extra'));
  const root=install(path.join(repo,'套件','not-a-suite'));
  const entry=install(path.join(source,'tool-a'));
  m.connectAgent('local',{sourceDirs:[source]});
  for(const p of [outside,deep,root])assert.equal(m.state.skills.find(s=>s.path===p).suite,undefined);
  const tool=m.state.skills.find(s=>s.slug==='tool-a');
  const moved=path.join(repo,'套件','docs','tool-a');
  fs.renameSync(tool.path,moved);
  m.scan();
  assert.equal(tool.suite,'docs');
  assert.equal(tool.manual,false);
  const c=m.createCategory({repoId:'default',name:'display'});
  m.moveSkill(tool.id,c.id);
  m.scan();
  assert.equal(tool.suite,'docs');
  assert.equal(tool.path,moved);
  fs.renameSync(path.dirname(moved),path.join(repo,'套件','new-name'));
  m.scan();
  assert.equal(tool.suite,'new-name');
  assert.equal(tool.categoryId,c.id);
  fs.renameSync(tool.path,path.join(repo,'tool-a'));
  m.scan();
  assert.equal(m.skill(tool.id).suite,undefined);
  assert.equal(m.skill(tool.id).categoryId,c.id);
  assert.equal(fs.realpathSync(entry),tool.path);
});
