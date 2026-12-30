import {randomUUID} from 'node:crypto';
import {structureTask,acceptStructureResult,structureKinds} from './structure-task.mjs';
import {applyStructure,restoreStructure,structureWarning} from './structure-storage.mjs';
import {reviewDigests,checkedDigest} from './review-digests.mjs';
import {taskIssue} from './task-eligibility.mjs';
import {readBody} from './skill-files.mjs';
import {reviewTask} from './agent-tasks.mjs';
import {bodyVersion} from './core.mjs';
import {normalizeFindings,buildCandidates,applyEdits,restoreEdits} from './review-edits.mjs';
import {startExperiment,pendingRuns,runPacket,recordRun,judgePacket,recordJudgment,
  evaluationProgress,evaluationDetail,currentModel,failedSuite,failCase,retryCases} from './review-eval.mjs';
import {validationCases,templateAction} from './review-templates.mjs';
import {beginCall,endCall,callReport} from './review-calls.mjs';
import {structureReferences} from './structure-references.mjs';

const automaticPhases=new Set(['review','run','judge']);
function enqueue(review,agentFor) {
  const agent=agentFor(review.repoId);
  review.agentId=agent.id;
  review.enrollment=agent.enrollment;
  review.automation={agentId:agent.id,name:agent.name,status:'queued'};
}

function required(value,label,max) {
  if (typeof value!=='string'||!value.trim()||value.length>max) throw Error(`${label}不能为空且最多 ${max} 个字符`);
  return value.trim();
}

// Store the exclusive end of each batch so restarts reuse the original partition.
function batchEnds(sizes){
  const ends=[];
  let start=0,bytes=0;
  for(const [i,size] of sizes.entries()){
    if(i>start&&(i-start===50||bytes+size>192*1024)){
      ends.push(i);
      start=i;
      bytes=0;
    }
    bytes+=size;
  }
  ends.push(sizes.length);
  return ends;
}

function activeTargets(review){
  if(!review.batchEnds)return review.targets;
  const index=review.progress.done;
  return review.targets.slice(review.batchEnds[index-1]??0,review.batchEnds[index]);
}

function scopeForRequest(manager,request) {
  const {skillIds,mode,structureIntent,wholeLibrary=false,repoId:expectedRepo,revisions}=request;
  const structure=mode==='structure';
  if(!['regular','deep','structure'].includes(mode)||typeof wholeLibrary!=='boolean'||!structure&&structureIntent!==undefined||mode==='deep'&&wholeLibrary)
    throw Error('请选择审查方式');
  if(!Array.isArray(skillIds)||!skillIds.length||new Set(skillIds).size!==skillIds.length)
    throw Error('请提供不重复的技能列表');
  if(!structure&&!wholeLibrary&&skillIds.length>50)throw Error('请一次选择 1 至 50 个不同的技能');
  const kinds=structure?structureKinds(structureIntent):[];
  if(structure&&!kinds.includes('split')&&skillIds.length<2)throw Error('整合至少需要选择两个技能。');
  const repoId=manager.skill(skillIds[0]).repoId;
  if(expectedRepo!==undefined&&repoId!==expectedRepo)throw Error('所属仓库已变化，请重新选择。');
  if(wholeLibrary){
    const ids=new Set(skillIds);
    const available=manager.state.skills.filter(s=>s.repoId===repoId&&!taskIssue(manager,s));
    if(ids.size!==available.length||available.some(s=>!ids.has(s.id)))throw Error('仓库技能清单已变化，请重新选择整库审查。');
  }
  const skills=skillIds.map(id=>{
    const skill=manager.skill(id);
    if (skill.repoId!==repoId) throw Error('请选择同一仓库的技能');
    const issue=taskIssue(manager,skill);
    if(issue)throw Error('只能审查已启用的受管技能。「'+skill.name+'」'+issue);
    if(revisions&&revisions[id]!==skill.revision)throw Error('「'+skill.name+'」已变化，请重新选择。');
    return skill;
  });
  return {skills,kinds,repoId};
}

