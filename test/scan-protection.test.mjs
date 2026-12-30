import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import {Manager} from '../src/core.mjs';
import {detachAgent,previewDetach} from '../src/detach.mjs';
import {readCodexInventory} from '../src/codex-inventory.mjs';
import {catalogWarning,scanSummary,syncCatalog} from '../src/skill-catalog.mjs';

const A='default';
function fixture(t) {
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-014-scan-')));
  const m=new Manager({home,root:path.join(home,'db')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  return {m,home,source:path.join(home,'.codex','skills'),repo:m.repo(A).path};
}
function install(dir,name=path.basename(dir)) {
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'SKILL.md');
  fs.writeFileSync(file,'---\nname: '+name+'\ndescription: test\n---\n'+name+'\n');
  return {path:file,name,scope:'user',enabled:true};
}
const running=m=>m.state.jobs.filter(j=>['pending','running'].includes(j.status));

test('disabled and nested entries survive classification, sorting and undo while physical replacement stays blocked',t=>{
  const {m,source}=fixture(t);
  const live=install(path.join(source,'group/live'));
  const hidden=install(path.join(source,'group/child/off'));
  const helper=install(path.join(source,'group/live/vendor/helper'));
  m.connectAgent('codex',{sourceDirs:[source]});
  const group=m.state.categories.find(c=>c.name==='group');
  const target=m.createCategory({repoId:A,name:'target'});
  const all=m.state.skills.map(s=>s.id);
  const before=m.snapshot();
  const update=()=>m.organize({method:'updateCategory',args:[group.id,{name:'renamed'}]});
  hidden.enabled=helper.enabled=false;
  syncCatalog(m,A,{skills:[live,hidden,helper]});
  const blocked=previewDetach(m,{agentId:'codex',mode:'keep'});
  assert.ok(blocked.items.some(i=>i.protection?.includes('helper')&&i.protection.includes('group')));
  assert.ok(blocked.items.some(i=>i.protection?.includes('off')&&i.protection.includes('group')));
  assert.throws(()=>detachAgent(m,blocked),/停用/);
  for(const change of [
    update,
    ()=>m.organize({method:'updateCategory',args:[group.id,{parentId:target.id}]}),
    ()=>m.organize({method:'moveSkills',args:[all,null]}),
    ()=>m.organize({method:'moveMenuNode',args:[{kind:'category',repoId:A,id:group.id}]})
  ]){
    const operation=change();
    assert.ok(operation.undoId);
    assert.deepEqual(m.state.refs,before.refs);
    assert.ok(before.skills.every(s=>m.skill(s.id).path===s.path&&fs.existsSync(s.path)));
    m.undoOrganization(operation.undoId);
    assert.deepEqual(m.state.refs,before.refs);
    assert.ok(before.skills.every(s=>m.skill(s.id).categoryId===s.categoryId));
    assert.equal(m.state.catalog.items[0].codexStatus,'disabled');
  }
  hidden.enabled=helper.enabled=true;
  syncCatalog(m,A,{skills:[live,hidden,helper]});
  const nested=m.state.catalog.items[0];
  const op=update();
  assert.ok(fs.existsSync(path.join(m.state.catalog.items[0].path,'SKILL.md')));
  helper.enabled=false;
  syncCatalog(m,A,{skills:[live,hidden,helper]});
  assert.equal(m.state.catalog.items[0].id,nested.id);
  assert.throws(()=>detachAgent(m,previewDetach(m,{agentId:'codex',mode:'keep'})),/helper/);
  assert.equal(m.category(group.id).name,'renamed');
  m.undoOrganization(op.undoId);
  assert.equal(m.category(group.id).name,'group');
  assert.equal(m.state.catalog.items[0].codexStatus,'disabled');
  assert.equal(m.state.catalog.items[0].path,nested.path);
  helper.enabled=true;
  syncCatalog(m,A,{skills:[live,hidden,helper]});
  const owner=m.state.skills.find(s=>s.name==='live');
  m.moveSkill(owner.id,target.id);
  assert.ok(m.state.catalog.items[0].path.startsWith(m.skill(owner.id).path+path.sep));
  m.trashSkills([owner.id]);
  assert.equal(m.state.catalog.items.length,0);
  m.updateCategory(target.id,{name:'other'});
  m.restoreSkills([owner.id]);
  assert.equal(m.state.catalog.items[0].id,nested.id);
  assert.equal(m.state.catalog.items[0].path,path.join(m.skill(owner.id).path,'vendor/helper'));
});

test('unconfirmed inventory freezes sharing and classification, partial recovery resumes only confirmed skills once', t=>{
  const {m,source,home}=fixture(t);
  const one=install(path.join(source,'one'));
  m.connectAgent('codex',{sourceDirs:[source]});
  const second=m.createRepo('second');
  const other=path.join(home,'other');
  m.connectAgent('other',{repoId:second.id,sourceDirs:[other]});
  m.setUnifiedRepos([A,second.id]);
  syncCatalog(m,A,{skills:[one]});
  const original=m.snapshot().skills[0];
  const lease=m.claim('codex','lease');
  const two=install(path.join(source,'two'));
  m.scan({inventoryScan:true});
  catalogWarning(m,A,'timeout');
  assert.equal(m.activeBatch(lease.id,lease.lease),null);
  assert.equal(m.claim('codex','blocked'),null);
  assert.ok(m.state.skills.every(s=>s.codexStatus==='pending'));
  assert.equal(m.skill(original.id).lastCodexStatus,'enabled');
  assert.equal(m.skill(original.id).codexConfirmedAt,original.codexConfirmedAt);
  assert.equal(m.state.skills.find(s=>s.name==='two').codexConfirmedAt,undefined);
  assert.deepEqual(fs.readdirSync(other),['one']);
  const issues=[{path:two.path,message:'暂时不可读'}];
  syncCatalog(m,A,{skills:[one],errors:issues});
  assert.deepEqual(running(m).map(j=>j.skillId),[original.id]);
  assert.deepEqual(fs.readdirSync(other),['one']);
  syncCatalog(m,A,{skills:[one,one,two]});
  syncCatalog(m,A,{skills:[one,two]});
  assert.equal(running(m).length,2);
  assert.equal(new Set(running(m).map(j=>j.skillId)).size,2);
  assert.deepEqual(fs.readdirSync(other).sort(),['one','two']);
});

test('unreadable or malformed files preserve prior records while good siblings and independent repositories update', t=>{
  const {m,repo,source}=fixture(t);
  const bad=install(path.join(repo,'bad'));
  m.connectAgent('local',{sourceDirs:[source]});
  const before=m.snapshot().skills[0];
  fs.writeFileSync(bad.path,'unfinished');
  const malformed=install(path.join(repo,'unfinished'));
  fs.writeFileSync(malformed.path,'---\nname: [');
  fs.symlinkSync('loop',path.join(source,'loop'));
  install(path.join(source,'fresh'));
  install(path.join(m.createRepo('other').path,'other'));
  m.scan();
  assert.equal(m.skill(before.id).hash,before.hash);
  assert.match(m.skill(before.id).scanError,/本次未更新/);
  assert.deepEqual(m.state.skills.map(s=>s.name).sort(),['bad','fresh','other']);
  assert.equal(m.state.importIssues.length,3);
  assert.ok(fs.existsSync(malformed.path));
  assert.deepEqual(m.claim('local','s').skills.map(s=>s.name),['fresh']);
  install(path.dirname(bad.path),'fixed');
  m.scan();
  assert.equal(m.skill(before.id).scanError,undefined);
  assert.equal(m.skill(before.id).name,'fixed');
  assert.equal(running(m).filter(job=>job.skillId===before.id).length,1);
});

test('a shared link conflict rolls back imported files and links across the group, not an independent repository',t=>{
  const {m,home,source}=fixture(t);
  const a=install(path.join(source,'one')),b=m.createRepo('B'),c=m.createRepo('C');
  m.connectAgent('alpha',{sourceDirs:[source]});
  const beta=path.join(home,'beta');
  m.connectAgent('beta',{repoId:b.id,sourceDirs:[beta]});
  m.setUnifiedRepos([A,b.id]);
  const before=m.snapshot();
  const peer=path.join(beta,'one');
  fs.unlinkSync(peer);
  fs.mkdirSync(peer);
  const fresh=install(path.join(source,'fresh'));
  install(path.join(c.path,'independent'));
  m.scan();
  assert.deepEqual(m.state.refs,before.refs);
  assert.deepEqual(m.state.skills.map(s=>s.name).sort(),['independent','one']);
  assert.ok(fs.lstatSync(path.dirname(fresh.path)).isDirectory());
  assert.ok(fs.existsSync(a.path));
  assert.ok(m.repo(A).scanError&&m.repo(b.id).scanError);
  assert.equal(m.repo(c.id).scanError,undefined);
  assert.equal(scanSummary(before,m.state,c.id).added,1);
  fs.rmdirSync(peer);
  fs.symlinkSync(before.skills[0].path,peer);
  m.scan();
  assert.equal(m.repo(A).scanError,undefined);
  assert.ok(fs.lstatSync(path.dirname(fresh.path)).isSymbolicLink());
});

test('reserved names stay blocked and a physical cache warning survives logical renames', t=>{
  const {m,repo,source}=fixture(t);
  install(path.join(repo,'legacy/old'));
  install(path.join(source,'cache/foreign'));
  install(path.join(repo,'marketplace/discard'));
  const direct=install(path.join(repo,'direct'));
  m.connectAgent('local',{sourceDirs:[source]});
  assert.equal(m.state.skills.length,2);
  const c=m.state.categories[0];
  for(const name of ['Cache','node_modules','marketplace','skill-marketplace','SKILLS-MARKETPLACE']){
    assert.throws(()=>m.createCategory({repoId:A,name}),/保留/);
    assert.throws(()=>m.updateCategory(c.id,{name}),/保留/);
  }
  const b=m.claim('local','s');
  assert.throws(()=>m.applyClassification({batchId:b.id,lease:b.lease,assignments:[{skillId:b.skills[0].id,categoryPath:['cache']}]}),/保留/);
  assert.ok(fs.existsSync(direct.path));
  fs.renameSync(path.join(repo,'legacy'),path.join(repo,'cache'));
  const cache=path.join(repo,'cache');
  install(path.join(cache,'unrelated'));
  const warning=()=>m.scan().issues.some(i=>i.path===cache&&i.error.includes('保留目录'));
  assert.ok(warning());
  assert.equal(m.category(c.id).name,'legacy');
  m.updateCategory(c.id,{name:'fixed'});
  assert.ok(warning());
  assert.ok(fs.existsSync(path.join(cache,'old/SKILL.md')));
  assert.equal(fs.existsSync(path.join(repo,'fixed')),false);
  fs.renameSync(path.join(cache,'old'),path.join(repo,'old'));
  assert.equal(warning(),false);
  assert.equal(m.state.skills.find(s=>s.name==='old').categoryId,c.id);
  assert.ok(fs.lstatSync(path.join(source,'cache/foreign')).isDirectory());
  assert.equal(m.state.skills.length,2);
});

test('summary separates transitions from current counts and deduplicates aliases and errors', t=>{
  const {m,repo}=fixture(t);
  const rows=['one','two','three','four','five'].map(n=>install(path.join(repo,n)));
  m.scan();
  rows[1].enabled=false;
  const extra=install(path.join(m.home,'external'));
  syncCatalog(m,A,{skills:[...rows,extra]});
  const before=m.snapshot();
  rows[0].enabled=false;
  rows[1].enabled=true;
  fs.appendFileSync(rows[2].path,'new');
  fs.writeFileSync(rows[3].path,'invalid');
  const fresh=install(path.join(repo,'fresh'));
  m.scan();
  syncCatalog(m,A,{skills:[...rows.slice(0,4),fresh,fresh]});
  const summary=scanSummary(before,m.state,A);
  assert.deepEqual(summary.changes.map(c=>c.type).sort(),['added','disabled','enabled','error','missing','removed','updated']);
  assert.equal(new Set(summary.changes.map(c=>c.id)).size,7);
  assert.equal(summary.changes.find(c=>c.type==='removed').path,path.dirname(extra.path));
  assert.equal(summary.available,3);
  const next=m.snapshot();
  syncCatalog(m,A,{skills:[fresh],errors:[{path:rows[0].path,message:'busy'}]});
  assert.equal(scanSummary(next,m.state,A).pending,4);
});

test('completed classification survives a branch rename, direct move and undo protect placement, paused bulk unlock queues once', t=>{
  const {m,repo,source}=fixture(t);
  install(path.join(repo,'one'));
  install(path.join(repo,'two'));
  m.connectAgent('local',{sourceDirs:[source]});
  const b=m.claim('local','s');
  m.applyClassification({batchId:b.id,lease:b.lease,assignments:b.skills.map(s=>({skillId:s.id,categoryPath:['first']}))});
  const ids=b.skills.map(s=>s.id), first=m.state.categories[0];
  m.updateCategory(first.id,{name:'second'});
  m.moveMenuNode({repoId:A,kind:'skill',id:ids[1],parentId:first.id,beforeKey:'skill:'+ids[0]});
  assert.ok(ids.every(id=>!m.skill(id).manual));
  assert.equal(m.claim('local','s2'),null);
  const op=m.organize({method:'moveSkills',args:[ids,null]});
  m.undoOrganization(op.undoId);
  assert.ok(ids.every(id=>m.skill(id).manual));
  m.updatePreferences({autoClassify:false});
  assert.deepEqual(m.unlockSkills(ids),{count:2,queued:2});
  assert.deepEqual(m.unlockSkills(ids),{count:0,queued:0});
  assert.equal(m.claim('local','s3'),null);
  assert.equal(running(m).length,2);
  m.updatePreferences({autoClassify:true});
  assert.equal(m.claim('local','s4').skills.length,2);
});

if(process.env.SM_ISOLATED_CODEX==='1')test('real Codex skills/list respects alias and canonical disable rules across reclassification and undo',async t=>{
  const {m,source,home}=fixture(t);
  install(path.join(source,'alpha-sample'));
  install(path.join(source,'beta-sample'));
  m.connectAgent('codex',{sourceDirs:[source]});
  const c=m.createCategory({repoId:A,name:'mixed'}),other=m.createCategory({repoId:A,name:'other'});
  const ids=m.state.skills.map(s=>s.id);
  m.moveSkills(ids,c.id);
  const current=m.state.skills.find(s=>s.name==='alpha-sample');
  const read=async()=>{
    const inventory=await readCodexInventory({home});
    syncCatalog(m,A,inventory);
    assert.equal(inventory.skills.find(s=>s.name==='alpha-sample').enabled,false);
  };
  for(const dir of [current.path,path.join(source,current.slug)]) {
    fs.writeFileSync(path.join(home,'.codex/config.toml'),'[[skills.config]]\npath = '+JSON.stringify(path.join(dir,'SKILL.md'))+'\nenabled = false\n');
    await read();
    const before=m.snapshot();
    assert.throws(()=>detachAgent(m,previewDetach(m,{agentId:'codex',mode:'keep'})),/停用/);
    const op=m.organize({method:'updateCategory',args:[c.id,{name:'renamed',parentId:other.id}]});
    await read();
    m.undoOrganization(op.undoId);
    assert.equal(m.category(c.id).name,'mixed');
    assert.equal(m.category(c.id).parentId,null);
    assert.deepEqual(m.state.refs,before.refs);
    assert.ok(before.refs.every(r=>fs.realpathSync(r.path)===r.target));
    await read();
  }
});

test('replaced skill directories do not transfer a prior identity or prevent independent updates',t=>{
  const {m,repo}=fixture(t);
  const other=m.createRepo('second');
  const old=install(path.join(repo,'first'));
  m.scan();
  const first=m.snapshot().skills[0];
  fs.renameSync(path.dirname(old.path),path.join(m.home,'saved'));
  const fresh=install(path.join(repo,'first'),'replacement');
  install(path.join(other.path,'independent'));
  m.scan();
  assert.match(m.repo(A).scanError,/身份冲突/);
  assert.equal(m.state.skills.find(s=>s.id===first.id).name,'first');
  assert.throws(()=>m.skill(first.id),/目录身份/);
  assert.match(fs.readFileSync(fresh.path,'utf8'),/replacement/);
  assert.deepEqual(m.state.skills.filter(s=>s.repoId===other.id).map(s=>s.name),['independent']);
});

test('an import whose files changed while being copied leaves the source intact',t=>{
  const {m,source}=fixture(t);
  m.connectAgent('local',{sourceDirs:[source]});
  const row=install(path.join(source,'changed'));
  const copy=fs.cpSync;
  t.mock.method(fs,'cpSync',(...args)=>{
    copy(...args);
    fs.appendFileSync(row.path,'second edit');
  });
  m.scan({reportFailures:true});
  assert.match(m.repo(A).scanError,/导入期间文件已变化/);
  assert.equal(m.state.skills.length,0);
  assert.ok(fs.lstatSync(path.dirname(row.path)).isDirectory());
  assert.match(fs.readFileSync(row.path,'utf8'),/second edit/);
});

test('claim blocks externally modified input and continues with the matching versions',t=>{
  const {m,source}=fixture(t);
  const first=install(path.join(source,'first'));
  install(path.join(source,'second'));
  m.connectAgent('local',{sourceDirs:[source]});
  fs.appendFileSync(first.path,'changed');
  const batch=m.claim('local','s');
  assert.deepEqual(batch.skills.map(s=>s.name),['second']);
  assert.ok(m.state.skills.find(s=>s.name==='first').scanError);
  m.scan();
  assert.equal(running(m).filter(j=>j.status==='pending').length,1);
});

test('legacy non-cache plugin keeps its id only for the previous provider, repository and path after absence',async t=>{
  const {m,home}=fixture(t);
  const {createHash}=await import('node:crypto');
  const dir=path.join(home,'plugins','first');
  const one={...install(dir,'same'),pluginId:'demo@source'};
  const oldId='entry-'+createHash('sha256').update(JSON.stringify([A,one.pluginId,one.name])).digest('hex').slice(0,32);
  m.tx(()=>{m.state.catalog={repoId:A,agentId:'codex',items:[{
    repoId:A,id:oldId,path:dir,source:'plugin',name:one.name,readOnly:true,codexStatus:'enabled'
  }]}});
  m.updatePersonal(oldId,{favorite:true});
  m.reloadCommittedState();
  syncCatalog(m,A,{skills:[]});
  m.reloadCommittedState();
  const two={...install(path.join(home,'plugins','other'),'same'),pluginId:one.pluginId};
  syncCatalog(m,A,{skills:[two,{...one,name:'renamed'}]});
  const rows=m.state.catalog.items;
  assert.equal(rows.length,2);
  assert.equal(rows.find(s=>s.favorite).id,oldId);
  assert.equal(rows.find(s=>s.favorite).name,'renamed');
  syncCatalog(m,A,{skills:[{...one,pluginId:'demo@different'}]});
  assert.equal(m.state.catalog.items[0].favorite,undefined);
  assert.notEqual(m.state.catalog.items[0].id,oldId);
});

test('a Codex rebind creates no new cross-repository links until the inventory is confirmed',t=>{
  const {m,source,home}=fixture(t);
  m.connectAgent('codex',{sourceDirs:[source]});
  const b=m.createRepo('B'),c=m.createRepo('C');
  install(path.join(c.path,'extra'));
  m.connectAgent('peer',{repoId:c.id,sourceDirs:[path.join(home,'peer')]});
  m.setUnifiedRepos([b.id,c.id]);
  m.inventoryScan=true;
  m.bindAgent('codex',b.id);
  catalogWarning(m,b.id,'timeout');
  assert.deepEqual(fs.readdirSync(source),[]);
  syncCatalog(m,b.id,{skills:[]});
  assert.deepEqual(fs.readdirSync(source),['extra']);
});

test('a failed second inventory keeps preexisting shares between peers after adding the Codex entry',t=>{
  const {m,source,home}=fixture(t);
  const second=m.createRepo('B');
  const peer=path.join(home,'second');
  install(path.join(second.path,'shared'));
  m.connectAgent('first',{sourceDirs:[path.join(home,'first')]});
  m.connectAgent('second',{repoId:second.id,sourceDirs:[peer]});
  m.setUnifiedRepos([A,second.id]);
  const first=path.join(home,'first/shared');
  const before=fs.readlinkSync(first);
  m.inventoryScan=true;
  m.connectAgent('codex',{sourceDirs:[source]});
  syncCatalog(m,A,{skills:[]});
  assert.deepEqual(fs.readdirSync(source),['shared']);
  catalogWarning(m,A,'second request failed');
  assert.equal(fs.readlinkSync(first),before);
  assert.equal(m.state.skills[0].codexStatus,'pending');
});
