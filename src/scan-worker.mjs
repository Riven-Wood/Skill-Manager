import {previewDetach,detachAgent} from './detach.mjs';
import {skillHistory} from './history.mjs';
import {checkSkills} from './health-check.mjs';
import {skillIndex} from './skill-index.mjs';
import {domainEntry} from './domain-service.mjs';
import {workflowRun} from './workflow-runs.mjs';
import {healthRepair,recentRepair} from './health-repair.mjs';
import {syncCatalog} from './skill-catalog.mjs';
import {requireAgent} from './background.mjs';
import {detachReviews,cancelReviews,openReviews} from './review.mjs';
import {discardDraft} from './drafts.mjs';
import {parentPort, workerData} from 'node:worker_threads';
import {Manager,EditConflict} from './core.mjs';

export function registerSession(manager, agentId, sessionId, claim = false) {
  return manager.tx(() => {
    if (!manager.state.agents.some(agent => agent.id === agentId)) throw Error('Agent 未接入');
    manager.state.sessions = manager.state.sessions.filter(session => session.agentId !== agentId);
    manager.state.sessions.push({agentId, sessionId, updatedAt:Date.now()});
    return claim ? manager.claim(agentId,sessionId) : true;
  });
}

function execute(manager, task) {
  manager.inventoryScan=task.inventoryScan;
  if(task.method==='skillIndex')return skillIndex(manager,task.args[0],task.inventory);
  if(task.method==='domainEntry')return domainEntry(manager,task.args[0],task.inventory);
  if(task.method==='workflowRun')return workflowRun(manager,task.args[0],task.inventory);
  if(task.method==='reviewWrite'){
    const agentFor=task.agents?repoId=>requireAgent(task.agents,repoId):null;
    return openReviews(manager,agentFor).handle(task.args[0]);
  }
  if(task.method==='previewReferenceRepair'||task.method==='repairReferences'){
    manager.repairPreviews=task.repairPreviews;
    return manager[task.method](task.args[0]);
  }
  if(task.method==='checkSkills'){
    const report=checkSkills(manager,task.args[0]);
    if(!task.args[0].compareWith)report.lastBatch=recentRepair(manager.db,report.items);
    return report;
  }
  if(task.method==='healthRepair')return healthRepair(manager,task.args[0]);
  if(task.method==='skillHistory')return skillHistory(manager,task.args[0]);
  if(task.method==='editSkill'){
    const [id,body,version,ref]=task.args;
    return manager.editSkill(id,body,version,ref?()=>discardDraft(manager,id,ref):undefined);
  }
  if(task.method==='previewDetach'||task.method==='detachAgent'){
    const request=task.args[0];
    const agent=manager.state.agents.find(a=>a.id===request.agentId);
    if(!agent)throw Error('Agent 未接入');
    if(task.inventory)syncCatalog(manager,agent.repoId,task.inventory,{inspectOnly:true});
    const reviews=detachReviews(manager.db,agent.id);
    manager.detachReviews=()=>reviews;
    if(task.method==='previewDetach')return previewDetach(manager,request);
    return manager.tx(()=>detachAgent(manager,request),()=>cancelReviews(manager.db,reviews));
  }
  if (task.method === 'scan') return {skills:manager.scan({inventoryScan:task.inventoryScan,reportFailures:true}).skills};
  if (task.method === 'setUnifiedRepos') return manager.setUnifiedRepos(...task.args);
  if (task.method === 'connectAgent') return manager.connectAgent(...task.args);
  if (task.method === 'hook') {
    const {agentId, sessionId, profile} = task;
    if(manager.state.detachedAgents?.includes(agentId))return null;
    return manager.tx(() => {
      if (profile) manager.connectAgent(agentId, {...profile, kind:agentId});
      else manager.scan({inventoryScan:task.inventoryScan});
      return registerSession(manager, agentId, sessionId, !task.inventoryScan);
    });
  }
  throw Error('不支持的后台操作');
}

// The server grants this worker exclusive write access until it exits.
if (parentPort && workerData?.scanTask) {
  const {root, home, scanTask} = workerData;
  const manager = new Manager({root, home});
  try {
    const result=execute(manager,scanTask);
    parentPort.postMessage({lastTx:manager.state.lastTx,result,repairPreviews:manager.repairPreviews});
  } catch(error) {
    if(!(error instanceof EditConflict))throw error;
    parentPort.postMessage({editConflict:true});
  } finally {
    manager.close();
  }
}
