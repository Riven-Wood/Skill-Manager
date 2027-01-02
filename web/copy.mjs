export async function copySkills({items,repoId,agentId,state,action,copy,isCurrent=()=>true}) {
  if(!items.length||items.some(s=>!s))throw Error('所选技能已不可用，请查看已选清单');
  const scope={repoId,agentId,agents:state.agents.map(({id,repoId})=>({id,repoId})),unifiedRepoIds:state.unifiedRepoIds??[],
    items:items.map(({id,repoId,name})=>({id,repoId,name}))};
  const resolved=await action('resolveCopy',[scope]);
  if(!Array.isArray(resolved)||resolved.length!==items.length||resolved.some((s,i)=>s.id!==items[i].id||!s.path))
    throw Error('技能位置核对失败，请重新扫描');
  if(!isCurrent(resolved))return null;
  const single=resolved.length===1,first=resolved[0];
  const text=single?`请使用技能「${first.name}」完成下面的任务。先阅读该技能的 SKILL.md，并按需加载它的附属文件。\n技能文件：${first.path}/SKILL.md\n\n我的任务：`:[
    '请结合以下技能完成下面的任务。先阅读各技能的 SKILL.md，并按需加载附属文件。',
    ...resolved.map((s,i)=>`${i+1}. 「${s.name}」\n技能文件：${s.path}/SKILL.md`),
    '\n我的任务：'
  ].join('\n');
  await copy(text);
  try{await action('recordUsage',[single?first.id:resolved.map(s=>s.id)])}
  catch(error){throw Error('调用指令已复制，但未能记录使用情况：'+error.message)}
  return single?`已复制「${first.displayName?.trim()||first.name}」`:`已复制 ${resolved.length} 个技能的调用指令`;
}
