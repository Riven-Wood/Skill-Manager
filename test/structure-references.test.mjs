import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {Manager} from '../src/core.mjs';
import {applyStructure,restoreStructure} from '../src/structure-storage.mjs';
import {structureReferences} from '../src/structure-references.mjs';
import {referenceHtml} from '../web/structure-references.mjs';

function fixture(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-refs-')));
  const manager=new Manager({home,root:path.join(home,'data space')});
  t.after(()=>{manager.close();fs.rmSync(home,{recursive:true,force:true})});
  const repo=manager.repo('default').path;
  const add=(slug,name)=>{
    const dir=path.join(repo,slug);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: test\n---\n# '+name+'\n');
    return dir;
  };
  const original=add('folder','actual-name'),other=add('reader','reader');
  manager.connectAgent('one',{sourceDirs:[path.join(home,'skills')]});
  const {id}=manager.state.skills.find(s=>s.path===original);
  manager.updatePersonal(id,{displayName:'personal'});
  const entry=manager.state.refs.find(r=>r.skillId===id).path;
  const target={id,path:original,name:'personal',hash:manager.skill(id).hash,...manager.readSkillDocument(id)};
  const outputs=['part-a','part-b'].map(name=>({name,description:'test',body:'Use the result'}));
  const review={id:'sample',mode:'structure',repoId:'default',phase:'ready',targets:[target],
    plans:[{id:'split',sourceIds:[id],outputs,kind:'split'}]};
  const check=()=>structureReferences(manager,review,['split']);
  return {home,manager,original,entry,other,review,check};
}

test('preview resolves real and shared paths, separates ambiguous names and dynamic references, and shows gaps without following links',t=>{
  const {home,manager,original,entry,other,check}=fixture(t);
  fs.appendFileSync(path.join(other,'SKILL.md'),[
    '[source](../folder/SKILL.md)',
    '调用 actual-name。<script>',
    'actual-name-too personal',
    'see '+original+'/SKILL.md',
    'possible ${ROOT}/folder/SKILL.md'
  ].join('\n'));
  fs.mkdirSync(path.join(other,'agents'));
  fs.writeFileSync(path.join(other,'agents','openai.yaml'),'default_prompt: "参考 '+entry+'/SKILL.md"');
  fs.writeFileSync(path.join(other,'notes.txt'),'\n[see](<'+original+'/references/notes.md>)');
  fs.writeFileSync(path.join(other,'picture'),Buffer.from([0,1,2]));
  const external=path.join(home,'external');
  fs.writeFileSync(external,'actual-name');
  fs.symlinkSync(external,path.join(other,'external'));
  const before=structuredClone(manager.state);
  const report=check();
  assert.deepEqual(manager.state,before);
  assert.equal(report.targets[0].name,'actual-name');
  assert.deepEqual(report.targets[0].entries,[{agentId:'one',path:entry}]);
  assert.deepEqual(report.targets[0].outputs,['part-a','part-b']);
  const locations=kind=>report.hits.filter(h=>h.kind===kind).map(h=>[path.basename(h.file),h.line]);
  assert.deepEqual(locations('path'),[['SKILL.md',6],['SKILL.md',9],['openai.yaml',1],['notes.txt',2]]);
  assert.deepEqual(locations('name'),[['SKILL.md',7]]);
  assert.deepEqual(locations('dynamic'),[['SKILL.md',10]]);
  assert.deepEqual(report.omitted.map(o=>path.basename(o.file)),['external','picture']);
  const html=referenceHtml(report,text=>text.replaceAll('<','&lt;'));
  assert.match(html,/实际|actual-name/);
  assert.match(html,/第 9 行/);
  assert.match(html,/未能检查/);
  assert.ok(!html.includes('<script>'));
  assert.equal(check().token,report.token);
  fs.appendFileSync(path.join(other,'notes.txt'),' appended');
  assert.notEqual(check().token,report.token);
  fs.unlinkSync(entry);
  fs.symlinkSync(other,entry);
  assert.throws(check,/接管|占用|指向/);
});

test('recheck follows the chosen originals after apply, without rewriting a caller or changing restore behavior',t=>{
  const {manager,entry,other,review,check}=fixture(t);
  const file=path.join(other,'prompt.txt');
  const original='Read '+entry+'/SKILL.md';
  fs.writeFileSync(file,original);
  const preview=check();
  assert.equal(preview.hits.length,1);
  manager.tx(()=>applyStructure(manager,review,['split']));
  assert.deepEqual(check().targets,preview.targets);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  review.referenceTargets=preview.targets;
  assert.deepEqual(check().hits,preview.hits);
  fs.writeFileSync(file,'Use part-a');
  assert.deepEqual(check().hits,[]);
  manager.tx(()=>restoreStructure(manager,review));
  assert.ok(fs.existsSync(entry));
  assert.equal(fs.readFileSync(file,'utf8'),'Use part-a');
});

test('confirmation rejects a missing or stale reference preview and rechecks the same sources after a successful apply',async t=>{
  const {openReviews}=await import('../src/review.mjs');
  const {manager,other,entry,review}=fixture(t);
  const {handle}=openReviews(manager);
  const sourceIds=review.plans[0].sourceIds;
  const {id}=handle({op:'create',mode:'structure',skillIds:sourceIds});
  handle({op:'report',id,data:{summary:'核对',groups:[{sourceIds,kind:'split',reason:'拆分'}]}});
  handle({op:'report',id,data:{reason:'拆分',outputs:review.plans[0].outputs}});
  const selected=[handle({op:'get',id}).plans[0].id];
  const preview=()=>handle({op:'references',id,selected});
  const apply=referenceToken=>handle({op:'apply',id,selected,referenceToken});
  assert.throws(()=>apply(),/引用/);
  const old=preview();
  assert.equal(old.hits.length,0);
  const file=path.join(other,'prompt.txt'),body='Read '+entry+'/SKILL.md';
  fs.writeFileSync(file,body);
  assert.throws(()=>apply(old.token),/引用/);
  assert.equal(manager.state.trash.length,0);
  assert.ok(fs.existsSync(entry));
  const current=preview();
  assert.equal(current.hits[0].file,file);
  assert.equal(apply(current.token).phase,'applied');
  assert.equal(fs.readFileSync(file,'utf8'),body);
  assert.deepEqual(preview().hits,current.hits);
  assert.equal(handle({op:'restore',id}).phase,'restored');
  assert.ok(fs.existsSync(entry));
});

test('other managed repositories are checked across text chunks and unreadable data is marked separately',t=>{
  const {manager,home,original,check}=fixture(t);
  const repo=manager.createRepo('其他仓库');
  const dir=path.join(repo.path,'caller');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: caller\ndescription: test\n---\n');
  manager.scan();
  const file=path.join(dir,'prompt');
  const body='x'.repeat(256*1024-2)+'\n核对 ~/'+path.relative(home,original)+'/SKILL.md\npath.join(root, skill, "SKILL.md")';
  fs.writeFileSync(file,body);
  const report=check();
  assert.deepEqual(report.hits.map(h=>[h.file,h.kind,h.line]),[[file,'path',2],[file,'dynamic',3]]);
  fs.appendFileSync(file,Buffer.from([255]));
  const invalid=check();
  assert.deepEqual(invalid.hits,[]);
  assert.equal(invalid.omitted[0].file,file);
});
