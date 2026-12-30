import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Manager} from '../src/core.mjs';
import {workflowAction} from '../src/workflows.mjs';
import {savePackage} from '../src/workflow-package.mjs';
import {syncCatalog} from '../src/skill-catalog.mjs';
import {runPlan,checkRunStep,stageGuide,stagePrompt} from '../src/run-guide.mjs';

const repoId='default';
const file=s=>path.join(s.path,'SKILL.md');
const request=w=>({repoId,workflowId:w.id,workflowRevision:w.revision});

function setup(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sm-runs ')));
  const m=new Manager({home,root:path.join(home,'data')});
  t.after(()=>{m.close();fs.rmSync(home,{recursive:true,force:true})});
  for(const name of ['one','two']){
    const dir=path.join(m.repo(repoId).path,name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+name+'\ndescription: '+name+' 的简介\n---\n原技能正文');
    fs.writeFileSync(path.join(dir,'附件.md'),'原附件');
  }
  m.scan();
  const [a,b]=['one','two'].map(slug=>m.state.skills.find(s=>s.slug===slug));
  const flow=workflowAction(m,{op:'save',repoId,name:'报告',goal:'交付报告',steps:[
    {skillId:a.id},{skillId:b.id,purpose:'整理意见',condition:'需要意见时'}
  ]});
  return {m,a,b,flow,create:patch=>runPlan(m,{...request(flow),...patch})};
}

test('普通工作流锁定来源和版本，只重验当前技能，重启后仍能核对',t=>{
  const {m,a,b,flow,create}=setup(t);
  const run=create({path:'/伪造',steps:[{skillPath:'/伪造'}]});
  assert.equal(run.mode,'normal');
  assert.equal(run.workflowName,flow.name);
  assert.deepEqual(run.steps.map(s=>s.skillPath),[file(a),file(b)]);
  assert.equal(run.steps[0].purpose,'one 的简介');
  assert.deepEqual(run.steps.map(s=>[s.format,s.parts,s.deliverable,s.required]),[['md','','',[]],['md','','',[]]]);
  assert.doesNotMatch(JSON.stringify(run),/原技能正文|原附件|伪造/);
  m.moveSkill(a.id,m.createCategory({repoId,name:'报告类'}).id);
  m.reloadCommittedState();
  for(const [status,reason] of [['disabled',/停用/],['pending',/待确认/],['missing',/未识别/]]){
    m.skill(b.id).codexStatus=status;
    checkRunStep(m,JSON.parse(JSON.stringify(run)),0);
    assert.throws(()=>checkRunStep(m,run,1),reason);
    assert.throws(()=>create(),reason);
  }
  delete m.skill(b.id).codexStatus;
  checkRunStep(m,run,1);
  m.trashSkills([b.id]);
  checkRunStep(m,run,0);
  assert.throws(()=>checkRunStep(m,run,1),/移除|删除|不存在/);
});

test('配置逐步对应，只允许填写指定要求和本阶段的材料文件名',t=>{
  const {create,m,flow}=setup(t);
  const required=['材料.pdf','提纲.txt'];
  const run=create({plans:[{parts:'第一章',deliverable:'结论',format:'pdf',required},{}]});
  required[0]='外部修改';
  assert.equal(run.steps[0].required[0],'材料.pdf');
  for(const config of [null,[],{parts:null},{deliverable:2},{parts:'长'.repeat(501)},{format:'xml'},
    {format:['md']},{required:'a'},{required:Array.from({length:11},(_,i)=>String(i))},
    {skillPath:'/绝对路径'},{sourceStamp:'假冒'},{required:['a','A']},{required:['é','e\u0301']},
    ...['',null,12,'.','..','.隐藏','../a','a/b','a\\b','a:b','a\0','a\n','\u202eabc','a'.repeat(101)]
      .map(name=>({required:[name]}))])
    assert.throws(()=>create({plans:[config,{}]}));
  for(const plans of [null,{},[],[{}],[{},{},{}]])assert.throws(()=>create({plans}));
  for(const format of ['md','txt','docx','pdf','xlsx','csv','json'])
    assert.equal(create({plans:[{format},{}]}).steps[0].format,format);
  assert.throws(()=>create({repoId:m.createRepo('另一个仓库').id}));
  assert.throws(()=>create({workflowRevision:flow.revision+1}));
});

