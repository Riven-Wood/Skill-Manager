import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {Manager} from '../src/core.mjs';
import {groupSuites} from '../src/suite-storage.mjs';
import {checkSkills} from '../src/health-check.mjs';

function setup(t){
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-suite-')));
 const m=new Manager({home,root:path.join(home,'data')});
 t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
 const origin=path.join(home,'agent');
 for(const slug of ['one','two','other']){
   fs.mkdirSync(path.join(origin,slug),{recursive:true});
   fs.writeFileSync(path.join(origin,slug,'SKILL.md'),'---\nname: '+slug+'\ndescription: Use this\n---\n'+(slug==='one'?'[two](../two/SKILL.md)':''));
 }
 m.connectAgent('a',{sourceDirs:[origin]});
 const [one,two]=['one','two'].map(s=>m.state.skills.find(x=>x.slug===s));
 const old=two.path,repo=m.repo('default').path;
 fs.mkdirSync(path.join(repo,'old'));
 fs.renameSync(old,path.join(repo,'old','two'));
 m.scan();
 const cat=m.createCategory({name:'Other',repoId:'default'});
 m.moveSkill(two.id,cat.id);
 m.tx(()=>{two.codexStatus='disabled';two.keepDisabledPath=true});
 const plan=[{name:'Pair',skillIds:[one.id,two.id]}];
 return {m,one,two,origin,repo,plan,cat};
}
test('a suite shares physical storage without changing classifications, hashes, entry points or disable paths',t=>{
 const {m,one,two,origin,repo,plan,cat}=setup(t);
 const prior=two.path,hash=two.hash;
 assert.equal(m.repo('default').siblingLinks.length,1);
 const group=()=>groupSuites(m,'default',plan);
 assert.equal(group(),2);
 assert.equal(group(),0);
 m.scan();m.reloadCommittedState();m.scan();
 assert.equal(m.repo('default').siblingLinks.length,0);
 const actual=m.skill(two.id);
 assert.equal(actual.suite,'Pair');
 assert.equal(actual.categoryId,cat.id);
 assert.equal(actual.path,path.join(repo,'套件/Pair/two'));
 assert.equal(actual.hash,hash);
 assert.equal(actual.codexStatus,'disabled');
 assert.equal(fs.realpathSync(prior),actual.path);
 assert.equal(fs.realpathSync.native(origin+'/one/../two/SKILL.md'),actual.path+'/SKILL.md');
 assert.equal(m.skill(one.id).categoryId,null);
 assert.equal(checkSkills(m,{repoId:'default'}).issues.length,0);
 m.trashSkills([two.id]);
 assert(!fs.lstatSync(prior,{throwIfNoEntry:false}));
 m.restoreSkills([two.id]);
 assert.equal(fs.realpathSync(prior),actual.path);
 assert.equal(m.skill(two.id).suite,'Pair');
 assert.equal(m.state.skills.length,3);
});
test('suite grouping rolls back on storage failure and rejects occupied destinations',t=>{
 const {m,one,two,origin,repo,plan}=setup(t);
 const paths=[one.path,two.path];
 const group=()=>groupSuites(m,'default',plan);
 const save=m.save;m.save=()=>{throw Error('reject')};
 assert.throws(group,/reject/);m.save=save;
 assert.deepEqual(['one','two'].map(f=>fs.realpathSync(path.join(origin,f))),paths);
 assert(!fs.existsSync(path.join(repo,'套件')));
 const occupied=path.join(repo,'套件/Pair/two');
 fs.mkdirSync(occupied,{recursive:true});
 assert.throws(group,/占用|冲突/);
 assert.deepEqual(['one','two'].map(f=>fs.realpathSync(path.join(origin,f))),paths);
 assert(fs.existsSync(occupied));
});
test('replaced compatibility entries are never removed or written through',t=>{
 const {m,two,plan}=setup(t),prior=two.path;
 groupSuites(m,'default',plan);
 fs.unlinkSync(prior);fs.writeFileSync(prior,'external');
 assert.throws(()=>m.trashSkills([two.id]),/替换|接管/);
 assert.equal(fs.readFileSync(prior,'utf8'),'external');
 assert(fs.existsSync(m.skill(two.id).path));
});

test('storage migration leaves an earlier category undo valid',t=>{
 const {m,one,plan,cat}=setup(t);
 const op=m.organize({method:'moveSkills',args:[[one.id],cat.id]});
 groupSuites(m,'default',plan);
 const file=one.path;
 m.reloadCommittedState();
 m.undoOrganization(op.undoId);
 assert.equal(m.skill(one.id).categoryId,null);
 assert.equal(m.skill(one.id).path,file);
 assert.equal(m.skill(one.id).suite,'Pair');
});
