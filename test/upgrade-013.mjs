import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {Manager} from '../src/core.mjs';

import {openReviews} from '../src/review.mjs';
if(!process.argv[2])throw Error('请指定 0.13.0、0.14.0 或 0.15.0 源码目录');
const oldSource=path.resolve(process.argv[2]);
const version=JSON.parse(fs.readFileSync(path.join(oldSource,'package.json'))).version;
assert.ok(['0.13.0','0.14.0','0.15.0'].includes(version));
const {Manager:Old}=await import(pathToFileURL(path.join(oldSource,'src/core.mjs')));
const {openReviews:prior}=await import(pathToFileURL(path.join(oldSource,'src/review.mjs')));
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-upgrade-')));
const config={home,root:path.join(home,'db')};
let m;
try{
 m=new Old(config);
 const source=path.join(home,'source');
 for(const name of ['one','two','three']){
   fs.mkdirSync(path.join(source,'docs',name),{recursive:true});
   fs.writeFileSync(path.join(source,'docs',name,'SKILL.md'),'---\nname: '+name+'\ndescription: Test\n---\n原版正文。');
 }
 m.connectAgent('fixture',{sourceDirs:[source]});
 const [a,b,c]=m.state.skills;
 m.trashSkills([c.id]);
 const op=m.organize({method:'moveSkills',args:[[b.id],null]});
 m.updatePersonal(a.id,{favorite:true,note:'保留'});
 m.recordUsage(a.id);
 const review=prior(m,null).handle;
 const job=review({op:'create',mode:'regular',skillIds:[a.id]});
 const id=job.id;
 review({op:'report',id,data:{summary:'校对',findings:[{skillId:a.id,kind:'edit',original:'原版正文。',replacement:'修改正文。',issue:'措辞',reason:'说明'}]}});
 const finding=review({op:'get',id}).findings[0];
 review({op:'apply',id,selected:[finding.id]});
 assert.match(m.readSkill(a.id),/修改正文/);
 const deep=review({op:'create',mode:'deep',skillIds:[a.id],task:'旧版任务',rubric:'旧版评分'}).id;
 review({op:'report',id:deep,data:{summary:'验证',findings:[]}});
 review({op:'start',id:deep,selected:[]});
 const runs=review({op:'runs',id:deep}).ids;
 review({op:'submit',id:deep,data:{id:runs[0],session:'legacy',model:'test',output:'旧样本',evidence:'记录',leak:false}});
 const history=version==='0.15.0'?m.db.prepare('SELECT * FROM skill_history').all():[];
 const expected=structuredClone(m.state);
 if(version==='0.13.0')expected.skills.find(s=>s.id===a.id).useCount=0;
 else {
   const {saveDraft}=await import(pathToFileURL(path.join(oldSource,'src/drafts.mjs')));
   const {version,body}=m.readSkillDocument(a.id);
   saveDraft(m,{id:crypto.randomUUID(),skillId:a.id,original:body,version,body:'未提交的草稿',revision:0});
 }
 m.close();
 for(let i=0;i<2;i++){
   m=new Manager(config);
   assert.deepEqual(JSON.parse(JSON.stringify(m.state)),JSON.parse(JSON.stringify(expected)));
   if(version!=='0.13.0'){
     assert.equal(m.db.prepare('SELECT body FROM drafts WHERE skillId=?').get(a.id).body,'未提交的草稿');
     assert.deepEqual(m.db.prepare('SELECT * FROM skill_history').all(),history);
   }
   const get=openReviews(m,null).handle;
   assert.equal(get({op:'get',id}).phase,'applied');
   assert.deepEqual(get({op:'runs',id:deep}).ids,runs.slice(1));
   assert.equal(get({op:'get',id:deep}).calls.partial,true);
   assert.equal(m.db.prepare('PRAGMA user_version').get().user_version,16);
   assert.deepEqual(get({op:'templates',repoId:'default'}),[]);
   m.close();
 }
 m=new Manager(config);
 const handle=openReviews(m,null).handle;
 for(const run of runs.slice(1))handle({op:'submit',id:deep,data:{id:run,session:run,model:'test',output:'新样本',evidence:'记录',leak:false}});
 const outputs=JSON.parse(handle({op:'blind',id:deep}).split('\n').at(-1));
 assert.equal(outputs.filter(s=>s.output==='旧样本').length,1);
 handle({op:'grades',id:deep,data:{session:'judge',model:'judge',scores:outputs.map(({id})=>({id,score:80,reason:'完成',pass:true}))}});
 assert.equal(handle({op:'get',id:deep}).cases[0].result.groups.length,2);
 handle({op:'restore',id});
 assert.match(m.readSkill(a.id),/原版正文/);
 m.undoOrganization(op.undoId);
 m.restoreSkills([c.id]);
 for(const s of m.state.skills)assert.equal(fs.realpathSync(path.join(source,'docs',s.slug)),s.path);
 assert.equal(m.state.skills.length,3);
 assert.equal(fs.readdirSync(path.join(config.root,'backups')).filter(x=>x.endsWith('.sqlite')).length,1);
 console.log(version,'generated DB: restart x2, review rollback, layout undo, trash restore, shared links checked');
}finally{m?.close();fs.rmSync(home,{recursive:true,force:true})}