function create(manager,request,preflight) {
  const {mode,structureIntent,wholeLibrary=false,expectedBatches}=request;
  const {skills,kinds,repoId}=scopeForRequest(manager,request);
  const structure=mode==='structure';
  let bytes=0;
  const targets=skills.map(skill=>{
    const {id}=skill;
    manager.validateRefs(id);
    const {body,version}=manager.readSkillDocument(id);
    if (bodyVersion(body)!==version) throw Error('技能正文须为有效的 UTF-8 文本');
    bytes+=Buffer.byteLength(body);
    if (!structure&&!wholeLibrary&&bytes>4*1024*1024) throw Error('所选技能正文合计超过 4 MB，请分批审查');
    const hash=checkedDigest(skill.path,preflight);
    if(hash!==skill.hash)throw Error('「'+skill.name+'」文件已变化，请先扫描。');
    const target={id,name:skill.displayName?.trim()||skill.name,path:skill.path,body,version,hash};
    if(structure)target.originalName=skill.name;
    if(kinds.includes('suite')&&skill.suite)target.inSuite=true;
    return target;
  });
  if(structureIntent==='suite'&&targets.filter(t=>!t.inSuite).length<2)
    throw Error('请至少选择两个尚未加入套件的技能。');
  const ends=mode==='regular'&&wholeLibrary?batchEnds(targets.map(t=>Buffer.byteLength(t.body))):null;
  if(expectedBatches!==undefined&&expectedBatches!==ends?.length)
    throw Error('整库优化批次已变化，请重新核对预计调用次数。');
  const cases=mode==='deep'?validationCases(request):undefined;
  return {id:randomUUID(),repoId,createdAt:Date.now(),mode,phase:'review',targets,...(structure?{wholeLibrary,structureIntent}:{}),
    ...(ends?{wholeLibrary,batchEnds:ends,progress:{done:0,total:ends.length}}:{}),
    cases,task:cases?.[0].task??'',rubric:cases?.[0].rubric??'',callRecords:[]};
}

class ScopeChanged extends Error {
  constructor(changes){
    super('审查范围已变化，请重新选择。\n'+changes.join('\n'));
  }
}

// An earlier group can affect a later comparison. Always check the complete
// requested set, including skills outside the group currently being drafted.
function verifyTargets(manager,review,{checkFiles=true,preflight}={}) {
  const changes=[];
  const agent=review.agentId||review.automation?.agentId;
  if(agent&&!manager.state.agents.some(a=>a.id===agent&&a.repoId===review.repoId&&a.enrollment===review.enrollment)){
    changes.push('原 Agent '+(agent==='codex'?'Codex':agent)+' 已不再关联此仓库。');
  }
  const skills=new Map(manager.state.skills.filter(s=>s.repoId===review.repoId).map(s=>[s.id,s]));
  for(const target of review.targets){
    const skill=skills.get(target.id);
    skills.delete(target.id);
    try {
      const issue=taskIssue(manager,skill);
      if(issue)throw Error(issue);
      if(target.hash!==skill.hash||review.mode==='structure'&&target.path!==skill.path)
        throw Error('位置、正文或附属文件已变化');
      if(checkFiles){
        manager.checkSkillDirectory(skill);
        manager.validateRefs(skill.id);
        const hash=checkedDigest(skill.path,preflight);
        manager.checkSkillDirectory(skill);
        if(hash!==target.hash||bodyVersion(readBody(skill.path))!==target.version)
          throw Error('正文或附属文件已变化');
        target.path=skill.path;
      }
    }catch(error){changes.push('「'+target.name+'」'+error.message)}
  }
  if(review.wholeLibrary){
    for(const skill of skills.values())if(!taskIssue(manager,skill))changes.push('新增可用技能「'+skill.name+'」');
  }
  if(changes.length)throw new ScopeChanged(changes);
}

