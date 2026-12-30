import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../src/core.mjs';

function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-repair-'))),source=path.join(base,'agent'),root=path.join(base,'data');
 const write=(p,body='Original')=>{fs.mkdirSync(p,{recursive:true});fs.writeFileSync(path.join(p,'SKILL.md'),`---\nname: same-name\ndescription: Review\n---\n${body}`)};
 write(path.join(source,'one'));write(path.join(source,'two'),'Second');let m=new Manager({root,home:base});m.connectAgent('test',{sourceDirs:[source]});
 t.after(()=>{m.close();fs.rmSync(base,{recursive:true,force:true})});
 return {base,source,root,write,get m(){return m},restart(){m.close();m=new Manager({root,home:base})},redirect(index,body='External edit'){const r=m.state.refs[index],external=path.join(base,'external',String(index));write(external,body);fs.unlinkSync(r.path);fs.symlinkSync(external,r.path);return {r,external}}};
}
test('same-name skills keep separate personal names through classification, edits and restart',t=>{
 const f=fixture(t),[a,b]=f.m.state.skills,body=f.m.readSkill(a.id),c=f.m.createCategory({repoId:'default',name:'合同'});
 f.m.updatePersonal(a.id,{displayName:'采购合同',note:'付款条款'});f.m.updatePersonal(b.id,{displayName:'销售合同'});f.m.moveSkill(a.id,c.id);f.m.scan();f.restart();
 assert.equal(f.m.skill(a.id).displayName,'采购合同');assert.equal(f.m.skill(b.id).displayName,'销售合同');assert.equal(f.m.readSkill(a.id),body);assert.equal(f.m.skill(a.id).manual,true);
 f.m.updatePersonal(a.id,{displayName:''});assert.equal(f.m.skill(a.id).note,'付款条款');assert.equal(f.m.skill(b.id).displayName,'销售合同');
});
test('preview and repair preserve both versions, manual categories and original metadata',t=>{
 const f=fixture(t),s=f.m.state.skills[0],c=f.m.createCategory({repoId:'default',name:'法律'});f.m.moveSkill(s.id,c.id);f.m.updatePersonal(s.id,{displayName:'自定义合同',note:'保留',favorite:true});
 const before=structuredClone(f.m.state.skills),{r,external}=f.redirect(0),p=f.m.previewReferenceRepair({repoId:'default'});
 assert.equal(p.items.length,1);assert.equal(p.items[0].status,'different');assert.ok(p.items[0].changedFiles.some(x=>x.path==='SKILL.md'));assert.equal(p.items[0].repairable,true);
 const result=f.m.repairReferences({previewId:p.id,paths:[r.path]});assert.equal(result.count,1);assert.equal(fs.realpathSync(r.path),r.target);assert.deepEqual(f.m.state.skills,before);
 assert.match(fs.readFileSync(path.join(external,'SKILL.md'),'utf8'),/External edit/);
 assert.match(fs.readFileSync(path.join(result.backups[0].externalCopy,'SKILL.md'),'utf8'),/External edit/);
 assert.equal(fs.readlinkSync(result.backups[0].entry),external);f.m.scan();f.restart();assert.equal(f.m.snapshot().referenceIssues.length,0);assert.equal(f.m.skill(s.id).displayName,'自定义合同');
});
test('a changed external version or changed repository invalidates the preview without partial writes',t=>{
 const f=fixture(t),first=f.redirect(0),second=f.redirect(1),p=f.m.previewReferenceRepair({repoId:'default'});
 fs.appendFileSync(path.join(second.external,'SKILL.md'),'Changed after preview');
 assert.throws(()=>f.m.repairReferences({previewId:p.id,paths:p.items.map(x=>x.path)}),/变化|重新预览/);assert.equal(fs.readlinkSync(first.r.path),first.external);assert.equal(fs.readlinkSync(second.r.path),second.external);
 const next=f.m.previewReferenceRepair({repoId:'default'});fs.appendFileSync(path.join(first.r.target,'SKILL.md'),'Local edit');
 assert.throws(()=>f.m.repairReferences({previewId:next.id,paths:[first.r.path]}),/变化|重新预览/);
});
test('repair rolls back every reference and leaves original content intact after a filesystem failure',t=>{
 const f=fixture(t),a=f.redirect(0),b=f.redirect(1),p=f.m.previewReferenceRepair({repoId:'default'}),original=f.m.link.bind(f.m);let calls=0;
 f.m.link=(...args)=>{if(++calls===2)throw Error('simulated link failure');return original(...args)};
 assert.throws(()=>f.m.repairReferences({previewId:p.id,paths:p.items.map(x=>x.path)}),/simulated/);
 assert.equal(fs.readlinkSync(a.r.path),a.external);assert.equal(fs.readlinkSync(b.r.path),b.external);assert.match(fs.readFileSync(path.join(b.external,'SKILL.md'),'utf8'),/External edit/);assert.equal(fs.existsSync(path.join(f.root,'transaction.json')),false);
});
test('missing links can be restored while unsafe replacements and unreviewed paths cannot be overwritten',t=>{
 const f=fixture(t),[a,b]=f.m.state.refs;fs.unlinkSync(a.path);fs.unlinkSync(b.path);fs.writeFileSync(b.path,'personal file');
 const p=f.m.previewReferenceRepair({repoId:'default'});assert.equal(p.items.find(x=>x.path===a.path).status,'missing');assert.equal(p.items.find(x=>x.path===b.path).repairable,false);
 assert.throws(()=>f.m.repairReferences({previewId:p.id,paths:[b.path]}),/安全|修复/);assert.throws(()=>f.m.repairReferences({previewId:p.id,paths:[path.join(f.base,'untracked')]}),/预览|引用/);
 f.m.repairReferences({previewId:p.id,paths:[a.path]});assert.equal(fs.realpathSync(a.path),a.target);assert.equal(fs.readFileSync(b.path,'utf8'),'personal file');
});
test('physical replacement directories are backed up without changing the library version',t=>{
 const f=fixture(t),r=f.m.state.refs[0];fs.unlinkSync(r.path);f.write(r.path,'Physical replacement');const p=f.m.previewReferenceRepair({repoId:'default'});
 const result=f.m.repairReferences({previewId:p.id,paths:[r.path]});assert.match(fs.readFileSync(path.join(result.backups[0].entry,'SKILL.md'),'utf8'),/Physical replacement/);assert.match(fs.readFileSync(path.join(r.target,'SKILL.md'),'utf8'),/Original/);
 assert.throws(()=>f.m.repairReferences({previewId:p.id,paths:[r.path]}),/失效|预览/);
});
