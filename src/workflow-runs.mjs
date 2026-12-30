import {randomUUID,hash} from 'node:crypto';
import {commitRun,currentStep,listRuns,loadRun,summary} from './run-records.mjs';
import {checkRunStep,runPlan,stageGuide,stagePrompt} from './run-guide.mjs';
import {copyMaterials,createAttempt,createRunSpace,readGuide,readInputs,readOutput,readTask,writeOutput} from './run-files.mjs';
import {localCommand} from './local-command.mjs';
import {syncCatalog} from './skill-catalog.mjs';

const stageKeys=['id','revision','index'];
const ops={
  list:[],read:['id'],create:['workflowId','workflowRevision','title','task','plans'],
  begin:stageKeys,skip:stageKeys,rerun:stageKeys,copy:stageKeys,guide:stageKeys,review:stageKeys,
  write:[...stageKeys,'stamp','text'],confirm:[...stageKeys,'stamp'],resolve:['id','index','token']
};
const digest=(...fields)=>hash('sha256',JSON.stringify(fields));
const isText=step=>['md','txt','csv','json'].includes(step.format);
const inactive=()=>Error('当前工作流已移除或更新。可查看原成果，如需继续请从当前工作流新建执行。');
const confirmAgain=()=>Error('成果或输入已变化，请重新核对本阶段的文件。');

function validate(request){
  const {op,id,repoId}=request;
  if(!Object.hasOwn(ops,op)||typeof op!=='string')throw Error('无法识别的阶段操作。');
  const allowed=ops[op];
  if(Object.keys(request).some(k=>k!=='op'&&k!=='repoId'&&!allowed.includes(k)))throw Error('阶段操作参数无效。');
  if(op!=='resolve'&&(typeof repoId!=='string'||!repoId))throw Error('请先选择具体仓库。');
  if(allowed.includes('id')&&(typeof id!=='string'||!id))throw Error('请选择执行记录。');
  if(allowed.includes('index')&&(!Number.isSafeInteger(request.index)||request.index<0))throw Error('请选择有效的阶段。');
}

function createRun(manager,source,request){
  const {title='',task}=request;
  if(typeof title!=='string'||!title.isWellFormed()||title.length>80||/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title))
    throw Error('任务名称应为不超过 80 字的单行文本。');
  if(typeof task!=='string'||!task.isWellFormed()||!task.trim()||task.length>32000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(task))
    throw Error('请填写本次任务说明，最多 32000 字。');
  const plan=runPlan(source(),request);
  const run={...plan,id:randomUUID(),title:title.trim()||plan.workflowName,revision:0,createdAt:Date.now(),
    steps:plan.steps.map(step=>({...step,status:'pending',history:[]}))};
  commitRun(manager,run,()=>{
    run.space=createRunSpace(manager,run.id,task);
    run.taskStamp=readTask(manager,run.space).stamp;
  });
  return run;
}

function checkFlow(manager,run){
  const current=manager.state.workflows?.find(w=>w.repoId===run.repoId&&w.id===run.workflowId);
  if(!current||current.revision!==run.workflowRevision)throw inactive();
}

function inputVersion(manager,run,step){
  const {stamp}=readInputs(manager,run.space,step.files,step.required);
  if(step.inputs&&stamp!==step.inputs)throw Error('本阶段材料已变化，原成果与输入不再对应。请恢复原材料或重跑。');
  return stamp;
}

function checkTask(manager,run){
  const input=readTask(manager,run.space);
  if(input.stamp!==run.taskStamp)
    throw Error('任务说明已变化，不能沿用本次确认。请恢复原文件，或按修改后的任务新建一次执行。');
  return input.text;
}

function checkPrior(manager,run,limit){
  let previous=null;
  for(let i=0;i<limit;i++){
    const step=run.steps[i];
    if(step.status==='skipped')continue;
    if(step.status!=='confirmed')throw Error('请先确认前面阶段的成果。');
    let inputsReady=false;
    try{
      inputVersion(manager,run,step);
      inputsReady=true;
      const output=readOutput(manager,run.space,step.files);
      if(!output||output.stamp!==step.approved)
        throw Error('已确认的成果发生变化或缺失。请核对当前文件并重新确认，或重跑本阶段。');
      previous={index:i,label:step.label,path:output.path};
    }catch(error){
      const issue=Error('第 '+(i+1)+' 阶段「'+step.label+'」'+error.message);
      issue.changedIndex=i;
      issue.inputsReady=inputsReady;
      throw issue;
    }
  }
  return previous;
}