function taskScope(review){
  return {id:review.id,repoId:review.repoId,mode:review.mode,enrollment:review.enrollment,wholeLibrary:review.wholeLibrary,agentId:review.agentId||review.automation?.agentId,
    targets:review.targets.map(({id,name,hash,path})=>({id,name,hash,path}))};
}

function progressOf(review){
  if(!review.experiment)return review.progress;
  return evaluationProgress(review);
}
function brief(review) {
  const {id,repoId,createdAt,mode,phase,targets,task,automation,wholeLibrary,structureIntent,targetCount}=review;
  return {id,repoId,createdAt,mode,phase,wholeLibrary,structureIntent,targets:targets.slice(0,2).map(({id,name})=>({id,name})),
    targetCount:targetCount??targets.length,task:task?.slice(0,120).toWellFormed(),
    callCount:review.callRecords?.length||review.callCount||undefined,
    automation:automation&&{status:automation.status},progress:progressOf(review)};
}
function statusKey(review) {
  return [review.phase,review.automation?.status,review.progress?.done,review.progress?.total].join('/')+(review.callCount?'/'+review.callCount:'');
}
function detail(review) {
  const {experiment,cases,targets,groups,rollback,plans,referenceTargets,callRecords,skipped,auditSession,batchEnds,...other}=review;
  const showPlans=plans&&['ready','applied','restored'].includes(review.phase);
  const sources=showPlans&&new Set(plans.flatMap(plan=>plan.sourceIds));
  const view={...other,calls:callReport(review),callCount:callRecords?.length,targets:targets.map(({id,name,path,body,version,originalName})=>
    ({id,name,path,version,originalName,...(sources&&sources.has(id)?{body}:{})}))};
  if(review.mode==='deep')Object.assign(view,evaluationDetail(review));
  if(showPlans)view.plans=plans;
  if(experiment)view.progress=progressOf(review);
  return view;
}

export function detachReviews(db,agentId){
  return db.prepare(`SELECT id, json_extract(summary,'$.mode') AS type,
    json_extract(summary,'$.automation.status') AS status FROM reviews
    WHERE json_extract(summary,'$.automation.status') IN ('queued','running')
    AND coalesce(json_extract(data,'$.agentId'),json_extract(data,'$.automation.agentId'))=?
    ORDER BY rowid`).all(agentId);
}

export function cancelReviews(db,tasks){
  const cancel=db.prepare(`UPDATE reviews SET
    summary=json_remove(json_set(summary,'$.phase','cancelled'),'$.automation'),
    data=json_remove(json_set(CASE WHEN json_extract(data,'$.callRecords[#-1].status')='running'
      THEN json_set(data,'$.callRecords[#-1].status','cancelled') ELSE data END,'$.phase','cancelled'),'$.automation')
    WHERE id=? AND json_extract(summary,'$.automation.status')=?`);
  for(const {id,status} of tasks)if(!cancel.run(id,status).changes)
    throw Error('审查任务已变化，请重新预览');
}

