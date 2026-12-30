import {caseText} from './review-cases.mjs';

function outcome(result,esc){
    const text=value=>`<p class="review-text">${esc(value)}</p>`;
    return `<section class="review-result"><h3>盲评结果</h3>
      ${text(result.verdict)}
      <div class="review-table"><table><thead><tr><th>版本</th><th>中位数</th><th>最低至最高</th><th>通过</th><th>指令字节</th></tr></thead>
      <tbody>${result.groups.map(g=>`<tr><th>${esc(g.name)}</th><td>${esc(g.median)}</td><td>${esc(g.min)} 至 ${esc(g.max)}</td><td>${esc(g.passed)} / ${esc(g.total)}</td><td>${esc(g.bytes)}</td></tr>`).join('')}</tbody></table></div>
      ${result.limitations.map(msg=>`<p class="muted">${esc(msg)}</p>`).join('')}
      <p class="muted">盲评模型 · ${esc(result.judgeModel)}</p>
      <details><summary>查看每次运行的输出、依据与评分</summary>
        ${result.groups.map(g=>`<h3>${esc(g.name)}</h3>${g.samples.map((s,i)=>`<details class="review-sample">
          <summary>第 ${i+1} 份 · ${esc(s.score)} 分 · ${s.pass?'通过':'未通过'}${s.leak?' · 隔离未通过或未核实':''}</summary>
          ${text(s.reason)}<small>执行模型 · ${esc(s.model)}</small>
          ${s.session?`<small>会话 · ${esc(s.session)} · 匿名编号 ${esc(s.label)}</small>`:''}<h4>运行依据</h4>${text(s.evidence)}<h4>输出</h4>${text(s.output)}</details>`).join('')}`).join('')}
      </details></section>`;
  }

const label=(item,i)=>'任务 '+(i+1)+(item.name?' · '+item.name:'');
const casesOf=r=>r.cases?.length?r.cases:[r];
export const tested=r=>r.mode==='deep'&&casesOf(r).some(item=>item.result);
export const differentEdits=(r,ids)=>tested(r)&&(ids.length!==(r.selected?.length||0)||ids.some(id=>!r.selected?.includes(id)));

export function caseList(r,esc){
  return casesOf(r).map((item,i)=>`<h3>${esc(label(item,i))}</h3>${caseText(item,esc)}`).join('');
}
export function results(r,esc){
  const rows=casesOf(r);
  if(!tested(r)&&!rows.some(item=>item.error||item.progress))return '';
  let html='';
  const totals=r.totals;
  if(totals){
    const line=(title,count)=>count?`<tr><th>${title}</th><td>${count.improved}</td><td>${count.regressed}</td><td>${count.undecided}</td></tr>`:'';
    const issues=(title,ids)=>ids?.length?`<p class="notice">${title} · ${esc(ids.map(i=>label(rows[i],i)).join('、'))}</p>`:'';
    html=`<section class="review-totals"><h3>验证汇总 · 已完成 ${rows.length-totals.incomplete.length} / ${rows.length} 项</h3>
      <div class="review-table"><table>
      <thead><tr><th>比较方向</th><th>改善</th><th>退步</th><th>未能判定</th></tr></thead>
      <tbody>${line('修改版相对原版',totals.edited)}${line('原版相对最少指令版',totals.original)}</tbody></table></div>
      ${issues('未完成',totals.incomplete)}${issues('存在硬性要求未通过的成果',totals.hardFailures)}${issues('无法确认隔离',totals.isolation)}
      <p class="muted">未完成的任务不参与统计。请结合各项的通过情况和评分理由决定是否采纳修改。</p></section>`;
  }
  return html+rows.map((item,i)=>{
    const result=item.result;
    const progress=item.progress?`已运行 ${item.progress.done} / ${item.progress.total} 次`:'尚未运行';
    const content=result?outcome(result,esc):`<p>${progress}</p>${item.error?`<p class="error">${esc(item.error)}</p>`:''}`;
    if(rows.length===1)return content;
    const scores=result?result.groups.map(g=>g.name+' '+g.median+' 分').join('，'):item.error?'未完成':progress;
    return `<details class="review-case-result"><summary>${esc(label(item,i))} · ${esc(scores)}</summary>
      <details><summary>任务与评分条件</summary>${caseText(item,esc)}</details>${content}</details>`;
  }).join('');
}

function edits(r){
  return (r.findings||[]).filter(f=>r.selected?.includes(f.id)).map(f=>
    r.targets.find(t=>t.id===f.skillId)?.name+'\n'+f.original+'\n改为\n'+(f.replacement||'（删除）')).join('\n\n')||'未测试修改';
}
function scores(item){
  return item?.result?.groups.map(g=>`${g.name} · 中位分 ${g.median}（${g.min} 至 ${g.max}），通过 ${g.passed} / ${g.total}`).join('\n')||'未完成';
}

export function compareReports(first,second,esc){
  const pair=(title,a,b,condition=true)=>{
    const changed=condition&&a!==b;
    return `<section class="review-pair"><h4>${title}${changed?' <span class="notice">有差异</span>':''}</h4>
      <div class="review-diff">${[a,b].map(value=>`<div><p class="review-text">${esc(value||'未记录')}</p></div>`).join('')}</div></section>`;
  };
  const versions=r=>r.targets.map(t=>`${t.name} · ${t.version||'无版本记录'}\n${t.path}`).join('\n');
  const left=casesOf(first),right=casesOf(second);
  const runModel=item=>item?.runModel||item?.result?.runModel||item?.result?.groups[0]?.samples[0]?.model;
  return `<p class="notice">按两份报告中的任务顺序并列。任务、材料、评分条件、模型或技能组合不一致时，不能把分差直接归因于技能修改。</p>
    ${pair('验证时间',new Date(first.createdAt).toLocaleString('zh-CN'),new Date(second.createdAt).toLocaleString('zh-CN'),false)}
    ${pair('技能、正文版本与位置',versions(first),versions(second))}
    ${pair('纳入验证的修改',edits(first),edits(second))}
    ${Array.from({length:Math.max(left.length,right.length)},(_,i)=>{
      const a=left[i],b=right[i];
      return `<article class="review-case-pair"><h3>任务 ${i+1}</h3>
        ${pair('任务名称',a?.name,b?.name)}
        ${pair('任务要求',a?.task,b?.task)}
        ${pair('文字材料',a?.material,b?.material)}
        ${pair('评分规则',a?.rubric,b?.rubric)}
        ${pair('通过标准',a?.standard,b?.standard)}
        ${pair('运行模型',runModel(a),runModel(b))}
        ${pair('盲评模型',a?.result?.judgeModel,b?.result?.judgeModel)}
        ${pair('各组表现',scores(a),scores(b),false)}
        ${pair('评分结论',a?.result?.verdict,b?.result?.verdict,false)}</article>`;
    }).join('')}`;
}