const stored=files=>({number:files.number,path:files.path,outputPath:files.outputPath});
function resetFrom(run,index){
  for(const step of run.steps.slice(index)){
    if(step.files)step.history.push(stored(step.files));
    step.status='pending';
    delete step.files;
    delete step.inputs;
    delete step.approved;
  }
}

function start(manager,run,index,previous){
  resetFrom(run,index);
  const step=run.steps[index];
  const files=createAttempt(manager,run.space,{index,number:step.history.length+1,format:step.format},
    files=>stageGuide(run,index,files,previous));
  step.status='active';
  step.files=files;
}

function view(manager,run,source){
  const data=summary(run);
  const removed=!manager.state.workflows?.some(w=>w.id===run.workflowId&&w.repoId===run.repoId);
  let task='',issue='',blocked='',changedIndex=null,previousInputsReady=false;
  try{
    task=checkTask(manager,run);
    checkPrior(manager,run,data.current);
  }catch(error){
    issue=error.message;
    changedIndex=error.changedIndex??null;
    previousInputsReady=!!error.inputsReady;
    data.completed=false;
    if(changedIndex===null)blocked=issue;
  }
  try{checkFlow(manager,run)}catch(error){blocked=error.message;issue||=blocked}
  const steps=run.steps.map((s,index)=>{
    const {label,purpose,usesDescription,condition,parts,deliverable,format,required,status,history,files}=s;
    const step={label,purpose,usesDescription,condition,parts,deliverable,format,required,status,history,
      number:files?.number??0,path:files?.path??'',materialsDir:files?.materialsDir??'',
      outputPath:files?.outputPath??'',guidePath:files?.guidePath??'',issue:'',hasOutput:false,inputsReady:false};
    const now=index===data.current;
    const reached=index<=data.current&&(changedIndex===null||index<=changedIndex);
    const available=reached&&!blocked;
    step.canSkip=!!condition&&now&&available;
    step.canBegin=available&&now&&status==='pending';
    step.canRerun=available&&status!=='pending';
    if(index===changedIndex){
      step.issue=issue;
      step.inputsReady=previousInputsReady;
    }
    if(status==='confirmed'&&changedIndex!==index){
      step.hasOutput=true;
      step.inputsReady=changedIndex===null||index<changedIndex;
    }
    if(status==='active'||changedIndex===index){
      try{step.hasOutput=!!readOutput(manager,run.space,files)}
      catch(error){step.issue||=error.message}
    }
    if(now&&available){
      try{checkRunStep(source(),run,index)}
      catch(error){
        step.issue=error.message;
        step.canBegin=step.canRerun=false;
        issue||=step.issue;
      }
      if(status==='active'){
        try{inputVersion(manager,run,s);step.inputsReady=true}catch(error){step.issue||=error.message}
      }
    }
    return step;
  });
  return {...data,removed,taskPath:run.space.taskPath,task,goal:run.goal,issue,changedIndex,steps};
}

function review(manager,run,index,source){
  const step=run.steps[index];
  if(!step.files)throw Error('此阶段还没有可核对的成果。');
  const output=readOutput(manager,run.space,step.files,{preview:true});
  if(!output)throw Error('还没有成果，请检查 '+step.files.outputPath);
  let stamp='',issue='';
  try{
    checkFlow(manager,run);
    checkTask(manager,run);
    checkPrior(manager,run,index);
    checkRunStep(source(),run,index);
    const inputs=inputVersion(manager,run,step);
    stamp=digest(run.id,run.revision,index,step.files.path,inputs,output.stamp);
  }catch(error){issue=error.message}
  return {...output,stamp,issue,canConfirm:!issue&&(step.status==='active'||step.approved!==output.stamp),
    editable:!issue&&isText(step)&&!output.truncated&&typeof output.text==='string'};
}

function dispatch(manager,run,index,request){
  const step=run.steps[index];
  if(step.status!=='active')throw Error('请先开始本阶段，或重新核对执行记录。');
  const inputs=inputVersion(manager,run,step);
  if(readOutput(manager,run.space,step.files))
    throw Error('本次尝试已有成果。请核对成果，或重跑以保留原件。');
  const token=digest(run.id,index,step.files.path,inputs,run.taskStamp);
  if(request.op==='resolve'){
    if(!step.inputs||token!==request.token)throw Error('本次阶段指令已失效，请重新复制。');
    return step.files.guidePath;
  }
  const command=localCommand(manager.root,'stage')+' '+run.id+' '+index+' '+token;
  const text=stagePrompt(step.files.guidePath,command);
  if(!step.inputs)commitRun(manager,run,()=>{step.inputs=inputs});
  return {text,revision:run.revision};
}

