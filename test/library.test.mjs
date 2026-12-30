import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';
import {syncCatalog} from '../src/skill-catalog.mjs';
import {menuNodes} from '../src/menu-order.mjs';
function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-library-'))),root=path.join(base,'data'),source=path.join(base,'agent');let m=new Manager({root,home:base});
 for(const name of ['alpha','beta']){const d=path.join(source,name);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'SKILL.md'),`---\nname: ${name}\ndescription: Test skill\n---\nOriginal`)}
 m.connectAgent('test',{sourceDirs:[source]});t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true})});
 return {base,root,source,get m(){return m},restart(){m.close();m=new Manager({root,home:base})}};
}
test('personal names, notes, favorites and usage persist without rewriting shared skill content',t=>{
 const f=fixture(t),s=f.m.state.skills[0],body=f.m.readSkill(s.id);
 f.m.updatePersonal(s.id,{displayName:'合同审查',note:'检查付款条款',favorite:true});f.m.recordUsage(s.id);f.restart();
 assert.equal(f.m.skill(s.id).displayName,'合同审查');assert.equal(f.m.skill(s.id).note,'检查付款条款');assert.equal(f.m.skill(s.id).favorite,true);assert.ok(f.m.skill(s.id).lastUsedAt);assert.equal(f.m.readSkill(s.id),body);
 assert.throws(()=>f.m.updatePersonal(s.id,{path:'/tmp/evil'}));assert.equal(f.m.skill(s.id).path,s.path);
});
test('one invocation records managed and read-only skills at the same time across restarts',t=>{
 const f=fixture(t),[a,b]=f.m.state.skills;
 const external=path.join(f.base,'SKILL.md');
 fs.writeFileSync(external,'External skill');
 syncCatalog(f.m,'default',{skills:[
   {name:a.name,path:path.join(a.path,'SKILL.md'),scope:'user',enabled:true},
   {name:'external',path:external,scope:'user',enabled:true}
 ]});
 const entry=f.m.state.catalog.items[0];
 const time=f.m.recordUsage([a.id,entry.id]);
 assert.ok(Number.isSafeInteger(time)&&time>0);
 f.restart();
 assert.equal(f.m.skill(a.id).lastUsedAt,time);
 assert.equal(f.m.state.catalog.items[0].lastUsedAt,time);
 assert.equal(f.m.skill(b.id).lastUsedAt,undefined);
});
test('invalid usage batches never mark a subset as used',t=>{
 const f=fixture(t),[a,b]=f.m.state.skills;
 assert.throws(()=>f.m.recordUsage([]));
 assert.throws(()=>f.m.recordUsage([a.id,'unknown',b.id]));
 assert.equal(f.m.skill(a.id).lastUsedAt,undefined);
 f.restart();
 assert.equal(f.m.skill(a.id).lastUsedAt,undefined);
 assert.equal(f.m.skill(b.id).lastUsedAt,undefined);
});
test('batch move and undo preserve physical locations and all shared links while preserving body edits and manual protection',t=>{
 const f=fixture(t),skills=f.m.state.skills.map(s=>({...s})),cat=f.m.createCategory({repoId:'default',name:'法律'});
 const result=f.m.organize({method:'moveSkills',args:[skills.map(s=>s.id),cat.id]});
 for(const s of skills){
   assert.equal(f.m.skill(s.id).categoryId,cat.id);
   assert.equal(fs.realpathSync(path.join(f.source,s.slug)),s.path);
 }
 f.m.editSkill(skills[0].id,'---\nname: alpha\ndescription: Edited\n---\nNew body');f.restart();f.m.undoOrganization(result.undoId);
 for(const s of skills){
   assert.equal(f.m.skill(s.id).categoryId,s.categoryId);
   assert.equal(fs.realpathSync(path.join(f.source,s.slug)),s.path);
   assert.equal(f.m.skill(s.id).manual,true);
 }
 assert.match(f.m.readSkill(skills[0].id),/New body/);assert.equal(f.m.claim('test','s'),null);
});
test('failed batch leaves every directory, assignment and link unchanged',t=>{
 const f=fixture(t),[a,b]=f.m.state.skills.map(s=>({...s})),cat=f.m.createCategory({repoId:'default',name:'目标'});
 const before=f.m.snapshot(),save=f.m.save;
 f.m.save=()=>{
   assert.equal(f.m.skill(a.id).categoryId,cat.id);
   assert.equal(f.m.skill(b.id).categoryId,cat.id);
   throw Error('database rejected');
 };
 assert.throws(()=>f.m.organize({method:'moveSkills',args:[[a.id,b.id],cat.id]}),/database rejected/);
 f.m.save=save;
 assert.deepEqual(f.m.snapshot(),before);
 f.restart();
 for(const original of [a,b]){
   assert.equal(f.m.skill(original.id).path,original.path);
   assert.equal(fs.realpathSync(path.join(f.source,original.slug)),original.path);
   assert.equal(f.m.skill(original.id).manual,false);
   assert.equal(f.m.skill(original.id).categoryId,original.categoryId);
 }
});
test('undo refuses stale layout changes and category undo restores the logical hierarchy',t=>{
 const f=fixture(t),a=f.m.createCategory({repoId:'default',name:'法律'}),b=f.m.createCategory({repoId:'default',name:'工作'}),s=f.m.state.skills[0],original=s.path;f.m.moveSkill(s.id,a.id);
 const result=f.m.organize({method:'updateCategory',args:[a.id,{name:'法务',parentId:b.id}]});
 assert.equal(f.m.category(a.id).parentId,b.id);
 assert.equal(f.m.category(a.id).name,'法务');
 f.m.undoOrganization(result.undoId);
 assert.equal(f.m.category(a.id).name,'法律');
 assert.equal(f.m.category(a.id).parentId,null);
 assert.equal(f.m.skill(s.id).categoryId,a.id);
 assert.equal(f.m.skill(s.id).path,original);
 const stale=f.m.organize({method:'moveSkills',args:[[s.id],b.id]});f.m.moveSkill(s.id,null);
 assert.throws(()=>f.m.undoOrganization(stale.undoId),/变化|过期/);assert.equal(f.m.skill(s.id).categoryId,null);
});
test('undo of reorder restores sibling order after restart',t=>{
 const f=fixture(t),[a,b]=f.m.state.skills;const result=f.m.organize({method:'moveMenuNode',args:[{repoId:'default',kind:'skill',id:b.id,beforeKey:`skill:${a.id}`} ]});
 assert.equal(menuNodes(f.m.state,'default','skills')[0].id,b.id);f.restart();f.m.undoOrganization(result.undoId);assert.equal(menuNodes(f.m.state,'default','skills')[0].id,a.id);
});
test('invalid source skill is reported and remains untouched while valid skills are imported',t=>{
 const f=fixture(t),bad=path.join(f.source,'broken'),good=path.join(f.source,'good');fs.mkdirSync(bad);fs.mkdirSync(good);
 fs.writeFileSync(path.join(bad,'SKILL.md'),'---\nname: [broken\n---\nOops');fs.writeFileSync(path.join(good,'SKILL.md'),'---\nname: good\ndescription: Valid\n---\nOK');
 f.m.scan();assert.equal(f.m.state.skills.length,3);assert.equal(fs.lstatSync(bad).isSymbolicLink(),false);assert.equal(fs.lstatSync(good).isSymbolicLink(),true);assert.equal(f.m.state.importIssues[0].path,bad);
});
test('classification preference pauses claims and invalidates running batches without releasing manual protection',t=>{
 const f=fixture(t),b=f.m.claim('test','s');f.m.updatePreferences({autoClassify:false});assert.equal(f.m.claim('test','s'),null);
 assert.throws(()=>f.m.applyClassification({batchId:b.id,lease:b.lease,assignments:b.skills.map(s=>({skillId:s.id,categoryId:null}))}),/暂停|失效/);
 f.restart();assert.equal(f.m.state.preferences.autoClassify,false);f.m.updatePreferences({autoClassify:true});assert.ok(f.m.claim('test','s'));
});
test('category undo refuses externally replaced folders without moving user files',t=>{
 const f=fixture(t),c=f.m.createCategory({repoId:'default',name:'A'}),s=f.m.state.skills[0];f.m.moveSkill(s.id,c.id);
 const repo=f.m.repo('default').path,dir=path.join(repo,'physical'),parked=path.join(repo,'Parked');
 fs.mkdirSync(dir);
 fs.renameSync(s.path,path.join(dir,s.slug));
 f.m.scan();
 const op=f.m.organize({method:'updateCategory',args:[c.id,{name:'B'}]});
 fs.renameSync(dir,parked);
 fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,'user.txt'),'preserve');
 f.m.scan();
 assert.throws(()=>f.m.undoOrganization(op.undoId),/身份|变化/);
 assert.equal(f.m.category(c.id).name,'B');
 assert.equal(fs.readFileSync(path.join(dir,'user.txt'),'utf8'),'preserve');
 assert.equal(fs.realpathSync(path.join(f.source,s.slug)),path.join(parked,s.slug));
});
test('undo token rejects ABA layout changes but permits undoing consecutive operations',t=>{
 const f=fixture(t),s=f.m.state.skills[0],a=f.m.createCategory({repoId:'default',name:'A'}),b=f.m.createCategory({repoId:'default',name:'B'});
 const stale=f.m.organize({method:'moveSkills',args:[[s.id],a.id]});f.m.moveSkill(s.id,b.id);f.m.moveSkill(s.id,a.id);assert.throws(()=>f.m.undoOrganization(stale.undoId),/变化/);
 const first=f.m.organize({method:'moveSkills',args:[[s.id],b.id]}),second=f.m.organize({method:'moveSkills',args:[[s.id],null]});f.m.undoOrganization(second.undoId);f.m.undoOrganization(first.undoId);assert.equal(f.m.skill(s.id).categoryId,a.id);
});
test('batch insertion preserves the selected block before a target sibling',t=>{
 const f=fixture(t),[a,b]=f.m.state.skills,c=f.m.createCategory({repoId:'default',name:'Target'});
 const child=f.m.createCategory({repoId:'default',name:'Existing',parentId:c.id});
 f.m.organize({method:'moveSkills',args:[[b.id,a.id],{parentId:c.id,beforeKey:`category:${child.id}`}]});
 assert.deepEqual(menuNodes(f.m.state,'default','skills',c.id).map(n=>n.id),[b.id,a.id,child.id]);
});
test('undo rejects an externally replaced skill, preserving the replacement and original',t=>{
 const f=fixture(t),s=f.m.state.skills[0],a=f.m.createCategory({repoId:'default',name:'A'}),b=f.m.createCategory({repoId:'default',name:'B'});f.m.moveSkill(s.id,a.id);
 const op=f.m.organize({method:'moveSkills',args:[[s.id],b.id]}),dest=s.path;
 fs.renameSync(dest,dest+'-parked');
 fs.mkdirSync(dest);
 fs.writeFileSync(path.join(dest,'user.txt'),'preserve');
 assert.throws(()=>f.m.undoOrganization(op.undoId),/身份|变化/);
 assert.equal(f.m.state.skills.find(item=>item.id===s.id).categoryId,b.id);
 assert.deepEqual(fs.readdirSync(dest),['user.txt']);
 assert.equal(fs.readFileSync(path.join(dest,'user.txt'),'utf8'),'preserve');
 assert.match(fs.readFileSync(path.join(dest+'-parked','SKILL.md'),'utf8'),/Original/);
});
test('external move and scan invalidate earlier undo even when the skill returns to the same place',t=>{
 const f=fixture(t),s=f.m.state.skills[0],c=f.m.createCategory({repoId:'default',name:'Target'}),op=f.m.organize({method:'moveSkills',args:[[s.id],c.id]});
 const current=f.m.skill(s.id).path,temp=path.join(f.m.repo('default').path,s.slug+'-outside');fs.renameSync(current,temp);f.m.scan();fs.renameSync(temp,current);f.m.scan();
 assert.throws(()=>f.m.undoOrganization(op.undoId),/变化/);assert.equal(f.m.skill(s.id).path,current);
});