test('磁盘变化、扫描后的新版本、技能目录和手册替换都不得沿用旧交接',t=>{
  const {m,a,b,flow,create}=setup(t);
  const run=create();
  fs.writeFileSync(path.join(a.path,'附件.md'),'新附件');
  assert.throws(()=>create(),/变化/);
  assert.throws(()=>checkRunStep(m,run,0),/变化/);
  m.scan();
  assert.throws(()=>checkRunStep(m,run,0),/变化/);
  checkRunStep(m,create(),0);
  fs.renameSync(b.path,b.path+'.old');
  fs.cpSync(b.path+'.old',b.path,{recursive:true});
  assert.throws(()=>checkRunStep(m,run,1),/目录/);
  fs.appendFileSync(file(flow),'外部修改');
  assert.throws(()=>create(),/手册/);
  assert.throws(()=>checkRunStep(m,run,0),/手册/);
});

test('编辑和移除工作流使旧调用失效，不能改用同名工作流',t=>{
  const {m,flow,create}=setup(t);
  const run=create();
  const next=workflowAction(m,{...flow,op:'save',goal:'更新'});
  assert.throws(()=>checkRunStep(m,run,0),/工作流/);
  const other=runPlan(m,request(next));
  workflowAction(m,{...next,op:'remove'});
  workflowAction(m,{op:'save',repoId,name:flow.name,goal:flow.goal,steps:flow.steps});
  assert.throws(()=>checkRunStep(m,other,0),/工作流/);
});

test('原技能正文即使同名同内容，外部替换后也不能沿用旧执行记录',t=>{
  const {m,a,create}=setup(t);
  const run=create();
  const moved=path.join(m.home,'原正文.md');
  fs.renameSync(file(a),moved);
  fs.copyFileSync(moved,file(a));
  assert.throws(()=>checkRunStep(m,run,0),/变化/);
  checkRunStep(m,run,1);
  fs.unlinkSync(file(a));
  fs.symlinkSync(moved,file(a));
  assert.throws(()=>create(),/指向|链接|位置/);
});

test('同一只读入口的内容、目录或版本改变时暂停',t=>{
  const {m,flow}=setup(t);
  function publish(version){
    const dir=path.join(m.home,'.codex/plugins/cache/test/lookup',version,'skills/lookup');
    fs.mkdirSync(dir,{recursive:true});
    const entry=path.join(dir,'SKILL.md');
    fs.writeFileSync(entry,'---\nname: lookup\ndescription: 检索\n---\n原文');
    syncCatalog(m,repoId,{skills:[{scope:'user',enabled:true,name:'lookup',path:entry}]});
    return entry;
  }
  const first=publish('1');
  const plugin=workflowAction(m,{op:'save',repoId,name:'插件',goal:flow.goal,steps:[{skillId:m.state.catalog.items[0].id}]});
  const create=()=>runPlan(m,request(plugin));
  const run=create();
  assert.equal(run.steps[0].skillPath,first);
  fs.appendFileSync(first,'被改写');
  assert.throws(()=>checkRunStep(m,run,0));
  const second=publish('2');
  assert.throws(()=>checkRunStep(m,run,0));
  const next=create();
  assert.equal(next.steps[0].skillPath,second);
  const dir=path.dirname(second);
  fs.renameSync(dir,dir+'-old');
  fs.cpSync(dir+'-old',dir,{recursive:true,preserveTimestamps:true});
  assert.throws(()=>checkRunStep(m,next,0));
});

