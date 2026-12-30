import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import test from 'node:test';
import {Manager} from '../src/core.mjs';
import {checkSkills} from '../src/health-check.mjs';

function setup(t){
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-view-')));
 const root=path.join(home,'data'),source=path.join(home,'skills'),m=new Manager({root,home});
 t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
 for(const slug of ['foo','bar']){
   fs.mkdirSync(path.join(source,slug),{recursive:true});
   fs.writeFileSync(path.join(source,slug,'SKILL.md'),'---\nname: '+slug+'\ndescription: Test\n---\n'+(slug==='foo'?'[peer](../bar/SKILL.md)':''));
 }
 m.connectAgent('a',{sourceDirs:[source]});
 const s=m.state.skills.find(s=>s.slug==='foo'),repoId='default';
 const stable=()=>[...m.state.skills.map(s=>[s.path,s.identity,s.hash]),...m.state.refs.map(r=>[r.path,r.target,fs.lstatSync(r.path).ino])];
 return {m,repoId,s,stable,repo:m.repo(repoId).path};
}

test('menu moves, undo, rename, rescan and reload never relocate physical files or agent links',t=>{
 const {m,repoId,s,stable,repo}=setup(t);
 const original=stable(),a=m.createCategory({repoId,name:'文档'}),b=m.createCategory({repoId,name:'法务'});
 assert(!fs.existsSync(path.join(repo,a.name)));
 m.moveSkill(s.id,a.id);
 m.updateCategory(a.id,{name:'整理',parentId:b.id});
 const op=m.organize({method:'moveSkills',args:[[s.id],null]});
 m.undoOrganization(op.undoId);
 m.scan();m.reloadCommittedState();
 assert.equal(m.skill(s.id).categoryId,a.id);
 assert.equal(checkSkills(m,{repoId}).items.find(x=>x.id===s.id).category,'法务/整理');
 assert.throws(()=>m.deleteCategory(a.id),/空分类/);
 assert.deepEqual(stable(),original);
 assert.equal(m.repo(repoId).siblingLinks.length,0);
 assert(fs.existsSync(m.skill(s.id).path+'/../bar/SKILL.md'));
});

test('automatic classifications are metadata only and survive restore even after deleting the display category',t=>{
 const {m,repoId,s,stable}=setup(t);
 const original=stable(),batch=m.claim('a','p');
 m.applyClassification({batchId:batch.id,lease:batch.lease,assignments:batch.skills.map(x=>({skillId:x.id,categoryPath:[x.name]}))});
 assert.deepEqual(stable(),original);
 const prior=m.skill(s.id),physical=prior.path,cat=prior.categoryId;
 m.trashSkills([s.id]);m.deleteCategory(cat);m.restoreSkills([s.id]);
 assert.equal(m.skill(s.id).path,physical);
 assert.equal(m.skill(s.id).categoryId,null);
 m.scan();
 assert.equal(m.skill(s.id).categoryId,null);
});

test('same label in another repository cannot receive a skill and a disabled skill can be organized safely',t=>{
 const {m,repoId,s,stable}=setup(t);
 const original=stable(),a=m.createCategory({repoId,name:'A'}),b=m.createCategory({repoId:m.createRepo('Other').id,name:'A'});
 assert.throws(()=>m.moveSkill(s.id,b.id),/仓库/);
 m.skill(s.id).codexStatus='disabled';
 m.moveSkills([s.id],a.id);
 m.updateCategory(a.id,{name:'B'});
 assert.deepEqual(stable(),original);
 assert.equal(m.skill(s.id).codexStatus,'disabled');
});
