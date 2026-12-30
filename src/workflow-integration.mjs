import {isDeepStrictEqual} from 'node:util';
import {runCodex} from './codex-runner.mjs';
import {requireAgent} from './background.mjs';
import {workflowInputs} from './workflows.mjs';
import {resolveCopy} from './selection.mjs';
import {digest,readBody} from './skill-files.mjs';
import {validName} from './organization.mjs';
import {generateTask,auditTask,parsePlan,parseAudit} from './workflow-model.mjs';
import {previewPackage,savePackage} from './workflow-package.mjs';

function sourcesFor(manager,draft,mode){
  const {state}=manager,{repoId,id,revision,steps}=draft;
  if(id!=null||revision!=null){
    const prior=state.workflows?.find(w=>w.id===id&&w.repoId===repoId);
    if(!prior||prior.revision!==revision||prior.mode==='deep')throw Error('原工作流已变化，请重新打开');
  }
  const items=steps.map(step=>({id:step.skillId,repoId}));
  const locations=resolveCopy(manager,{repoId,items,agents:state.agents,unifiedRepoIds:state.unifiedRepoIds},'workflow');
  const all=new Map([...state.skills,...(state.catalog?.items||[])].map(s=>[s.id,s]));
  return locations.map(({id,name,path,displayName},i)=>{
    const skill=all.get(id),{purpose,condition}=steps[i];
    if(skill.readOnly&&mode==='deep')throw Error('「'+name+'」为只读技能，请改用浅度整合或移除该步骤');
    if(!skill.readOnly){
      manager.checkStoredSkill(skill);
      manager.validateRefs(id);
      if(digest(path)!==skill.hash)throw Error('「'+name+'」文件已变化，请重新扫描');
    }
    const body=skill.readOnly?readBody(path).toString('utf8'):manager.readSkill(id);
    if(!body.trim()||body.includes('\0'))throw Error('「'+name+'」正文不可用');
    return {id,name:displayName?.trim()||name,path,hash:skill.hash,body,description:skill.description,purpose,condition};
  });
}

// Keep proposals local to the service. Only the server-held, audited draft can become a package.
export function createWorkflowIntegration({manager,background,write,runner=runCodex,refreshCatalog}){
  const requests=new Map();
  function cancel(id){
    const job=requests.get(id);
    if(!job)return;
    requests.delete(id);
    clearTimeout(job.timer);
    job.controller.abort();
  }
  function current(job){
    if(job.controller.signal.aborted)throw Error('已取消整合');
  }
  async function check(job,refresh=false){
    current(job);
    const {draft,mode}=job;
    const agent=requireAgent(background.state().agents,draft.repoId);
    if(refresh)await refreshCatalog?.(draft.repoId);
    current(job);
    const sources=sourcesFor(manager,draft,mode);
    if(job.sources&&(!isDeepStrictEqual(job.sources,sources)||job.enrollment!==agent.enrollment))
      throw Error('来源或 Codex 关联已变化，请重新整合');
    job.enrollment=agent.enrollment;
    job.sources=sources;
  }
  async function run(job,task){
    current(job);
    const result=await runner({...task,signal:job.controller.signal});
    current(job);
    if(result?.leak||!result?.data)throw Error('未获得有效的整合方案');
    return result.data;
  }
  async function generate(job){
    const {draft,mode}=job;
    const task=await write(async()=>{
      await check(job,true);
      return generateTask(mode,draft,job.sources);
    });
    const data=await run(job,task);
    const plan=parsePlan(mode,draft,job.sources,data);
    let review,preview;
    if(mode==='deep'){
      const audit=await write(async()=>{
        await check(job);
        preview=previewPackage(manager,draft.repoId,plan,job.sources);
        return auditTask(draft,job.sources,plan);
      });
      review=parseAudit(await run(job,audit));
    }
    await write(()=>check(job,true));
    current(job);
    job.plan=plan;
    job.review=review;
    return {plan,review,preview};
  }
  async function handle(request){
    const {op,requestId,mode,draft}=request??{};
    if(typeof requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(requestId))throw Error('整合标识无效');
    if(op==='cancel'){cancel(requestId);return true}
    if(op==='start'){
      if(request.confirmed!==true||!['shallow','deep'].includes(mode)||!draft)
        throw Error('请先确认整合模式和提交范围');
      if(requests.has(requestId)||[...requests.values()].some(job=>!job.plan))
        throw Error('已有整合任务正在处理，请稍后重试');
      const {repoId,id,revision}=draft;
      manager.repo(repoId);
      const name=draft.name?.trim()||'';
      if(name.length>60)throw Error('工作流名称最长 60 个字符');
      if(name)validName(name);
      const job={mode,draft:{repoId,id,revision,name,...workflowInputs(draft)},controller:new AbortController()};
      requests.set(requestId,job);
      try{
        const result=await generate(job);
        job.timer=setTimeout(()=>cancel(requestId),30*60_000);
        job.timer.unref();
        return result;
      }catch(error){
        const stopped=job.controller.signal.aborted;
        cancel(requestId);
        if(stopped)throw Error('已取消整合');
        throw error;
      }
    }
    if(op!=='accept')throw Error('整合操作无效');
    return write(async()=>{
      const job=requests.get(requestId);
      if(!job?.plan)throw Error('整合方案已过期或尚未生成，请重新整合');
      const {plan,review,draft,sources}=job;
      if(job.mode==='deep'&&!review?.passed)throw Error('完整性复核未通过，无法保存独立包');
      await check(job,true);
      current(job);
      let result;
      if(job.mode==='deep'){
        const name=typeof request.name==='string'?request.name.trim():plan.name;
        if(!name||name.length>60)throw Error('请填写 1 至 60 个字符的包名');
        result=savePackage(manager,draft.repoId,{...plan,name:validName(name)},sources,review);
      }else{
        result={...draft,name:plan.name,goal:plan.goal,steps:plan.steps.map(({sourceIds,purpose,condition})=>({skillId:sourceIds[0],purpose,condition}))};
      }
      cancel(requestId);
      return result;
    });
  }
  return {handle,cancel,stop(){for(const id of requests.keys())cancel(id)}};
}
