import path from 'node:path';

function entries(state,repoId) {
  const managed=state.skills.filter(s=>s.repoId===repoId);
  const items=state.catalog?.repoId===repoId?state.catalog.items:[];
  return new Map([...managed,...items].map(s=>[s.id,s]));
}
const reason={
  added:'首次发现技能',updated:'内容或位置已更新',enabled:'Codex 已确认启用',
  disabled:'Codex 已停用',missing:'Codex 未识别此入口',removed:'本次清单中已无此入口',
  pending:'Codex 清单未完整读取，启用状态待确认'
};
const visible=s=>!s.codexStatus||s.codexStatus==='enabled';

export function scanSummary(previous,state,repoId) {
  const before=entries(previous,repoId),after=entries(state,repoId);
  const changes=new Map();
  const summary={available:0,added:0,updated:0,disabled:0,enabled:0,removed:0,missing:0,pending:0,error:0};
  function add(s,type,message=reason[type]) {
    changes.set(s.id||s.path,{id:s.id||null,repoId,path:s.path,name:s.displayName||s.name||path.basename(s.path),
      source:s.source||'managed',type,reason:message});
  }
  const paths=new Map(),repo=state.repos.find(r=>r.id===repoId);
  for (const [id,s] of after) {
    paths.set(s.path,s);
    const prior=before.get(id);
    if (visible(s)&&!s.scanError&&!repo?.scanError) summary.available++;
    if (s.scanError) add(s,'error',s.scanError);
    else if (s.codexStatus==='pending') add(s,'pending');
    else if (!visible(s)) {
      if (prior?.codexStatus!==s.codexStatus) add(s,s.codexStatus);
    } else if (!prior) add(s,'added');
    else if (prior.codexStatus==='pending'&&prior.lastCodexStatus!=='disabled') add(s,'updated','已重新核实，Codex 当前启用此入口');
    else if (!visible(prior)) add(s,'enabled');
    else if (s.path!==prior.path||s.hash!==prior.hash||(s.readOnly&&s.revision!==prior.revision)||s.name!==prior.name||s.description!==prior.description)
      add(s,'updated');
  }
  for (const [id,s] of before) if (!after.has(id)) add(s,'removed');
  for (const issue of [...state.importIssues,...(state.catalog?.issues||[])]) {
    if (issue.repoId!==repoId) continue;
    const key=path.basename(issue.path)==='SKILL.md'?path.dirname(issue.path):issue.path;
    const skill=paths.get(key);
    if (skill?.codexStatus==='pending'&&!skill.scanError) add(skill,'pending',reason.pending+'。'+issue.error);
    else add(skill||{path:issue.path,source:issue.agentId||'managed'},'error',issue.error);
  }
  if(state.catalog?.repoId===repoId&&state.catalog.warning&&![...changes.values()].some(s=>['pending','error'].includes(s.type)))
    add({name:'Codex 清单',source:'Codex',path:repo.path},'error',state.catalog.warning);
  summary.changes=[...changes.values()];
  for (const item of summary.changes) summary[item.type]++;
  return summary;
}