function accept(manager,run,index,request,previous){
  const step=run.steps[index];
  if(!['confirmed','active'].includes(step.status))throw Error('当前阶段没有可核对的成果。');
  const inputs=inputVersion(manager,run,step);
  const files=step.files,output=readOutput(manager,run.space,files);
  const stamp=output?digest(run.id,run.revision,index,files.path,inputs,output.stamp):'';
  if(stamp!==request.stamp)throw confirmAgain();
  if(request.op==='confirm'){
    if(!output)throw Error('尚未提供本阶段成果。');
    if(step.approved===output.stamp)throw Error('本阶段此前已经确认，未发生变化。');
    resetFrom(run,index+1);
    step.status='confirmed';
    step.inputs=inputs;
    step.approved=output.stamp;
    return;
  }
  if(!isText(step))throw Error('请将指定格式的成果放入本阶段目录。');
  if(!output&&step.status!=='active')throw Error('原成果已移走，请恢复文件或重跑。');
  if(output){
    start(manager,run,index,previous);
    if(step.required.length)copyMaterials(manager,run.space,files,step.files,step.required);
    if(readOutput(manager,run.space,files)?.stamp!==output.stamp)throw confirmAgain();
  }
  step.inputs=inputVersion(manager,run,step);
  writeOutput(manager,run.space,step.files,request.text);
}

function sourceReader(manager,repoId,mode,inventory){
  let inspected;
  return ()=>{
    if(inspected)return inspected;
    if(mode==='deep')return manager;
    const codex=manager.state.agents.find(a=>a.id==='codex'&&manager.sharedRepoIds(a.repoId).includes(repoId));
    if(!codex||(!inventory&&!manager.inventoryScan))return manager;
    if(!Array.isArray(inventory?.skills))throw Error('无法核对 Codex 启用状态，请重新扫描。'+(inventory?.issue||''));
    const snapshot=Object.create(manager);
    snapshot.state={...manager.state,skills:manager.state.skills.map(s=>({...s})),
      catalog:structuredClone(manager.state.catalog)};
    syncCatalog(snapshot,codex.repoId,inventory,{inspectOnly:true});
    inspected=snapshot;
    return inspected;
  };
}

export function workflowRun(manager,request,inventory){
  validate(request);
  const {op,repoId,id,index}=request;
  if(op!=='resolve')manager.repo(repoId);
  if(op==='list')return {runs:listRuns(manager,repoId)};
  if(op==='create'){
    const mode=manager.state.workflows?.find(w=>w.id===request.workflowId&&w.repoId===repoId)?.mode;
    const source=sourceReader(manager,repoId,mode,inventory);
    return view(manager,createRun(manager,source,request),source);
  }
  const run=loadRun(manager,id,repoId);
  const source=sourceReader(manager,run.repoId,run.mode,inventory);
  if(op==='read')return view(manager,run,source);
  if(op!=='resolve'&&run.revision!==request.revision)throw Error('执行记录已更新，请重新读取后再操作。');
  const step=run.steps[index];
  if(!step)throw Error('未找到该阶段，请重新读取。');
  if(op==='guide'){
    if(!step.files)throw Error('请先开始该阶段。');
    return {text:readGuide(manager,run.space,step.files)};
  }
  if(op==='review')return review(manager,run,index,source);
  checkFlow(manager,run);
  checkTask(manager,run);
  const current=currentStep(run);
  if(index>current||(['begin','skip','copy','resolve'].includes(op)&&index!==current))
    throw Error('请按顺序操作当前阶段并确认成果。');
  const previous=checkPrior(manager,run,index);
  if(op!=='skip')checkRunStep(source(),run,index);
  if(op==='copy'||op==='resolve')return dispatch(manager,run,index,request);
  commitRun(manager,run,()=>{
    if(op==='skip'){
      if(!step.condition)throw Error('必做阶段不能跳过。');
      resetFrom(run,index);
      step.status='skipped';
    }else if(op==='begin'||op==='rerun'){
      if((op==='begin')!==(step.status==='pending'))throw Error('本阶段记录已变化，请重新核对后选择开始或重跑。');
      start(manager,run,index,previous);
    }else accept(manager,run,index,request,previous);
  });
  return view(manager,run,source);
}
