import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Manager} from '../src/core.mjs';
import {identity} from '../src/skill-files.mjs';
import {checkSkills} from '../src/health-check.mjs';

function setup(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sibling-')));
  const m=new Manager({root:path.join(home,'data'),home});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  const source=path.join(home,'skills');
  for(const name of ['one','two']){
    fs.mkdirSync(path.join(source,name),{recursive:true});
    fs.writeFileSync(path.join(source,name,'SKILL.md'),'---\nname: '+name+'\ndescription: skill\n---\n'+
      (name==='one'?'[guide](../two/SKILL.md#part) [unknown](../absent/SKILL.md)':'[back](../one/SKILL.md)'));
  }
  m.connectAgent('agent',{sourceDirs:[source]});
  const category=m.createCategory({repoId:'default',name:'文档'});
  const [one,two]=['one','two'].map(name=>m.state.skills.find(s=>s.slug===name));
  return {m,category,one,two,source};
}
function verify(m,one,two){
  for(const [from,to] of [[one,two],[two,one]]){
    const file=from.path+'/../'+to.slug+'/SKILL.md';
    assert.ok(fs.existsSync(file),file);
    assert.equal(fs.realpathSync.native(file),path.join(to.path,'SKILL.md'));
  }
  assert.deepEqual(checkSkills(m,{repoId:'default'}).issues.map(x=>x.reference),['../absent/SKILL.md']);
}

function split(m,skill){
  const dir=path.join(m.repo('default').path,'physical');
  fs.mkdirSync(dir);
  fs.renameSync(skill.path,path.join(dir,skill.slug));
  m.scan();
  return dir;
}

test('classification and category renaming preserve actual paths, bodies and the original sibling layout',t=>{
  const {m,category,one,two,source}=setup(t);
  const original=m.readSkillDocument(one.id).body;
  const paths=[one.path,two.path];
  m.moveSkill(two.id,category.id,false);
  verify(m,one,two);
  assert.ok(fs.existsSync(source+'/one/../two/SKILL.md'));
  m.updateCategory(category.id,{name:'新分类'});
  verify(m,one,two);
  const oldTx=m.state.lastTx;
  m.scan();
  assert.equal(m.state.skills.length,2);
  assert.equal(m.state.lastTx,oldTx);
  m.moveSkill(one.id,category.id);
  verify(m,one,two);
  assert.deepEqual([one.path,two.path],paths);
  assert.equal(m.repo('default').siblingLinks.length,0);
  assert.equal(m.readSkillDocument(one.id).body,original);
  m.moveSkill(one.id,null);
  m.trashSkills([two.id]);
  assert.equal(fs.lstatSync(path.join(path.dirname(one.path),'two'),{throwIfNoEntry:false}),undefined);
  m.restoreSkills([two.id]);
  verify(m,one,m.skill(two.id));
});

test('scan recovers a previous split from original entries, and never replaces a foreign path',t=>{
  const {m,one,two}=setup(t);
  const moved=path.join(split(m,two),'two');
  verify(m,one,two);
  const file=path.join(path.dirname(one.path),'two');
  fs.unlinkSync(file);
  fs.writeFileSync(file,'foreign');
  assert.throws(()=>m.scan(),/外部接管/);
  assert.equal(fs.readFileSync(file,'utf8'),'foreign');
  assert.ok(fs.existsSync(moved));
});

test('a failed physical regroup rolls back both siblings and links, a committed one removes only the old links',t=>{
  const {m,one,two}=setup(t);
  split(m,two);
  const previous=[one.path,two.path];
  const regroup=()=>m.tx(()=>{
    for(const s of [m.skill(one.id),m.skill(two.id)]){
      const dest=path.join(m.repo('default').path,'suite',s.slug);
      m.rename(s.path,dest);
      s.path=dest;
      m.retarget(s);
    }
    m.active.siblingRepos.add('default');
  });
  const save=m.save;
  m.save=()=>{throw Error('reject')};
  assert.throws(regroup,/reject/);
  m.save=save;
  verify(m,m.skill(one.id),m.skill(two.id));
  regroup();
  verify(m,m.skill(one.id),m.skill(two.id));
  for(const [i,p] of previous.entries()){
    const old=path.join(path.dirname(p),i?'one':'two');
    assert.equal(fs.lstatSync(old,{throwIfNoEntry:false}),undefined);
  }
  assert.equal(m.repo('default').siblingLinks.length,0);
});

test('restoring a separated skill recreates only the required physical links',t=>{
  const {m,one,two,category}=setup(t);
  split(m,two);
  m.moveSkill(two.id,category.id);
  const old=two.path;
  m.trashSkills([two.id]);
  assert.equal(m.repo('default').siblingLinks.length,0);
  m.restoreSkills([two.id]);
  assert.equal(m.skill(two.id).path,old);
  verify(m,m.skill(one.id),m.skill(two.id));
});

test('legacy links are anchored to the physical parent before unrelated changes of classification',t=>{
  const {m,one,two,category}=setup(t);
  const dir=split(m,two);
  m.tx(()=>{
    const repo=m.repo('default');
    two.categoryId=category.id;
    m.category(category.id).identity=identity(dir);
    repo.siblingLinks=[
      {categoryId:null,slug:two.slug,skillId:two.id,target:two.path},
      {categoryId:category.id,slug:one.slug,skillId:one.id,target:one.path}
    ];
  });
  m.reloadCommittedState();
  assert(m.repo('default').siblingLinks.every(link=>link.path&&link.parentIdentity&&!('categoryId' in link)));
  m.moveSkill(two.id,null);
  m.deleteCategory(category.id);
  m.reloadCommittedState();
  m.scan();
  verify(m,m.skill(one.id),m.skill(two.id));
  assert.equal(m.repo('default').siblingLinks.length,2);
});

