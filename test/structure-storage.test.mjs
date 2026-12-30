import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';
import {applyStructure,restoreStructure,structureWarning} from '../src/structure-storage.mjs';

function fixture(t,configure=()=>{}) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-structure-')));
  const root=path.join(home,'store'),source=path.join(home,'agent');
  let m=new Manager({root,home});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  for (const name of ['alpha','beta','gamma']) {
    const dir=path.join(source,'Work',name);
    fs.mkdirSync(path.join(dir,'scripts'),{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: Task\nallowed-tools: Read\n---\n# '+name+'\nTask\n');
    fs.writeFileSync(path.join(dir,'scripts',name+'.sh'),'exit 0',{mode:0o755});
    configure(dir,name);
  }
  m.connectAgent('example',{sourceDirs:[source]});
  const targets=m.state.skills.map(s=>({id:s.id,name:s.name,path:s.path,hash:s.hash,version:m.readSkillDocument(s.id).version}));
  const id=name=>targets.find(s=>s.name===name).id;
  const output=name=>({name,description:'技能：测试',body:'# 工作步骤\n见 scripts/alpha.sh'});
  const split={id:'A',kind:'split',sourceIds:[id('alpha')],outputs:[output('first'),output('second')]};
  const merge={id:'B',kind:'merge',sourceIds:[id('alpha'),id('beta')],outputs:[output('combined')]};
  const review={repoId:'default',phase:'ready',targets,plans:[split,merge]};
  const apply=(ids,save)=>m.tx(()=>applyStructure(m,review,ids),save);
  const restore=()=>m.tx(()=>restoreStructure(m,review));
  return {root,source,review,split,merge,apply,restore,get m(){return m},restart(){m.close();m=new Manager({root,home})}};
}

test('split preserves metadata, files and tools, and restores original Agent entries after restart',t=>{
  const f=fixture(t),m=f.m;
  const before=m.snapshot(),original=m.skill(f.split.sourceIds[0]);
  const originalFile=path.join(f.source,'Work/alpha/SKILL.md');
  const body=fs.readFileSync(originalFile);
  assert.equal(structureWarning(m,f.split),'');
  f.apply(['A']);
  assert.equal(f.review.phase,'applied');
  assert.deepEqual(f.review.applied,['A']);
  assert.equal(m.state.trash.length,1);
  assert.equal(fs.existsSync(originalFile),false);
  for(const name of ['first','second']){
    const s=m.state.skills.find(x=>x.name===name);
    assert.equal(s.categoryId,original.categoryId);
    assert.ok(s.manual);
    assert.equal(fs.realpathSync(path.join(f.source,name)),s.path);
    assert.match(m.readSkill(s.id),/allowed-tools: Read/);
    assert.equal(s.description,'技能：测试');
    assert.equal(fs.statSync(path.join(s.path,'scripts/alpha.sh')).mode&0o777,0o755);
  }
  f.restart();
  f.m.scan();
  f.restore();
  assert.equal(f.review.phase,'restored');
  assert.deepEqual(fs.readFileSync(originalFile),body);
  assert.deepEqual(f.m.state.refs.map(r=>r.path).sort(),before.refs.map(r=>r.path).sort());
  assert.deepEqual(f.m.state.trash.map(s=>s.name).sort(),['first','second']);
});

test('merge shares one copy of identical resources and preserves unique files from each skill',t=>{
  const f=fixture(t,dir=>fs.writeFileSync(path.join(dir,'LICENSE'),'license'));
  f.apply(['B']);
  assert.deepEqual(fs.readdirSync(path.join(f.source,'combined/scripts')).sort(),['alpha.sh','beta.sh']);
  assert.equal(fs.readFileSync(path.join(f.source,'combined/LICENSE'),'utf8'),'license');
  assert.equal(f.m.state.skills.length,2);
  assert.equal(f.m.state.trash.length,2);
  f.restore();
  assert.deepEqual(fs.readdirSync(path.join(f.source,'Work')).sort(),['alpha','beta','gamma']);
});

test('conflicting resources, incompatible frontmatter, links and nested skills are blocked before writing',t=>{
  for(const change of [
    (dir,name)=>fs.writeFileSync(path.join(dir,'LICENSE'),name),
    (dir,name)=>{if(name==='alpha')fs.appendFileSync(path.join(dir,'scripts','beta.sh'),'different')},
    (dir,name)=>{if(name==='alpha')fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: alpha\ndescription: Task\nallowed-tools: Read Edit\n---\nWork')},
    dir=>fs.symlinkSync('scripts/alpha.sh',path.join(dir,'link')),
    dir=>fs.writeFileSync(path.join(dir,'scripts','SKILL.md'),'# Nested\nTask')
  ]){
    const f=fixture(t,change),before=f.m.snapshot();
    assert.ok(structureWarning(f.m,f.merge));
    assert.throws(()=>f.apply(['B']));
    assert.deepEqual(f.m.snapshot(),before);
    assert.ok(!fs.existsSync(path.join(f.source,'combined')));
  }
});

test('invalid names, overlap, foreign source IDs and collisions cannot modify the warehouse',t=>{
  const f=fixture(t),before=f.m.snapshot();
  assert.throws(()=>f.apply([]));
  assert.throws(()=>f.apply(['A','A']));
  assert.throws(()=>f.apply(['A','B']));
  f.split.warning='方案预览时检测到冲突';
  assert.throws(()=>f.apply(['A']),/冲突/);
  delete f.split.warning;
  for(const name of ['../outside','beta','cache','first','skills-marketplace','bad/name']){
    f.split.outputs[1].name=name;
    assert.ok(structureWarning(f.m,f.split));
    assert.throws(()=>f.apply(['A']));
  }
  f.split.outputs[1].name='second';
  f.review.targets=f.review.targets.filter(s=>s.name!=='alpha');
  assert.throws(()=>f.apply(['A']));
  assert.deepEqual(f.m.snapshot(),before);
});

test('failed review persistence rolls back every generated directory and original link',t=>{
  const f=fixture(t),before=f.m.snapshot(),parent=path.dirname(f.review.targets[0].path);
  assert.throws(()=>f.apply(['A'],()=>{throw Error('commit failed')}),/commit failed/);
  assert.deepEqual(f.m.snapshot(),before);
  assert.deepEqual(fs.readdirSync(parent).sort(),['alpha','beta','gamma']);
  for(const r of before.refs)assert.equal(fs.realpathSync(r.path),r.target);
  assert.equal(fs.existsSync(path.join(f.source,'first')),false);
});

test('edited inputs, replaced references and disabled originals cannot be retired',t=>{
  for(const mutate of [
    f=>fs.appendFileSync(path.join(f.m.skill(f.split.sourceIds[0]).path,'SKILL.md'),'new'),
    f=>fs.unlinkSync(path.join(f.source,'Work/alpha')),
    f=>{f.m.skill(f.split.sourceIds[0]).codexStatus='disabled'}
  ]){
    const f=fixture(t); mutate(f);
    assert.throws(()=>f.apply(['A']));
    assert.equal(f.m.state.trash.length,0);
  }
});

test('restore declines changed outputs and changed backups, including modified resources',t=>{
  for(const mutate of [
    f=>fs.appendFileSync(path.join(f.source,'combined/scripts/alpha.sh'),'new'),
    f=>fs.appendFileSync(path.join(f.m.state.trash[0].path,'SKILL.md'),'new'),
    f=>fs.unlinkSync(path.join(f.source,'combined')),
    f=>fs.mkdirSync(path.join(f.source,'Work/alpha'))
  ]){
    const f=fixture(t); f.apply(['B']); mutate(f);
    const before=f.m.snapshot();
    assert.throws(()=>f.restore());
    assert.deepEqual(f.m.snapshot(),before);
    assert.ok(fs.existsSync(f.m.state.skills.find(s=>s.name==='combined').path));
  }
});

test('one selection shares split and merged skills across linked agents, restore returns both inventories',t=>{
  const f=fixture(t),m=f.m;
  const branch=m.createRepo('附属仓库'),peer=path.join(m.home,'peer');
  m.connectAgent('peer',{sourceDirs:[peer],repoId:branch.id});
  m.setUnifiedRepos(['default',branch.id]);
  const before=m.state.refs.map(r=>r.path).sort();
  f.merge.sourceIds=f.review.targets.filter(s=>s.name!=='alpha').map(s=>s.id);
  f.merge.outputs[0].body='使用 scripts/beta.sh 和 scripts/gamma.sh';
  f.apply(['A','B']);
  assert.deepEqual(m.state.trash.map(s=>s.name).sort(),['alpha','beta','gamma']);
  for(const dir of [peer,f.source]){
    for(const slug of ['combined','first','second']){
      assert.equal(fs.realpathSync(path.join(dir,slug)),m.state.skills.find(s=>s.slug===slug).path);
    }
  }
  f.restore();
  assert.deepEqual(m.state.refs.map(r=>r.path).sort(),before);
  assert.deepEqual(m.state.trash.map(s=>s.name).sort(),['combined','first','second']);
});

function addSuite(f,...names){
  const sourceIds=names.map(name=>f.review.targets.find(t=>t.name===name).id);
  const plan={id:'C',kind:'suite',suiteName:'文书处理',sourceIds,outputs:[]};
  f.review.plans.push(plan);
  return plan;
}

test('suite keeps independent members, classification, contents and Agent links, then restores locations after restart',t=>{
  const f=fixture(t,(dir,name)=>{
    fs.writeFileSync(path.join(dir,'LICENSE'),name);
    if(name==='gamma')fs.appendFileSync(path.join(dir,'SKILL.md'),'[use](../alpha/SKILL.md)');
  });
  const suite=addSuite(f,'alpha','beta');
  const originals=suite.sourceIds.map(id=>structuredClone(f.m.skill(id)));
  f.m.tx(()=>{f.m.skill(suite.sourceIds[1]).keepDisabledPath=true});
  assert.equal(structureWarning(f.m,suite),'');
  f.apply(['C']);
  assert.equal(f.m.state.trash.length,0);
  for(const old of originals){
    const current=f.m.skill(old.id);
    assert.equal(current.suite,suite.suiteName);
    assert.equal(current.path,path.join(f.m.repo('default').path,'套件',suite.suiteName,old.slug));
    assert.equal(current.categoryId,old.categoryId);
    assert.equal(current.hash,old.hash);
    assert.equal(fs.realpathSync(path.join(f.source,'Work',old.slug)),current.path);
    assert.equal(fs.realpathSync(old.path),current.path);
  }
  f.restart();f.m.scan();f.restore();
  assert.equal(f.review.phase,'restored');
  for(const old of originals){
    const current=f.m.skill(old.id);
    assert.equal(current.path,old.path);
    assert.equal(current.suite,undefined);
    assert.equal(current.previousLocation,undefined);
    assert.equal(fs.realpathSync(path.join(f.source,'Work',old.slug)),old.path);
    assert.ok(fs.lstatSync(old.path).isDirectory());
  }
  assert.equal(structureWarning(f.m,suite),'');
});

test('mixed suite and merge are atomic, including persistence failure and rollback of both changes',t=>{
  const f=fixture(t);
  const dir=path.join(f.m.repo('default').path,'delta');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: delta\ndescription: D\n---\n# D');
  f.m.scan();
  const skill=f.m.state.skills.find(s=>s.name==='delta');
  f.review.targets.push({...skill,version:f.m.readSkillDocument(skill.id).version});
  addSuite(f,'gamma','delta');
  const before=f.m.snapshot();
  assert.throws(()=>f.apply(['C','B'],()=>{throw Error('commit failed')}),/commit failed/);
  assert.deepEqual(f.m.snapshot(),before);
  for(const s of before.skills)assert.ok(fs.lstatSync(s.path).isDirectory());
  for(const r of before.refs)assert.equal(fs.realpathSync(r.path),r.target);
  f.apply(['C','B']);
  assert.deepEqual(f.m.state.trash.map(s=>s.name).sort(),['alpha','beta']);
  assert.deepEqual(f.m.state.skills.map(s=>s.name).sort(),['combined','delta','gamma']);
  f.restore();
  for(const s of before.skills)assert.equal(f.m.skill(s.id).path,s.path);
  assert.deepEqual(f.m.state.trash.map(s=>s.name),['combined']);
});

test('suite rejects unsafe, occupied, duplicate or overlapping groups before any change',t=>{
  const f=fixture(t);
  const plan=addSuite(f,'alpha','beta');
  const repo=f.m.repo('default').path;
  fs.mkdirSync(path.join(repo,'套件','其他','existing'),{recursive:true});
  fs.symlinkSync(path.join(repo,'Work'),path.join(repo,'套件','link'));
  const initial=f.m.snapshot();
  for(const name of ['','..','../test','test/dir','cache','link','其他']){
    plan.suiteName=name;
    assert.ok(structureWarning(f.m,plan),name);
    assert.throws(()=>f.apply(['C']));
  }
  plan.suiteName='文书处理';
  assert.throws(()=>f.apply(['C','A']));
  assert.deepEqual(f.m.snapshot(),initial);
  f.apply(['C']);
  plan.suiteName='另一套';
  assert.ok(structureWarning(f.m,plan));
});

test('suite undo refuses edits, replaced old locations and changed Agent links',t=>{
  for(const change of [
    (f,s)=>fs.appendFileSync(path.join(s.path,'SKILL.md'),'changed'),
    (f,s,old)=>fs.mkdirSync(old),
    (f,s,old)=>fs.symlinkSync(s.path,old),
    (f,s)=>fs.unlinkSync(path.join(f.source,'Work',s.slug))
  ]){
    const f=fixture(t);
    const suite=addSuite(f,'alpha','beta'),id=suite.sourceIds[1];
    const old=f.m.skill(id).path;
    f.apply(['C']);
    change(f,f.m.skill(id),old);
    const before=f.m.snapshot();
    assert.throws(()=>f.restore());
    assert.deepEqual(f.m.snapshot(),before);
    for(const id of suite.sourceIds)assert.ok(fs.lstatSync(f.m.skill(id).path).isDirectory());
  }
});

test('suite references identify the destination, require confirmation and survive review reload',async t=>{
  const {openReviews}=await import('../src/review.mjs');
  const f=fixture(t);
  let {handle}=openReviews(f.m);
  const skillIds=f.merge.sourceIds;
  const {id}=handle({op:'create',mode:'structure',structureIntent:'suite',skillIds});
  handle({op:'report',id,data:{summary:'核对',groups:[{kind:'suite',sourceIds:skillIds,reason:'互补'}]}});
  handle({op:'report',id,data:{suiteName:'文书处理',reason:'配套使用'}});
  const selected=handle({op:'get',id}).plans.map(p=>p.id);
  const preview=()=>handle({op:'references',id,selected});
  const before=preview();
  assert.equal(before.targets.length,2);
  for(const target of before.targets){
    assert.equal(target.suiteName,'文书处理');
    assert.deepEqual(target.outputs,[]);
  }
  assert.throws(()=>handle({op:'apply',id,selected}),/引用/);
  assert.equal(handle({op:'apply',id,selected,referenceToken:before.token}).phase,'applied');
  f.restart();
  handle=openReviews(f.m).handle;
  assert.deepEqual(preview().targets,before.targets);
  assert.equal(handle({op:'restore',id}).phase,'restored');
  for(const t of before.targets)assert.equal(f.m.skill(t.id).path,t.path);
});