// Keep large skill snapshots, tasks and anonymous outputs out of the polling endpoint.
export function openReviews(manager,agentFor) {
  const {db}=manager;
  db.exec('CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, repo TEXT NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL)');
  const put=db.prepare('INSERT INTO reviews VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,data=excluded.data');
  // Retain only identifiers and versions needed to cancel queued work on a
  // scan. Large inputs and completed samples stay in SQLite until dispatch.
  const scopes=new Map();
  const launching=new WeakMap();
  const save=review=>{
    put.run(review.id,review.repoId,JSON.stringify(brief(review)),JSON.stringify(review));
    if(['queued','running'].includes(review.automation?.status))scopes.set(review.id,taskScope(review));
    else scopes.delete(review.id);
  };
  const get=db.prepare('SELECT data FROM reviews WHERE id=?');
  db.exec(`CREATE INDEX IF NOT EXISTS review_history ON reviews(repo);
    CREATE INDEX IF NOT EXISTS review_queue ON reviews(json_extract(summary,'$.automation.status'))`);
  const count=db.prepare('SELECT count(*) AS n FROM reviews WHERE repo=?');
  const preview=db.prepare('SELECT summary FROM reviews WHERE id=?');
  // Older summaries contain full tasks. Project their previews before the
  // SQLite boundary, preserving the full document for get and recovery.
  const list=db.prepare(`SELECT json_set(summary,'$.task',substr(json_extract(summary,'$.task'),1,120)) AS summary
    FROM reviews WHERE repo=? ORDER BY rowid DESC LIMIT ? OFFSET ?`);
  const queued=db.prepare("SELECT id FROM reviews WHERE json_extract(summary,'$.automation.status')='queued' ORDER BY rowid LIMIT 1");
  function history({repoId,page,known}){
    manager.repo(repoId);
    if(page!==undefined&&(!Number.isSafeInteger(page)||page<1))throw Error('页码无效');
    const size=30,total=count.get(repoId).n,pages=Math.max(1,Math.ceil(total/size));
    const number=Math.min(page??1,pages);
    const rows=list.all(repoId,size,(number-1)*size).map(row=>brief(JSON.parse(row.summary)));
    if(page===undefined)return rows;
    const items=rows.filter(row=>known?.[row.id]!==statusKey(row));
    return {page:number,pages,total,items,ids:rows.map(row=>row.id)};
  }
  const load=id=>{
    const row=typeof id==='string'&&get.get(id);
    return row?JSON.parse(row.data):null;
  };
  function scopeFor(id){
    if(!scopes.has(id))scopes.set(id,taskScope(load(id)));
    return scopes.get(id);
  }
  function handle(request,background=false,preflight,result) {
    if (!request||typeof request!=='object') throw Error('缺少审查操作');
    const {op,id,repoId,selected,data}=request;
    if(op==='list')return history(request);
    if(op==='estimate'){
      if(request.mode!=='regular'||request.wholeLibrary!==true)throw Error('只能估算整库优化的批次。');
      const {skills}=scopeForRequest(manager,request);
      return {batches:batchEnds(skills.map(skill=>readBody(skill.path).length)).length};
    }
    if(['templates','saveTemplate','deleteTemplate'].includes(op))return templateAction(manager,request);
    if(op==='get'&&typeof request.known==='string'&&typeof id==='string'){
      const row=preview.get(id);
      if(row&&request.known===statusKey(JSON.parse(row.summary)))return null;
    }
    if (op==='create') {
      const review=create(manager,request,preflight);
      if(agentFor) enqueue(review,agentFor);
      save(review);
      return detail(review);
    }
    const review=load(id);
    if (!review) throw Error('审查记录不存在或已删除');
    if(review.automation&&!background&&['inspect','report','runs','packet','submit','blind','grades'].includes(op)) {
      throw Error('这项任务由后台处理，不接收外部提交');
    }
    const expect=(...phases)=>{
      if(!phases.includes(review.phase)) throw Error('审查阶段已变化，请刷新后再操作');
    };
    if(['packet','submit','blind','grades'].includes(op))verifyTargets(manager,review,{preflight});
    switch(op) {
      case 'get': return detail(review);
      case 'references':
        expect('ready','applied','restored');
        if(review.mode!=='structure')throw Error('仅支持拆分或整合方案');
        return structureReferences(manager,review,selected);
      case 'delete':
        db.prepare('DELETE FROM reviews WHERE id=?').run(id);
        scopes.delete(id);
        return true;
      case 'retry':
        expect('review','run','judge');
        if(!agentFor)throw Error('后台执行未启用');
        if(['queued','running'].includes(review.automation?.status))throw Error('已安排后台处理');
        verifyTargets(manager,review,{preflight});
        if(review.experiment)retryCases(review);
        enqueue(review,agentFor);
        break;
      case 'cancel':
        expect('review','select','run','judge','ready');
        endCall(review,'cancelled');
        review.phase='cancelled';
        break;
      case 'inspect':
        expect('review');
        verifyTargets(manager,review,{preflight});
        return activeTargets(review).map(({id,name,path})=>({skillId:id,name,path,file:'SKILL.md'}));
      case 'report':{
        expect('review');
        verifyTargets(manager,review,{preflight});
        if(review.mode==='structure'){
          acceptStructureResult(review,data);
          if(review.phase==='ready'){
            for(const plan of review.plans){
              const warning=structureWarning(manager,plan);
              if(warning)plan.warning=warning;
            }
          }
          break;
        }
        if(review.mode==='deep'&&typeof result?.session==='string')review.auditSession=result.session;
        const summary=required(data?.summary,'审查结论',16000);
        const targets=activeTargets(review);
        const findings=normalizeFindings({targets},data.findings);
        if(review.batchEnds){
          const {done,total}=review.progress;
          review.summary=(done?review.summary+'\n\n':'')+`第 ${done+1} 批（${targets.length} 个技能）\n${summary}`;
          review.findings=(review.findings??[]).concat(findings);
          review.progress.done++;
          if(review.progress.done===total)review.phase='ready';
          break;
        }
        review.summary=summary;
        review.findings=findings;
        review.phase=review.mode==='deep'?'select':'ready';
        if (background && review.phase==='select' && !review.findings.some(f=>f.kind==='edit')) {
          review.selected=[];
          startExperiment(review,review.targets);
        }
        break;
      }
      case 'start': {
        expect('select');
        verifyTargets(manager,review,{preflight});
        if (!Array.isArray(selected)) throw Error('请选择要验证的修改');
        const candidates=selected.length?buildCandidates(review,selected):review.targets;
        review.selected=selected;
        startExperiment(review,candidates);
        if(agentFor) enqueue(review,agentFor);
        break;
      }
      case 'runs':
        expect('run');
        return {ids:pendingRuns(review),model:currentModel(review)??null};
      case 'packet': return runPacket(review,request.runId);
      case 'submit':
        recordRun(review,data,background);
        break;
      case 'blind': return judgePacket(review);
      case 'grades':
        recordJudgment(review,data);
        break;
      case 'apply':
      case 'restore':
        if(op==='apply') {
          expect('ready');
          // Prior versions removed automation metadata at completion.
          if(!review.agentId&&agentFor)agentFor(review.repoId);
          verifyTargets(manager,review);
        } else expect('applied');
        manager.tx(()=>{
          if(review.mode==='structure'){
            if(op==='apply'){
              const report=structureReferences(manager,review,selected);
              if(!request.referenceToken||request.referenceToken!==report.token)
                throw Error('引用或检查范围已变化，请重新预览所选方案并核对引用。');
              review.referenceTargets=report.targets;
              applyStructure(manager,review,selected);
            }else restoreStructure(manager,review);
          }else if(op==='apply') applyEdits(manager,review,selected);
          else restoreEdits(manager,review);
        },()=>save(review));
        return detail(review);
      default: throw Error('不支持的审查操作');
    }
    if(background)endCall(review,'done',result);
    if(!automaticPhases.has(review.phase))delete review.automation;
    else if(background&&review.experiment&&failedSuite(review)){
      review.automation.status='failed';
      review.automation.error='部分任务未完成，请查看逐项结果，重试只补做未完成的部分。';
    }else if(background)enqueue(review,agentFor);
    save(review);
    if(['report','submit','grades'].includes(op)) return {id,phase:review.phase};
    return detail(review);
  }
  function recover() {
    const rows=db.prepare("SELECT data FROM reviews WHERE json_extract(summary,'$.automation.status')='running'").all();
    for(const row of rows){
      const review=JSON.parse(row.data);
      endCall(review,'interrupted');
      review.automation.status='queued';
      save(review);
    }
  }
  function fail(review,error,result,task) {
    endCall(review,error instanceof ScopeChanged?'paused':'failed',result,error);
    if(task&&['run','judge'].includes(task.type)&&!(error instanceof ScopeChanged)&&failCase(review,error)){
      review.automation.status='queued';
      save(review);
      return;
    }
    review.automation.status=error instanceof ScopeChanged?'paused':'failed';
    review.automation.error=error instanceof ScopeChanged?error.message:String(error.message||error).slice(0,500);
    save(review);
  }
  const pending=db.prepare("SELECT id FROM reviews WHERE json_extract(summary,'$.automation.status')='queued'");
  function reconcile(preparing){
    let stillQueued=false;
    for(const {id} of pending.all()){
      try{
        const scope=scopeFor(id);
        verifyTargets(manager,scope,{checkFiles:false});
        if(scope===preparing)stillQueued=true;
      }
      catch(error){fail(load(id),error)}
    }
    return stillQueued;
  }
  function next(){
    const row=queued.get();
    if(row)return scopeFor(row.id);
  }
  async function precheck(id=queued.get()?.id,signal){
    if(!id)return;
    const scope=scopeFor(id);
    try {
      verifyTargets(manager,scope,{checkFiles:false});
      const files=await reviewDigests(manager,scope.targets.map(t=>t.id),signal);
      return {scope,files};
    }catch(error){return {scope,error}}
  }
  function take(check,deferCall=false) {
    for(let row; (row=queued.get());) {
      if(check&&check.scope!==scopeFor(row.id))return null;
      const review=load(row.id);
      try {
        if(check?.error)throw check.error;
        verifyTargets(manager,review,{preflight:check?.files});
        agentFor(review.repoId);
        const task=review.mode==='structure'?
          {type:'review',id:review.id,repoId:review.repoId,...structureTask(review)}:
          reviewTask({...review,targets:activeTargets(review)});
        review.automation.status='running';
        if(!deferCall)beginCall(review,task,task.model);
        save(review);
        if(deferCall)launching.set(task,review);
        return task;
      }catch(error){fail(review,error)}
    }
    return null;
  }
  function submitted(task,model){
    const review=launching.get(task);
    if(!review||!current(task))throw Error('任务已停止');
    launching.delete(task);
    beginCall(review,task,model);
    save(review);
  }
  function current(task) {
    const row=preview.get(task.id);
    if(!row)return false;
    const review=JSON.parse(row.summary);
    return review.phase===task.type&&review.automation?.status==='running';
  }
  function checkActive(task){
    if(!current(task))throw Error('任务已停止');
    try{verifyTargets(manager,scopeFor(task.id),{checkFiles:false})}
    catch(error){
      fail(load(task.id),error);
      throw error;
    }
  }
  function finish(task,result,error,check) {
    if(!current(task)||check&&check.scope!==scopeFor(task.id))return;
    if(check?.error)return fail(load(task.id),check.error);
    const preflight=check?.files;
    try {
      if(error)throw error;
      verifyTargets(manager,scopeFor(task.id),{checkFiles:false});
      agentFor(task.repoId);
      const {data,session,model,evidence,leak}=result;
      if(task.type==='review')handle({op:'report',id:task.id,data},true,preflight,result);
      else if(task.type==='run'){
        handle({op:'submit',id:task.id,data:{id:task.runId,output:data.output,session,model,evidence,leak}},true,preflight,result);
      }else{
        if(leak)throw Error('未能核实盲评会话的独立性，请重试本次盲评。');
        handle({op:'grades',id:task.id,data:{session,model,scores:data.scores}},true,preflight,result);
      }
    }catch(problem){fail(load(task.id),problem,result,task)}
  }
  return {handle,recover,take,submitted,finish,current,checkActive,precheck,reconcile,next,hasQueued:()=>!!queued.get()};
}
