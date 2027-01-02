export const validationCalls=(count,withEdits)=>count*(withEdits?10:7);

export function callPlan(mode,count=1,withEdits){
  const unit='按独立会话计，重试另计，次数不能折算费用。';
  if(mode==='regular')return '预计调用 1 次。'+unit;
  if(mode==='structure')return '先比较目录 1 次，每个进入全文核对的候选组再调用 1 次。分组后更新预计次数，跳过的组不计入全文核对。'+unit;
  if(withEdits===undefined)return '初审 1 次。'+count+' 项任务比较原版和最少指令版共调用 '+(1+validationCalls(count,false))+' 次，加入修改版共调用 '+(1+validationCalls(count,true))+' 次。没有可采纳修改时自动比较两组。'+unit;
  const rest=validationCalls(count,withEdits);
  return '已完成初审。'+count+' 项任务，每项分'+(withEdits?'三':'两')+'组，每组运行 3 次，每项盲评 1 次。还需 '+rest+' 次，合计 '+(1+rest)+' 次。'+unit;
}

const typeNames={run:'运行',judge:'盲评',catalog:'比较目录',draft:'全文核对',review:'初审'};
const statuses={done:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断',running:'进行中',paused:'已暂停'};
export function callSummary(review,esc){
  const calls=review.calls;
  if(!calls)return '';
  const {initial,planned,actual,records,remaining,completed,partial,skipped}=calls;
  const plan=planned==null?(review.mode==='structure'?'预计 1 次加全文核对组数':'预计 '+initial.join(' 或 ')+' 次'):'预计 '+planned+' 次';
  let left=remaining;
  if(left==null)left=initial.map(n=>n-(review.phase==='select'?1:0)).join(' 或 ');
  const waiting=review.phase==='cancelled'?'已停止后续调用':
    review.mode==='structure'&&planned==null?'目录比较 1 次，分组后确定全文核对次数':'未完成 '+left+' 次';
  const retry=review.automation?.status==='failed'||review.automation?.status==='paused';
  const redo=retry&&planned!=null&&remaining!=null&&!partial?Math.max(0,actual+remaining-planned):0;
  const retryText=redo?'按本次补做全部成功计算，共提交 '+(actual+remaining)+' 次，比原计划多 '+redo+' 次。':'';
  const pending=retry&&review.cases?.filter(item=>item.progress&&!item.result).map(item=>{
    const {done,total}=item.progress;
    return '<li>'+esc(item.name)+' · 补做 '+(total-done)+' 次运行和 1 次盲评</li>';
  });
  const log=records.map(r=>{
    const prefix=r.caseIndex==null?'':r.type==='review'&&review.wholeLibrary?'第 '+(r.caseIndex+1)+' 批 · ':(r.type==='draft'?'候选组 ':'任务 ')+(r.caseIndex+1)+' · ';
    const info=[new Date(r.at).toLocaleString(),r.model,r.session,r.error].filter(Boolean).join(' · ');
    return '<li>'+prefix+typeNames[r.type]+' · '+statuses[r.status]+'<br>'+esc(info)+'</li>';
  }).join('');
  return `<div class="review-calls">
    <div>${plan} · ${partial?'升级后':''}实际已提交 ${actual} 次 · 已完成 ${completed} 次 · ${waiting}</div>
    ${partial?'<div>旧记录缺少完整调用日志，仅统计升级后记录的后台会话。</div>':''}
    ${retry?'<div>只补做未完成的部分。'+retryText+'若再次失败，每次重新提交另计 1 次。</div>':''}
    ${pending?.length?'<ul>'+pending.join('')+'</ul>':''}
    ${skipped.length?'<div>跳过 '+skipped.length+' 组</div>'+skipped.map(s=>'<div>'+esc(s.names.join('、'))+' · '+esc(s.reason)+'</div>').join(''):''}
    ${log?'<details><summary>后台调用记录</summary><ol>'+log+'</ol></details>':''}
  </div>`;
}
