import {randomUUID} from 'node:crypto';
import {codexAvailable, runCodex} from './codex-runner.mjs';
import {classificationTask,assignmentsFor} from './agent-tasks.mjs';
import {reviewDigests} from './review-digests.mjs';
import {taskIssue} from './task-eligibility.mjs';
import {openReviews} from './review.mjs';

export function requireAgent(agents,repoId){
  const agent=agents.find(a=>a.repoId===repoId);
  if(!agent)throw Error('请先在“Agent 与仓库”中将 Codex 接入当前仓库。');
  if(!agent.available)throw Error(agent.reason);
  return agent;
}

// Each model call owns a new session. Only claiming and committing a result need the service's write queue.
export function createBackground({manager,write,dispatch,runner=runCodex,refreshCatalog}) {
  let active=null,preparing,loop,stopping=false,wanted=false,error='';
  const agents=()=>manager.state.agents.filter(a=>a.id==='codex').map(({id,repoId,enrollment})=>{
    const available=dispatch&&(runner!==runCodex||codexAvailable());
    return {id,repoId,enrollment,name:'Codex',available,reason:available?'':'无法使用 Codex 后台命令，请检查本机安装和登录状态。'};
  });
  const agentFor=repoId=>requireAgent(agents(),repoId);
  const reviews=openReviews(manager,dispatch?agentFor:null);

  const hasJobs=agent=>agent&&manager.state.preferences.autoClassify&&
    manager.state.jobs.some(j=>j.repoId===agent.repoId&&j.status==='pending');

  function checkActive({task}){
    if(task.type!=='classify')return reviews.checkActive(task);
    const {batch}=task;
    const live=manager.activeBatch(batch.id,batch.lease);
    if(!live||!manager.state.preferences.autoClassify||manager.repo(batch.repoId).treeVersion!==batch.treeVersion)
      throw Error('分类任务已失效');
    for(const item of batch.skills){
      const skill=manager.skill(item.id);
      if(skill.manual||skill.revision!==item.revision||skill.repoId!==batch.repoId||taskIssue(manager,skill))
        throw Error('技能状态已变化');
    }
  }

  async function take(check) {
    if(stopping)return;
    const agent=agents().find(a=>a.available);
    const scope=reviews.next();
    if(!scope&&!hasJobs(agent))return;
    if(scope&&scope!==check?.scope){
      preparing={scope,controller:new AbortController()};
      return {pending:reviews.precheck(scope.id,preparing.controller.signal)};
    }
    if(refreshCatalog&&agent&&!stopping)await refreshCatalog(agent.repoId);
    if(stopping)return;
    let task=reviews.take(check,runner===runCodex);
    if(!task&&reviews.hasQueued())return {again:true};
    if(!task&&hasJobs(agent)){
      const batch=manager.claim(agent.id,'background:'+randomUUID());
      if(batch)task={type:'classify',id:batch.id,repoId:agent.repoId,batch,...classificationTask(batch)};
    }
    if(!task)return;
    // Start the request before releasing the write queue. Do not hold it
    // while waiting for a response, so cancellation and scans can proceed.
    const controller=new AbortController();
    active={task,controller};
    const {prompt,schema,model}=task,signal=controller.signal;
    try {
      const onSubmit=runner===runCodex&&task.type!=='classify'?model=>reviews.submitted(task,model):undefined;
      const result=runner({prompt,schema,model,signal,onSubmit});
      return {task,outcome:Promise.resolve(result).then(result=>({result}),failure=>({failure}))};
    }catch(failure){return {task,outcome:{failure}}}
  }
  async function complete(task,{result,failure},check) {
    if(stopping)return;
    const {signal}=active.controller;
    if(!signal.aborted&&task.type!=='classify'&&!failure&&!check&&reviews.current(task))
      return {pending:reviews.precheck(task.id,signal)};
    if(!stopping&&!signal.aborted&&refreshCatalog&&manager.state.agents.some(a=>a.id==='codex'&&a.repoId===task.repoId))
      await refreshCatalog(task.repoId);
    if(stopping)return;
    try{checkActive(active)}catch(reason){active.controller.abort(reason)}
    if(task.type!=='classify')return reviews.finish(task,result,signal.aborted?signal.reason:failure,check);
    const {batch}=task;
    const live=manager.activeBatch(batch.id,batch.lease);
    if(!live)return;
    if(signal.aborted)return manager.tx(()=>manager.releaseBatch(live,'cancelled'));
    try {
      if(failure)throw failure;
      const assignments=assignmentsFor(batch,result.data);
      manager.applyClassification({batchId:batch.id,lease:batch.lease,assignments});
    } catch(problem){
      manager.failBatch(batch.id,batch.lease,String(problem.message||problem).slice(0,500));
    }
  }
  async function checkedWrite(operation){
    let step=await write(()=>operation());
    while(step?.pending){
      const check=await step.pending;
      preparing=null;
      if(stopping)return;
      step=await write(()=>operation(check));
    }
    return step;
  }
  async function drain() {
    while(!stopping) {
      wanted=false;
      const request=await checkedWrite(take);
      if(!request||stopping)return;
      if(request.again)continue;
      const outcome=await request.outcome;
      if(!stopping)await checkedWrite(check=>complete(request.task,outcome,check));
      active=null;
    }
  }
  function reconcile(){
    if(!dispatch||stopping)return;
    if(active&&!active.controller.signal.aborted){
      try{checkActive(active)}catch(reason){active.controller.abort(reason)}
    }
    const stillQueued=reviews.reconcile(preparing?.scope);
    if(preparing&&!stillQueued)preparing.controller.abort();
  }
  function wake() {
    if(!dispatch||stopping)return;
    reconcile();
    if(loop){wanted=true;return}
    error='';
    loop=drain().catch(e=>{
      if(!stopping)error=String(e.message||e).slice(0,500);
    }).finally(()=>{
      preparing=null;
      active=null;
      loop=null;
      if(wanted&&!error)wake();
    });
  }
  function start() {
    if(!dispatch)return;
    reviews.recover();
    const orphaned=manager.state.batches.filter(b=>b.status==='running'&&b.sessionId?.startsWith('background:'));
    if(orphaned.length)manager.tx(()=>{for(const b of orphaned)manager.releaseBatch(b,'cancelled')});
    wake();
  }
  function state() {
    return {agents:agents(),active:active&&{id:active.task.id,type:active.task.type,repoId:active.task.repoId},error};
  }
  async function stop() {
    stopping=true;
    preparing?.controller.abort();
    active?.controller.abort();
    await loop;
  }
  async function review(request){
    const preflight=request?.op==='create'&&Array.isArray(request.skillIds)
      ?await reviewDigests(manager,request.skillIds):undefined;
    return reviews.handle(request,false,preflight);
  }
  return {start,stop,wake,state,review,reconcile};
}
