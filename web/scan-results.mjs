const labels={
  added:'新增',updated:'更新',disabled:'停用',enabled:'重新启用',
  removed:'移除',missing:'未识别',pending:'待确认',error:'异常'
};

export function scanReport(summaries,repoIds){
  let available=0;
  const items=new Map();
  for(const repoId of repoIds){
    const summary=summaries?.[repoId];
    if(!summary)continue;
    available+=summary.available||0;
    for(const change of summary.changes||[]){
      if(change.repoId&&change.repoId!==repoId)continue;
      const key=JSON.stringify([repoId,change.id||change.path]);
      if(!items.has(key))items.set(key,{...change,repoId,reasons:new Set(),types:new Set()});
      const item=items.get(key);
      if(change.reason)item.reasons.add(change.reason);
      item.types.add(change.type);
    }
  }
  const rows=[...items.values()];
  const partial=rows.some(s=>s.types.has('error')||s.types.has('pending'));
  const text=[partial?'部分项目未能确认':'扫描完成','当前 '+available+' 项可用',
    rows.length?'本次涉及 '+rows.length+' 项':'本次无变化'].join(' · ');
  return {rows,text,partial};
}

export function changesMarkup({rows},state,view,esc){
  return state.repos.map(repo=>{
    const items=rows.filter(s=>s.repoId===repo.id);
    if(!items.length)return '';
    return '<h3>'+esc(repo.name)+' · '+items.length+' 项</h3><ul class="bin-list changes-list">'+items.map(item=>{
      const types=[...item.types].map(type=>labels[type]||type).join('、');
      const source={plugin:'插件',external:'外部入口',managed:'仓库技能'}[item.source]||item.source||repo.name;
      return `<li><div><strong>${esc(item.name||item.path||repo.name)}</strong> · ${esc(types)}
        <small>${esc(source)} · ${esc([...item.reasons].join('、'))}</small>
        ${item.path?`<small class="mono">${esc(item.path)}</small>`:''}</div>
        ${view.byId.has(item.id)?`<button type="button" data-scan-detail="${esc(item.id)}">查看详情</button>`:
          item.path?`<button type="button" data-copy-path="${esc(item.path)}">复制原路径</button>`:''}</li>`;
    }).join('')+'</ul>';
  }).join('');
}