test('独立包只依赖包内子技能和附件，保留原技能移除前后的可用性',t=>{
  const {m,a,b}=setup(t);
  const sources=[a,b].map(s=>({...s,body:m.readSkill(s.id)}));
  const flow=savePackage(m,repoId,{mode:'deep',name:'独立包',goal:'研究',steps:sources.map(s=>({
    sourceIds:[s.id],title:s.name,purpose:'专题研究',condition:'',body:'仅包内正文，参考[清单](附件.md)。'
  }))},sources,{passed:true});
  const run=runPlan(m,request(flow));
  assert.equal(run.mode,'deep');
  assert.deepEqual(run.steps.map(s=>s.skillPath),['01','02'].map(n=>path.join(flow.path,'modules',n,'SKILL.md')));
  assert.doesNotMatch(JSON.stringify(run),/仅包内正文|原技能正文|原附件/);
  m.trashSkills([a.id,b.id]);
  m.reloadCommittedState();
  checkRunStep(m,run,1);
  assert.deepEqual(runPlan(m,request(flow)),run);
  const module=run.steps[1].skillPath,backup=path.join(m.home,'原子技能.md');
  fs.renameSync(module,backup);
  fs.copyFileSync(backup,module);
  assert.throws(()=>checkRunStep(m,run,1),/变化/);
  fs.renameSync(backup,module);
  checkRunStep(m,run,1);
  fs.writeFileSync(path.join(flow.path,'modules','02','附件.md'),'外部改写');
  assert.throws(()=>checkRunStep(m,run,1),/变化/);
  assert.throws(()=>runPlan(m,request(flow)),/变化/);
});

test('阶段手册只列本次有效的输入、当前技能与本次尝试的交付位置',t=>{
  const {a,b,create,m}=setup(t);
  const run=create({plans:[{},{parts:'核对第三页\n## 标题',format:'docx',required:['资料 1.pdf','含`引号.md'],deliverable:'列出分歧'}]});
  const root=path.join(m.root,'workflow-runs','本次执行');
  Object.assign(run,{id:'本次执行',title:'报告\n# 伪标题\u202e```',space:{path:root,taskPath:path.join(root,'任务说明.md')}});
  const files=(index,number)=>{
    const dir=path.join(root,String(index+1).padStart(2,'0'),String(number));
    const format=run.steps[index].format;
    return {path:dir,guidePath:path.join(dir,'阶段手册.md'),materialsDir:path.join(dir,'材料'),
      outputPath:path.join(dir,'成果.'+format),index,number,format};
  };
  const previous={index:0,label:'已检查',path:files(0,2).outputPath};
  const first=stageGuide(run,0,files(0,1),null);
  assert(first.includes(file(a))&&!first.includes(file(b)));
  assert.match(first,/必做/);
  assert.match(first,/用户确认.*下一阶段/);
  assert(!first.includes(previous.path));
  const current=files(1,3);
  const next=stageGuide(run,1,current,previous);
  for(const value of [file(b),run.space.taskPath,previous.path,current.outputPath,path.join(current.materialsDir,'资料 1.pdf'),
    '需要意见时','检查','核对第三页','整理意见','列出分歧','Word','用户','确认','暂停','跳过','不得覆盖'])
    assert(next.includes(value),value);
  for(const value of [file(a),files(0,1).outputPath,files(1,2).outputPath,'原技能正文','原附件','\n# 伪标题','\n## 标题','\u202e','```'])
    assert(!next.includes(value),value);
  const pathValues=[...next.matchAll(/\x60([^\x60]+)\x60/g)].map(match=>JSON.parse(match[1]));
  assert(pathValues.includes(path.join(current.materialsDir,'含`引号.md')));
  const skipped=stageGuide(run,1,current,null);
  assert(!skipped.includes(previous.path));
  assert.match(skipped,/没有已确认/);
});

test('复制指令先核对命令成功且只返回本阶段手册的路径',()=>{
  const guidePath='/测试 目录/含"引号\\和`字符/阶段手册.md';
  const command="node '/测试 目录/cli.mjs' verify 0123";
  const text=stagePrompt(guidePath,command);
  assert(text.includes('\n'+command+'\n'));
  assert(text.indexOf(command)<text.indexOf('阶段手册.md'));
  assert.match(text,/成功.*仅有一行.*完全一致/);
  assert.match(text,/失败.*暂停/);
  assert.equal(JSON.parse(text.match(/\x60(".*")\x60/)[1]),guidePath);
  assert.equal(text.match(/阶段手册\.md/g)?.length,1);
  assert.doesNotMatch(text,/SKILL\.md|任务说明\.md|成果\./);
  assert.throws(()=>stagePrompt('/目录/\n文件',command));
  assert.throws(()=>stagePrompt(guidePath,'node\n第二行'));
});