test('a renamed physical parent retains its original links without adopting a replacement folder',t=>{
  const {m,one,two}=setup(t);
  const old=split(m,two);
  const renamed=old+'-new';
  fs.renameSync(old,renamed);
  fs.mkdirSync(old);
  const other=path.join(old,'one');
  fs.symlinkSync(one.path,other);
  m.scan();
  verify(m,one,two);
  m.trashSkills([one.id]);
  assert.equal(fs.readlinkSync(other),one.path);
  assert.equal(fs.lstatSync(path.join(renamed,'one'),{throwIfNoEntry:false}),undefined);
});

test('plugin checks allow real files in the same package only',t=>{
  const {m}=setup(t);
  const base=path.join(m.home,'.codex/plugins/cache/org/tool/v1');
  const dir=path.join(base,'skills/tool');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: tool\ndescription: skill\n---\n[local](../../doc.md) [out](../../../private.md) [escape](../../escape.md)');
  fs.writeFileSync(path.join(base,'doc.md'),'ok');
  fs.writeFileSync(path.join(base,'../private.md'),'private');
  fs.symlinkSync('../private.md',path.join(base,'escape.md'));
  m.state.catalog={repoId:'default',items:[{id:'plugin',repoId:'default',path:dir,name:'tool',slug:'tool',source:'plugin',readOnly:true}]};
  assert.deepEqual(checkSkills(m,{skillIds:['plugin']}).issues.map(i=>i.reference),['../../../private.md','../../escape.md']);
});

test('only verifies variables and absolute paths for known, intact installations',t=>{
  const {m,one,two,source}=setup(t);
  const body=m.readSkillDocument(one.id).body+'\n'+[
    '`$SKILL_DIR/SKILL.md`','`${CLAUDE_SKILL_DIR}/SKILL.md`','`$SKILL_DIR/absent.md`',
    '`'+source+'/two/SKILL.md`','`~/skills/two/SKILL.md`','`$SKILL_DIR/../two/SKILL.md`',
    '`/etc/hosts`'
  ].join('\n');
  m.editSkill(one.id,body);
  const refs=()=>checkSkills(m,{skillIds:[one.id]}).issues.map(i=>i.reference);
  assert.deepEqual(refs(),['../absent/SKILL.md','$SKILL_DIR/absent.md','$SKILL_DIR/../two/SKILL.md','/etc/hosts']);
  fs.unlinkSync(path.join(source,'two'));
  fs.symlinkSync(one.path,path.join(source,'two'));
  assert.ok(refs().includes('~/skills/two/SKILL.md'));
});

test('a linked resource in a peer follows classification even when its skill entry is not mentioned',t=>{
  const {m,one,two,category}=setup(t);
  fs.writeFileSync(path.join(two.path,'notes.md'),'ok');
  m.editSkill(one.id,m.readSkillDocument(one.id).body.replace('two/SKILL.md','two/notes.md'));
  m.moveSkill(two.id,category.id);
  split(m,two);
  assert.equal(fs.readFileSync(one.path+'/../two/notes.md','utf8'),'ok');
  m.editSkill(one.id,m.readSkillDocument(one.id).body.replace('[guide](../two/notes.md#part)',''));
  assert.equal(fs.existsSync(one.path+'/../two/notes.md'),false);
});

test('skills created directly in a repository keep their relative links on the first move',t=>{
  const {m,category}=setup(t);
  const repo=m.repo('default').path;
  for(const name of ['local-a','local-b']){
    fs.mkdirSync(path.join(repo,name));
    fs.writeFileSync(path.join(repo,name,'SKILL.md'),'---\nname: '+name+'\ndescription: skill\n---\n'+
      (name==='local-a'?'[guide](../local-b/SKILL.md)':''));
  }
  m.scan();
  const second=m.state.skills.find(s=>s.slug==='local-b');
  m.moveSkill(second.id,category.id);
  assert.ok(fs.existsSync(repo+'/local-a/../local-b/SKILL.md'));
});

test('a scan repairs a split from a previous version using existing installation entries',t=>{
  const {m,category,one,two}=setup(t);
  split(m,two);
  for(const from of [one,two]){
    fs.unlinkSync(path.join(path.dirname(from.path),from===one?'two':'one'));
    delete from.siblingTargets;
  }
  delete m.repo('default').siblingLinks;
  m.scan();
  verify(m,one,two);
});

test('a physical folder rename together with an edit removes links left by the old reference',t=>{
  const {m,two}=setup(t);
  const old=split(m,two);
  const renamed=old+'-new';
  fs.renameSync(old,renamed);
  fs.writeFileSync(path.join(renamed,'two','SKILL.md'),'---\nname: two\ndescription: changed\n---\n');
  m.scan();
  assert.equal(fs.lstatSync(path.join(renamed,'one'),{throwIfNoEntry:false}),undefined);
  assert.equal(m.repo('default').siblingLinks.length,1);
});
