import {caseEditor} from './review-cases.mjs';
import {caseList,results,tested,differentEdits,compareReports} from './review-results.mjs';
import {callPlan,callSummary} from './review-calls.mjs';
import {referenceHtml} from './structure-references.mjs';

const purposes={
  optimize:{name:'技能优化',whole:'regular',help:'逐个改进技能，保留各自用途'},
  integrate:{name:'技能整合',whole:'auto',help:'合并重复技能，或整理为套件'},
  split:{name:'技能拆分',whole:'split',help:'将独立任务拆成多个技能'}
};
const methods={
  regular:{name:'常规优化',help:'逐个检查指令中的重复、矛盾和遗漏，给出修改建议。'},
  deep:{name:'深度验证',help:'用指定任务对照测试修改前后的效果，并对结果进行盲评。'},
  auto:{name:'智能判断',help:'比较技能的用途与分工，按组建议合并或组建套件。'},
  merge:{name:'合并为一个技能',help:'将职责重叠、规则相容的技能合并，每组生成一个新技能。'},
  suite:{name:'整理为技能套件',help:'将互补的技能移入同一套件，说明各自分工，保留原文和独立入口。'},
  split:{name:'技能拆分',help:'逐个判断不同任务能否独立使用。只有职责能分开的技能才会得到拆分建议。'}
};
const reviewName=r=>r.wholeLibrary&&r.mode==='regular'?'整库优化':r.structureIntent==='auto'?'技能整合 · 智能判断':methods[r.structureIntent||r.mode]?.name||'拆分与合并';
const stages={
  review:'审查',select:'选择验证内容',run:'分组验证',judge:'盲评',
  ready:'查看报告',applied:'已应用',restored:'已恢复',cancelled:'已取消'
};
const kinds={edit:'修改正文',keep:'保留',automate:'改用程序检查',move:'按需加载',verify:'待验证'};
const backgroundSteps={
  review:'在独立会话中核对技能内容，整理原文、建议和依据。',
  run:'为每次运行单独创建会话。收齐全部结果后，将自动开始盲评。',
  judge:'在新会话中按评分标准评估匿名结果。评审时不显示各份结果来自哪个版本。'
};
const statusOf=r=>backgroundSteps[r.phase]?r.automation?.status||'manual':r.phase;
const statusKey=r=>[r.phase,r.automation?.status,r.progress?.done,r.progress?.total].join('/')+(r.callCount?'/'+r.callCount:'');
const running=r=>['queued','running'].includes(statusOf(r));
function stageLabel(r){
  if(r.mode==='structure'&&r.phase==='ready')return '查看方案';
  const stage=stages[r.phase];
  return {queued:stage+'排队中',running:'正在'+stage,failed:stage+'失败',paused:stage+'已暂停',manual:'待转入后台'}[statusOf(r)]||stage;
}
const criteria='每组独立运行 3 次，满分 100 分。分别比较修改版与原版、原版与最少指令版。中位分提高至少 2 分且通过次数不减少，记为改善。反向达到相同条件记为退步。其余情况或无法确认隔离时，不判定优劣。';
const editable=f=>f.kind==='edit' && (!f.file||f.file==='SKILL.md');
const dateLabel=timestamp=>new Date(timestamp).toLocaleString('zh-CN',{hour12:false});

export function openReview({host,repo,targets,available,visible,excluded,agent,action,refresh,esc,icon,title,manageAgents,chooseRepo,onCreated,onReselect,onNew,onExit,recordId}){
  const find=selector=>host.querySelector(selector);
  const send=(op,params={})=>action('review',[{op,...params}]);
  const button=(op,label,style='')=>`<button data-review="${op}" class="${style}">${label}</button>`;
  const text=value=>`<p class="review-text">${esc(value)}</p>`;
  const selection=()=>Array.from(host.querySelectorAll('input[data-finding]:checked, input[data-plan]:checked'),input=>input.value);
  let current,busy,timer,confirming,historyPosition;
  let editor,baseline,savedSetup;
  const referenceTokens=new Map();
  const overLimit=()=>!wholeLibrary&&modeOf()!=='structure'&&targets?.length>50;
  const canLeave=()=>!busy||['history','open','refresh','previous','next'].includes(busy);
  const active=()=>host.isConnected;
  const access=agent.available?'':`<p class="notice">${esc(agent.reason||'请检查 Codex 的接入状态。')}</p>${button('agents','管理 Agent')}`;
  const quota=`${esc(agent.name||'Codex')} 将在独立会话中处理技能和任务材料，使用已登录账号的额度。`;
  const backToRepos=chooseRepo?button('repo','切换仓库','subtle'):'';

  function view(phase,heading,content,tools='',badge=''){
    clearTimeout(timer);
    const updating=host.dataset.phase===phase;
    const scroll=updating?find('.review-body').scrollTop:0;
    const expanded=updating?Array.from(host.querySelectorAll('details'),item=>item.open):[];
    const focused=updating&&host.contains(document.activeElement)?document.activeElement.dataset:null;
    if(host.dataset.phase==='setup'&&phase==='history'){
      savedSetup={nodes:[...host.childNodes],scroll:find('.review-body').scrollTop};
    }
    host.dataset.phase=phase;
    host.innerHTML=`<header>
      <button class="subtle icon-button" data-review="close" aria-label="返回上一页">${icon('back')}</button>
      <h2 id="review-title" tabindex="-1">${esc(heading)}</h2>
      ${badge?`<span class="chip manual">${esc(badge)}</span>`:''}
      <span class="review-owner">${esc(repo.name)}</span>
      ${phase==='setup'||phase==='history'?backToRepos:''}
      ${phase==='setup'?button('history',icon('recent')+'审查记录'):savedSetup?button('resume','返回审查设置'):button('new',icon('plus')+'新建审查')}
    </header>
    <div class="review-body">${content}</div>
    <div class="review-notice" role="status" hidden></div>
    <footer>${tools}</footer>`;
    if(expanded.length)host.querySelectorAll('details').forEach((item,i)=>item.open=!!expanded[i]);
    const target=focused?.review&&Array.from(host.querySelectorAll('[data-review]')).find(b=>b.dataset.review===focused.review&&b.dataset.id===focused.id);
    (target||find('h2')).focus({preventScroll:true});
    find('.review-body').scrollTop=scroll;
  }

  function note(message,error=false){
    const box=find('.review-notice');
    box.textContent=message;
    box.hidden=!message;
    box.classList.toggle('error',error);
  }

  function scopeTitle(items,all,count=items.length){
    if(all)return `${esc(repo.name)} · 整个仓库 · ${count} 个技能`;
    if(count===1)return esc(title(items[0]));
    return `${count} 个技能 · ${esc(items.slice(0,2).map(title).join('、'))}${count>2?' 等':''}`;
  }

  function scope(items,all,expanded=false){
    return `<details class="review-scope" ${expanded?'open':''}><summary>${scopeTitle(items,all)}</summary>
      ${items.map(item=>`<p>${esc(title(item))} <small>${item.version?'正文版本 · '+esc(item.version):item.revision!==undefined?'版本 '+esc(item.revision)+(item.hash?' · '+esc(item.hash.slice(0,12)):''):''}</small></p><div class="mono muted">${esc(item.path)}</div>`).join('')}
    </details>`;
  }

  const picked=new Set(targets?.map(s=>s.id));
  const byId=new Map(available.map(s=>[s.id,s]));
  const ordered=[...(targets||[]),...available.filter(s=>!picked.has(s.id))];
  let wholeLibrary=false,onlyPicked=false,method='regular',integration='auto',optimization='regular';
  const integrating=()=>['auto','merge','suite'].includes(method);
  const targetsForReview=()=>wholeLibrary?available:[...picked].map(id=>byId.get(id));
  const modeOf=()=>['regular','deep'].includes(method)?method:'structure';
  let batches,estimating=false;
  const batchReview=()=>wholeLibrary&&method==='regular';
  function requestForSelection(){
    const mode=modeOf();
    const request={mode,repoId:repo.id,skillIds:targets.map(t=>t.id),
      revisions:Object.fromEntries(targets.map(t=>[t.id,t.revision]))};
    if(mode==='structure')request.structureIntent=method;
    if(mode==='structure'||wholeLibrary)request.wholeLibrary=wholeLibrary;
    return request;
  }
  async function estimateBatches(){
    if(estimating||batches||!targets.length||!agent.available)return;
    estimating=true;
    try{
      const result=await send('estimate',requestForSelection());
      if(!Number.isInteger(result.batches)||result.batches<1)throw Error('无法确定整库优化的批次数。');
      batches=result.batches;
    }catch(error){
      if(active()&&batchReview()&&host.dataset.phase==='setup')note(error.message+' 请重新点击「整库智能分析」。',true);
    }finally{
      estimating=false;
      if(active()&&batchReview()&&host.dataset.phase==='setup'){
        updateScope();
        updatePlan();
      }
    }
  }
  function updatePlan(count){
    const plan=find('.review-plan');
    if(!plan)return;
    const mode=modeOf();
    if(batchReview()){
      const cost=batches?`预计分 ${batches} 批，调用 ${batches} 次`:estimating?'正在估算调用次数':'尚未确定调用次数';
      find('.review-cost summary').textContent=`使用 ${agent.name||'Codex'} 额度 · ${cost}`;
      plan.textContent='按技能数量和正文大小自动分批。每批读取技能正文和引用的文字附件，调用 1 次，重试另计。';
      return;
    }
    const estimate=mode==='structure'?'比较目录 1 次，每组全文核对 1 次':
      mode==='regular'?'预计调用 1 次':count?`预计调用 ${1+count*7} 或 ${1+count*10} 次`:'请先添加验证任务';
    find('.review-cost summary').textContent=`使用 ${agent.name||'Codex'} 额度 · ${estimate}`;
    plan.textContent=(mode==='structure'?'先比较名称、说明与正文节选，再核对候选组全文。':'初审读取正文和引用的文字附件。')+(mode==='deep'&&!count?'请勾选要验证的任务。':callPlan(mode,count));
  }
  function matches(){
    const term=find('.review-search').value.trim().toLowerCase();
    return ordered.filter(s=>(!onlyPicked||picked.has(s.id))&&
      (!term||[s.name,s.displayName,s.description,s.suite].some(value=>value?.toLowerCase().includes(term))));
  }
  function renderList(){
    const list=find('.review-list'),items=matches();
    list.innerHTML=items.map(item=>{
      const label=title(item);
      return `<label title="${esc(item.path)}">
        <input type="checkbox" data-target="${esc(item.id)}" ${picked.has(item.id)?'checked':''}>
        <span><strong>${esc(label)}</strong>${item.name!==label?`<small>${esc(item.name)}</small>`:''}</span>
        <span class="muted">${esc(item.description||item.path)}</span>
        ${item.suite?`<span class="chip">${esc(item.suite)}</span>`:''}
      </label>`;
    }).join('')||`<p class="muted">${!available.length?'这个仓库还没有可审查的技能。':onlyPicked&&!picked.size?'还没有选择技能，请切换到全部技能。':'没有匹配的技能。'}</p>`;
    list.scrollTop=0;
    const select=find('[data-review=pickAll]');
    select.textContent=`全选结果 (${items.length})`;
    select.disabled=!items.length;
    select.hidden=onlyPicked;
  }
  function updateScope(){
    targets=targetsForReview();
    const count=targets.length;
    const issue=overLimit()?'优化一次最多选 50 个技能，请分批选择。':
      !count?'请选择要审查的技能':integrating()&&count<2?'整合至少需要 2 个技能':
      method==='suite'&&targets.filter(t=>!t.suite).length<2?'至少选择 2 个尚未加入套件的技能':'';
    const create=find('[data-review=create]');
    create.disabled=!!issue||!agent.available||batchReview()&&!batches;
    create.textContent=wholeLibrary?{regular:'开始整库优化分析',auto:'分析整库整合方案',merge:'分析整库合并机会',suite:'分析整库套件方案',split:'开始整库拆分分析'}[method]:{regular:'生成优化建议',deep:'开始深度验证',split:'生成拆分方案',auto:'生成整合方案',merge:'生成合并方案',suite:'生成套件方案'}[method];
    const summary=find('.review-summary');
    summary.textContent=issue||`${wholeLibrary?'整库':'已选'} ${count} 个技能 · 确认后才会修改文件`;
    summary.classList.toggle('notice',!!issue&&count>0);
    find('.review-custom').hidden=wholeLibrary;
    find('.review-entire').hidden=!wholeLibrary;
    find('[data-review=custom]').hidden=!wholeLibrary;
    find('[data-review=onlyPicked]').textContent=onlyPicked?'显示全部技能':`只看已选 (${picked.size})`;
    find('[data-review=onlyPicked]').disabled=!onlyPicked&&!picked.size;
    find('[data-review=onlyPicked]').setAttribute('aria-pressed',onlyPicked);
    find('[data-review=clear]').disabled=!picked.size;
    const outside=[...picked].filter(id=>!visible.has(id)).length;
    const filter=find('[data-review=currentOnly]');
    filter.hidden=!outside;
    filter.textContent=`移除技能库筛选外的 ${outside} 项`;
    find('.review-count').textContent=wholeLibrary?`整库 ${count} 项`:`已选 ${count} 项`;
  }
  function updateMode(){
    const purpose=integrating()?'integrate':method==='split'?'split':'optimize';
    const mode=modeOf();
    for(const btn of host.querySelectorAll('.review-modes button,.review-methods button')){
      const selected=btn.dataset.purpose?wholeLibrary&&btn.dataset.purpose===purpose:[purpose,method].includes(btn.dataset.review);
      btn.setAttribute('aria-pressed',selected);
    }
    for(const group of host.querySelectorAll('[data-methods]'))group.hidden=group.dataset.methods!==purpose;
    find('.review-method-help').textContent=batchReview()?'逐个检查全库技能，自动分批处理，所有优化建议汇总到一份报告。':methods[method].help;
    find('.review-inputs').hidden=mode!=='deep';
    if(batchReview())find('[data-methods=optimize]').hidden=true;
    if(mode==='deep'){
      editor??=caseEditor({root:find('.review-inputs'),repo,send,esc,button,note,updatePlan});
      editor.load();
    }
    updateScope();
    if(batchReview())estimateBatches();
    updatePlan(editor?.count()||0);
  }
  function setup(){
    const choices=keys=>keys.map(key=>button(key,methods[key].name)).join('');
    view('setup','技能审查',`
      <div class="review-modes" role="group" aria-label="审查目的">
        ${Object.entries(purposes).map(([key,{name,help}])=>`<div class="review-purpose">
          ${button(key,`<strong>${icon(key)}${name}</strong><span>${help}</span>`,'review-pick')}
          <button data-review="whole" data-purpose="${key}" aria-label="${name} · 整库智能分析">${icon('repo')}整库智能分析</button>
        </div>`).join('')}
      </div>
      <div class="review-methods" role="group" aria-label="优化方式" data-methods="optimize">${choices(['regular','deep'])}</div>
      <div class="review-methods" role="group" aria-label="整合方式" data-methods="integrate">${choices(['auto','merge','suite'])}</div>
      <p class="review-method-help muted"></p>
      <div class="review-heading"><h3>审查范围</h3><span class="chip manual review-count"></span>
        ${button('custom','改为自选技能','subtle')}
      </div>
      <div class="review-custom">
        ${excluded?`<p class="notice">${excluded} 项只读、不可用或已移除的技能未纳入审查。</p>`:''}
        <div class="review-filters">
          <label>${icon('search')}<input class="review-search" type="search" aria-label="搜索可审查技能" placeholder="搜索技能名称或用途"></label>
          ${button('pickAll','全选结果','subtle')}${button('onlyPicked','','subtle')}${button('clear','清空','subtle')}
        </div>
        ${button('currentOnly','','subtle')}
        <div class="review-list" role="group" aria-label="可审查技能"></div>
      </div>
      <div class="review-entire" hidden>
        <p>包含当前仓库全部已启用的受管技能，不受分类、搜索和勾选范围限制。</p>
        <details class="review-roster" open>
          <summary>${scopeTitle(available,true)}</summary>
          <ul>${available.map(item=>`<li title="${esc(item.path)}">${icon('skill')}<span>${esc(title(item))}</span></li>`).join('')}</ul>
        </details>
      </div>
      <div class="review-inputs" hidden>
        <p class="muted">勾选已保存的任务或填写新任务。各项独立运行和盲评，共用同一组技能。运行时不读取其他文件或联网。</p>
        <div class="actions"><h3>验证任务</h3><span class="review-case-count chip manual"></span></div>
        <div class="template-load"></div><div class="review-templates"></div>
        <div class="review-drafts"></div>
        ${button('addDraft','添加新任务')}
        <p class="muted">${criteria}</p>
      </div>
      `,
      `<div class="review-status"><div class="review-summary" role="status"></div>
        <details class="review-cost" ${access?'hidden':''}><summary></summary>
          <p>${quota}</p><p class="review-plan"></p>
        </details>${access}</div>${button('create','','primary')}`);
    find('.review-search').oninput=renderList;
    renderList();
    updateMode();
  }

  const historyTools=button('history',icon('refresh')+'刷新');
  let page=1;
  const list=(number,known)=>send('list',{repoId:repo.id,page:number,known});
  async function history(number=page){
    const response=await list(number);
    if(active())showHistory(response);
  }
  function rowHtml(r){
    const excluded=baseline&&(r.mode!=='deep'||r.id===baseline.id);
    return `<button ${excluded?'disabled':''} data-review="open" data-id="${esc(r.id)}" data-status="${esc(statusOf(r))}" class="review-row">
      <span><strong>${scopeTitle(r.targets,r.wholeLibrary,r.targetCount)}</strong>
      ${r.task?`<span>${esc(r.task)}</span>`:''}
      <small>${reviewName(r)} · ${esc(dateLabel(r.createdAt))}</small></span>
      <span class="chip ${['failed','paused'].includes(statusOf(r))?'error':['cancelled','restored'].includes(r.phase)?'':'manual'}">${stageLabel(r)}</span>
    </button>`;
  }
  function showHistory({items:reports,page:number,pages,total}){
    current=null;
    const changedPage=number!==page;
    page=number;
    const pager=pages>1?`<div class="review-pages">
      <button data-review="previous" ${page===1?'disabled':''}>上一页</button>
      <span>${page} / ${pages}</span>
      <button data-review="next" ${page===pages?'disabled':''}>下一页</button></div>`:'';
    view('history',baseline?'选择另一份深度验证报告':'审查记录',`
      ${baseline?`<p>正在对照 ${esc(dateLabel(baseline.createdAt))} 的报告。${button('cancelCompare','取消比较')}</p>`:''}
      <p class="muted">${esc(repo.name)} · ${total} 条记录</p>
      ${reports.length?reports.map(rowHtml).join(''):'<h3>暂无审查记录</h3><p>点击「新建审查」选择技能和审查方式。</p>'}`,
      historyTools+pager);
    if(changedPage)find('.review-body').scrollTop=0;
    if(historyPosition){
      find('.review-body').scrollTop=historyPosition.scroll;
      const row=Array.from(host.querySelectorAll('.review-row')).find(item=>item.dataset.id===historyPosition.id);
      row?.focus({preventScroll:true});
      row?.scrollIntoView({block:'nearest'});
      historyPosition=null;
    }
    if(!reports.some(running))return;
    const known=Object.fromEntries(reports.map(r=>[r.id,statusKey(r)]));
    const rows=new Map(Array.from(host.querySelectorAll('.review-row'),row=>[row.dataset.id,row]));
    poll(()=>list(page,known),next=>{
      const changes=new Map(next.items.map(r=>[r.id,r]));
      const updated=next.ids.map((id,i)=>changes.get(id)||reports[i]);
      if(total!==next.total||next.ids.some((id,i)=>reports[i]?.id!==id)){
        const previous=new Map(reports.map(r=>[r.id,r]));
        showHistory({...next,items:next.ids.map(id=>changes.get(id)||previous.get(id))});
        return false;
      }
      updated.forEach((r,i)=>{
        if(!changes.has(r.id))return;
        const row=rows.get(r.id),chip=row.querySelector('.chip');
        row.dataset.status=statusOf(r);
        chip.textContent=stageLabel(r);
        chip.className='chip '+(['failed','paused'].includes(statusOf(r))?'error':['cancelled','restored'].includes(r.phase)?'':'manual');
        known[r.id]=statusKey(r);
        reports[i]=r;
      });
      return reports.some(running);
    });
  }

  function findings(r){
    const items=r.findings||[];
    const canChoose=r.phase==='ready'||r.phase==='select';
    const groups=new Map(r.targets.map(t=>[t.id,[]]));
    for(const f of items)groups.get(f.skillId).push(f);
    return `<section><h3>审查报告</h3>${text(r.summary)}
      ${items.length?`<p class="muted">共 ${items.length} 条建议。仅 SKILL.md 的正文修改可直接采纳，程序检查和附属文件调整需另行处理。</p>`:'<p class="muted">本次审查没有逐条建议。</p>'}
      ${r.targets.map(t=>groups.get(t.id).length?`
        <h3 class="review-skill" title="${esc(t.path)}">${icon('skill')} ${esc(t.name)}</h3>
        ${r.targets.some(other=>other.id!==t.id&&other.name===t.name)?`<div class="mono muted">${esc(t.path)}</div>`:''}
        ${groups.get(t.id).map(f=>{
          const selectable=canChoose&&editable(f);
          const label=f.kind==='edit'&&!f.replacement?'删除原文':kinds[f.kind];
          return `<article class="review-finding">
            <div class="actions">
              ${selectable?`<label><input type="checkbox" data-finding value="${esc(f.id)}">${r.phase==='select'?'纳入验证':'采纳'}</label>`:''}
              <span class="chip">${label}</span>
              ${r.selected?.includes(f.id)?'<span class="chip manual">纳入验证</span>':''}
              ${r.applied?.includes(f.id)?`<span class="chip manual">${r.phase==='restored'?'已恢复':'已应用'}</span>`:''}
              <span class="mono muted">${esc(f.file||'SKILL.md')}</span>
            </div>
            <h4>${esc(f.issue)}</h4>
            <div class="review-diff">
              <div><small>原文</small>${text(f.original)}</div>
              ${f.replacement||editable(f)?`<div><small>建议</small>${text(f.replacement||'删除此段')}</div>`:''}
            </div>
            ${text(f.reason)}
          </article>`;
        }).join('')}`:'').join('')}
    </section>`;
  }

  function structureReport(r){
    const targetsById=new Map(r.targets.map(t=>[t.id,t]));
    const plans=r.plans||[];
    const ready=r.phase==='ready';
    return `<section class="structure-report">
      <h3>${plans.length?`共 ${plans.length} 项方案`:'本次未生成可应用的方案'}</h3>
      ${text(r.summary)}
      ${ready&&plans.length?`<p class="muted">展开名称查看原文。勾选要应用的方案后，请核对下方的引用检查结果。</p>`:''}
      ${plans.map((plan,index)=>{
        const sources=plan.sourceIds.map(id=>targetsById.get(id));
        const suite=plan.kind==='suite';
        const action=suite?'套件':plan.kind==='split'?'拆分':'合并';
        const label=suite?`套件 · ${esc(plan.suiteName)} · ${sources.length} 个成员`:`${action} · ${sources.length} 项变为 ${plan.outputs.length} 项`;
        const applied=r.applied?.includes(plan.id);
        return `<article class="structure-plan">
          <div class="actions">
            <strong>${label}</strong>
            ${ready?`<label><input type="checkbox" data-plan="${index}" value="${esc(plan.id)}" aria-label="选择第 ${index+1} 项${action}方案" ${plan.warning?'disabled':''}>选择方案</label>`:
              `<span class="chip">${applied?(r.phase==='restored'?'已恢复':'已应用'):'未应用'}</span>`}
          </div>
          ${text(plan.reason)}
          <div class="structure-documents">
            <div><h4>原技能</h4>${sources.map(s=>`<details class="structure-source">
              <summary>${esc(s.name)}</summary>
              <div class="mono muted">${esc(s.path)}</div>
              ${s.body?text(s.body):''}
            </details>`).join('')}</div>
            ${suite?`<div><h4>套件 · ${esc(plan.suiteName)}</h4>
              <p>成员移入同一目录，保留正文、分类和独立入口。</p>
              ${sources.map(s=>`<p>${esc(s.name)}</p>`).join('')}</div>`:
            `<div><h4>新技能</h4>${plan.outputs.map(o=>`<details class="structure-output">
              <summary>${esc(o.name)}</summary>
              <p>${esc(o.description)}</p>
              ${text(o.body)}
            </details>`).join('')}</div>`}
          </div>
          <small>${suite?'套件位置':'新技能位置'}</small><div class="mono muted">${esc(suite?repo.path+'/套件/'+plan.suiteName:repo.path)}</div>
          ${plan.warning?`<p class="error">${esc(plan.warning)}</p>`:''}
        </article>`;
      }).join('')}
    </section>`;
  }

  function updateSelection(){
    const count=selection().length;
    const apply=find('[data-review=apply]'),start=find('[data-review=start]');
    if(apply){
      const structure=current.mode==='structure';
      apply.disabled=!count;
      if(structure)find('[data-review=references]').textContent=count?'检查已选方案引用':'重新检查全部引用';
      apply.textContent=structure?(count?`应用 ${count} 项方案`:'应用所选方案'):(count?`备份并应用 ${count} 项`:'备份并应用');
    }
    if(start){
      start.textContent=count?`验证 ${count} 项修改`:'仅比较原版与最少指令版';
      find('.selection-plan').textContent=callPlan('deep',current.cases?.length||1,count>0);
    }
  }

  function show(r){
    current=r;
    const {phase,progress}=r;
    const step=backgroundSteps[phase];
    const status=statusOf(r);
    const structure=r.mode==='structure';
    let body=scope(r.targets,r.wholeLibrary);
    let tools=button('history',icon('back')+'审查记录','subtle');
    if(r.mode==='deep')body+=`<details class="review-criteria"><summary>真实任务与评分标准 · ${r.cases?.length||1} 项</summary>
      ${caseList(r,esc)}<p class="muted">${criteria}</p></details>`;
    body+=callSummary(r,esc);
    if(step){
      const name=esc(r.automation?.name||agent.name||'Codex');
      const message={
        queued:`轮到此任务时，${name} 会自动开始${stages[phase]}。`,
        running:structure?`${name} 正在分析技能用途，拟定${reviewName(r)}方案。`:name+' 正'+step,
        manual:'这是旧版任务。选择「转到后台」后，'+quota,
        failed:'本阶段未完成。请检查失败原因后重试。',
        paused:'本次任务已暂停。请重新选择审查范围，或在原范围和版本恢复后继续。'
      }[status];
      body+=`<section class="review-next" data-status="${esc(status)}" role="status">
        <h3>${structure?'分析技能结构':{review:'核对技能内容',run:'分组运行任务',judge:'评估匿名结果'}[phase]}</h3>
        <p>${message}</p>
        ${r.cases?.length>1&&phase!=='review'&&Number.isInteger(r.caseIndex)?`<p>任务 ${r.caseIndex+1} · ${esc(r.cases[r.caseIndex]?.name)}</p>`:''}
        ${r.automation?.error?`<p class="error">${esc(r.automation.error)}</p>`:''}
        ${progress?`<p>已完成 ${esc(progress.done)} / ${esc(progress.total)} ${structure?'步':r.wholeLibrary?'批':'次运行'}</p><progress aria-label="${structure||r.wholeLibrary?'分析':'验证'}进度" max="${esc(progress.total)}" value="${esc(progress.done)}"></progress>`:''}
        ${running(r)?'<small>离开本页后任务会继续运行，可在「技能审查」的「审查记录」中查看进度。</small>':access}
      </section>`;
      tools+=button('refresh',icon('refresh')+'刷新');
      if(status==='paused'&&onReselect)tools+=button('reselect','重新选择');
      if(!running(r)&&agent.available)tools+=button('retry',{manual:'转到后台',failed:'重试',paused:'继续执行'}[status],'primary');
    }
    if(phase==='select'){
      body+=r.findings.some(editable)
        ?'<p>勾选要验证的建议，比较原版、修改版和最少指令三组结果。若不勾选，只比较原版和最少指令。验证期间不会修改技能。</p>'
        :'<p>本次没有可直接修改的正文建议，将比较原版和最少指令两组结果。</p>';
      body+=`<p>${esc(agent.name||'Codex')} 将逐项使用已提交的任务和材料。每项单独盲评，仅向评审提供该任务的材料、评分条件与匿名成果。</p><p class="selection-plan" aria-live="polite"></p>`;
      if(access)body+=access;
      else tools+=button('start','','primary');
    }
    if(structure){
      if(phase==='applied'){
        body+=`<p class="healthy">已应用 ${r.applied.length} 项方案。保留这条记录和回收站中的原文件，以便恢复。</p>`;
        tools+=button('restore','恢复原技能');
      }
      if(phase==='restored')body+='<p class="healthy">已恢复原技能及其位置。</p>';
      if(phase==='ready'&&r.plans?.some(p=>!p.warning))tools+=button('apply','','primary');
      if(['ready','applied','restored'].includes(phase))body+=structureReport(r);
      if(r.plans?.length&&['ready','applied'].includes(phase))body+=`<section>
        ${button('references',phase==='applied'?'复查原技能引用':'重新检查引用')}
        <div class="reference-preview" role="status"></div></section>`;
    }else if(phase==='applied'){
      body+=`<p class="healthy">已备份并应用 ${esc(r.applied.length)} 项修改。可恢复本次修改前的正文。</p>`;
      tools+=button('restore','恢复修改前的正文');
    }
    if(!structure&&phase==='restored')body+='<p class="healthy">已恢复修改前的正文，并保留恢复前的备份。</p>';
    if(phase==='cancelled')body+='<p>任务已取消，未修改技能。</p>';
    if(r.mode==='deep'){
      if(differentEdits(r,r.applied||[])&&r.applied)body+='<p class="notice">实际采纳的修改与验证组合不同，评分不适用于已应用的版本。</p>';
      body+=results(r,esc);
      if(tested(r))body+=button('compare','与另一份报告比较');
    }
    if(phase==='ready'&&r.findings?.some(editable)){
      body+='<p>勾选要采纳的建议。本次仅应用所选修改，应用后可在此记录中恢复。</p>';
      if(tested(r))body+='<p class="notice">如果勾选的内容与验证时不同，以上评分不适用于新的组合。</p>';
      tools+=button('apply','','primary');
    }
    if(!structure&&r.summary)body+=step?`<details><summary>查看审查报告</summary>${findings(r)}</details>`:findings(r);
    body+=`<div class="review-options"><small>${esc(dateLabel(r.createdAt))}</small>
      ${step||phase==='select'?button('cancel','取消任务','subtle'):''}
      ${button('delete','删除记录','subtle error')}</div>`;
    view(phase,reviewName(r),body,tools,stageLabel(r));
    updateSelection();
    if(structure&&phase==='ready'&&r.plans?.length)previewReferences(r);
    if(running(r))poll(()=>send('get',{id:r.id,known:statusKey(r)}),next=>{
      if(next)show(next);
    });
  }

  function checkedReferences(r,report,selected){
    const ids=selected?.length?[...selected]:r.plans.map(plan=>plan.id);
    const key=JSON.stringify([r.id,r.phase,ids.sort()]);
    const prior=referenceTokens.get(key);
    referenceTokens.set(key,report.token);
    const changed=prior&&prior!==report.token;
    const range=r.phase==='ready'?`<p>本次核对 ${ids.length} / ${r.plans.length} 项方案的引用。</p>`:'';
    const warning=changed?'<p class="notice">与上次核对同一范围时相比，引用或检查范围已变化，请核对以下最新结果。</p>':'';
    return range+warning+referenceHtml(report,esc);
  }
  async function previewReferences(r){
    const panel=find('.reference-preview');
    const selected=selection();
    const pending=document.createElement('p');
    pending.textContent='正在本机检查引用…';
    panel.replaceChildren(pending);
    try{
      const report=await send('references',{id:r.id,selected});
      if(pending.isConnected)panel.innerHTML=checkedReferences(r,report,selected);
    }catch(error){
      if(pending.isConnected)panel.textContent='引用检查未完成。'+error.message;
    }
  }

  function poll(read,update){
    clearTimeout(timer);
    const body=find('.review-body');
    const visible=()=>active()&&body.isConnected;
    const available=()=>!busy&&!confirming&&!document.hidden&&host.getClientRects().length>0;
    async function tick(){
      if(!visible())return;
      try{
        if(available()){
          const next=await read();
          if(visible()&&available()&&update(next)===false)return;
        }
      }catch(error){
        if(visible()&&available())note(error.message,true);
      }
      if(visible())timer=setTimeout(tick,2500);
    }
    timer=setTimeout(tick,2500);
  }

  async function confirm(op,request){
    const selected=selection();
    let report,extra='';
    const messages={
      create:['确认验证任务与技能版本',esc(agent.name||'Codex')+' · '+esc(callPlan('deep',request?.cases.length)),'确认提交验证'],
      apply:[`应用所选的 ${selected.length} 项修改？`,'将先备份技能正文，再一次性应用所选修改。未选择的建议将保留在报告中。','确认应用'],
      restore:['恢复本次修改前的正文？','恢复会另外备份当前正文。如果正文出现其他修改，将停止恢复。','确认恢复'],
      cancel:['取消本次任务？','取消后将停止后台处理，保留审查记录，不会改动技能。','确认取消'],
      delete:['删除这条审查记录？',`${current&&running(current)?'后台任务将停止。':''}本机任务与报告将被删除，已应用的修改会保留。${current?.phase==='applied'?'删除后不能再从此处一键恢复。':''}`,'确认删除']
    };
    if(op==='create'){
      extra=scope(targets,false,true)+caseList(request,esc);
    }
    if(op==='apply'&&differentEdits(current,selected)){
      messages.apply[1]='本次选中的修改与参加盲评的组合不同，评分不适用于本次修改。确认后会先备份原文，再应用所选修改。';
    }
    if(current?.mode==='structure'&&op==='apply'){
      report=await send('references',{id:current.id,selected});
      if(selection().join()!==selected.join())throw Error('方案选择已变化，请重新确认。');
      extra=checkedReferences(current,report,selected);
      const plans=current.plans.filter(p=>selected.includes(p.id));
      const originals=plans.filter(p=>p.kind!=='suite').flatMap(p=>p.sourceIds).length;
      const outputs=plans.flatMap(p=>p.outputs).length;
      const members=plans.filter(p=>p.kind==='suite').flatMap(p=>p.sourceIds).length;
      const changes=[];
      if(members)changes.push(`${members} 个技能将移入套件目录，保留各自正文、分类和独立入口。`);
      if(outputs)changes.push(`${originals} 个原技能会移入应用回收站，关联的 Agent 将改用 ${outputs} 个新技能。每个新技能都会复制对应原技能的附属文件。`);
      messages.apply=[`应用所选的 ${plans.length} 项方案？`,
        changes.join('')+'其他文件中引用的路径或名称需另行核对。未勾选的方案需重新分析。请保留审查记录，以便恢复。','确认应用'];
    }
    if(current?.mode==='structure'&&op==='restore'){
      const plans=current.plans.filter(p=>current.applied.includes(p.id));
      const moves=plans.some(p=>p.kind==='suite')?'套件成员将移回原位置。':'';
      const replace=plans.some(p=>p.kind!=='suite')?'新技能将移入回收站，恢复原技能及其共享入口。':'';
      messages.restore=['恢复原技能？',moves+replace+'文件已修改或原位置被占用时，恢复会停止。','确认恢复'];
    }
    const [heading,message,label]=messages[op];
    confirming={op,selected,request,referenceToken:report?.token};
    find('.review-body').inert=true;
    find('header').inert=true;
    find('footer').hidden=true;
    host.insertAdjacentHTML('beforeend',`<div class="review-confirm ${extra?'review-expanded':''}"><h3 tabindex="-1">${heading}</h3><p>${message}</p>${extra}
      <div class="actions">${button('back','返回')}${button('confirm',label,op==='delete'?'error':'primary')}</div></div>`);
    find(extra?'.review-confirm h3':'[data-review=back]').focus();
  }

  function back(){
    find('.review-confirm').remove();
    find('.review-body').inert=false;
    find('header').inert=false;
    find('footer').hidden=false;
    find(`[data-review="${confirming.op}"]`)?.focus();
    confirming=null;
  }

  function resumeSetup(){
    clearTimeout(timer);
    current=baseline=historyPosition=null;
    host.dataset.phase='setup';
    host.replaceChildren(...savedSetup.nodes);
    find('.review-body').scrollTop=savedSetup.scroll;
    find('[data-review=history]').focus({preventScroll:true});
    savedSetup=null;
    if(batchReview())updateMode();
  }
  function escape(){
    if(!canLeave())return;
    if(confirming){back();return}
    if(baseline){find('[data-review=cancelCompare]').click();return}
    if(historyPosition&&current){find('[data-review=history]').click();return}
    if(savedSetup){resumeSetup();return}
    onExit();
  }
  host.oninput=()=>{if(host.dataset.phase==='setup')note('')};
  host.onchange=e=>{
    const id=e.target.dataset.target;
    if(!id){updateSelection();return}
    if(e.target.checked)picked.add(id);else picked.delete(id);
    if(onlyPicked)renderList();
    updateScope();
  };
  host.onclick=async e=>{
    e.stopPropagation();
    const b=e.target.closest('[data-review]');
    if(!b)return;
    const op=b.dataset.review;
    if(op==='close'&&canLeave()){escape();return}
    if(busy)return;
    busy=op;
    note('');
    try{
      switch(op){
        case 'repo':chooseRepo();break;
        case 'new':onNew();break;
        case 'resume':resumeSetup();break;
        case 'agents':manageAgents();break;
        case 'optimize':case 'integrate':case 'split':
          wholeLibrary=false;
          method=op==='optimize'?optimization:op==='integrate'?integration:op;
          updateMode();
          break;
        case 'regular':case 'deep':
        case 'auto':case 'merge':case 'suite':
          if(['auto','merge','suite'].includes(op))integration=op;
          if(['regular','deep'].includes(op))optimization=op;
          method=op;
          updateMode();
          break;
        case 'whole':
          wholeLibrary=true;
          method=purposes[b.dataset.purpose].whole;
          updateMode();
          break;
        case 'custom':
          wholeLibrary=false;
          if(method==='regular')method=optimization;
          updateMode();
          break;
        case 'onlyPicked':case 'clear':case 'pickAll':case 'currentOnly':
          if(op==='onlyPicked'){
            onlyPicked=!onlyPicked;
            find('.review-search').value='';
          }
          if(op==='clear'){picked.clear();onlyPicked=false}
          if(op==='pickAll')for(const s of matches())picked.add(s.id);
          if(op==='currentOnly')for(const id of picked)if(!visible.has(id))picked.delete(id);
          renderList();
          updateScope();
          break;
        case 'create':{
          const mode=modeOf();
          const request=requestForSelection();
          if(batchReview())request.expectedBatches=batches;
          if(mode==='deep'){
            request.cases=editor.selection();
            await confirm('create',request);
            break;
          }
          const created=await send('create',request);
          show(created);
          if(!request.wholeLibrary)onCreated(request.skillIds);
          break;
        }
        case 'addDraft':case 'removeDraft':case 'reloadTemplates':case 'saveTemplate':case 'copyTemplate':case 'editTemplate':
        case 'deleteTemplate':case 'keepTemplate':case 'confirmTemplateDelete':
          await editor.handle(op,b);
          break;
        case 'references':await previewReferences(current);break;
        case 'compare':{
          const record=current;
          const response=await list(page);
          baseline=record;
          showHistory(response);
          break;
        }
        case 'cancelCompare':{
          const record=baseline;
          baseline=null;
          show(record);
          break;
        }
        case 'history':await history();break;
        case 'previous':await history(page-1);break;
        case 'next':await history(page+1);break;
        case 'reselect':
          await refresh();
          if(!active())return;
          onReselect(current.targets.map(t=>t.id),current.targets);
          break;
        case 'open':case 'refresh':{
          const next=await send('get',{id:b.dataset.id||current.id});
          if(!active())return;
          if(op==='open'&&baseline){
            if(!tested(next))throw Error('该记录还没有盲评结果，请选择另一份报告。');
            view('compare','比较验证报告',compareReports(baseline,next,esc),button('cancelCompare','返回原报告')+button('history','重新选择'));
            break;
          }
          if(op==='open')historyPosition={id:b.dataset.id,scroll:find('.review-body').scrollTop};
          const unchanged=op==='refresh'&&next.phase===current.phase;
          show(next);
          if(unchanged)note('已刷新任务状态。');
          break;
        }
        case 'retry':show(await send(op,{id:current.id}));break;
        case 'start':show(await send(op,{id:current.id,selected:selection()}));break;
        case 'apply':case 'restore':case 'cancel':case 'delete':await confirm(op);break;
        case 'back':back();break;
        case 'confirm':{
          const {op,selected,request,referenceToken}=confirming;
          back();
          if(op==='create'){
            show(await send(op,request));
            onCreated(request.skillIds);
            break;
          }
          const response=await send(op,{id:current.id,...(op==='apply'?{selected,referenceToken}:{})});
          if(op==='delete')await history();
          else show(response);
          if(op==='apply'||op==='restore')await refresh();
          break;
        }
      }
    }catch(error){
      if(active()){
        if(op==='create'&&batchReview()){batches=undefined;updateScope();updatePlan()}
        note(error.message+(op==='create'&&batchReview()?' 请重新点击「整库智能分析」核对批次。':''),true);
      }
    }
    finally{busy=false}
  };
  if(targets)setup();
  else{
    view('history','审查记录','<p class="muted">正在读取审查记录…</p>',historyTools);
    busy='history';
    const load=recordId?send('get',{id:recordId}).then(record=>{
      if(active())show(record);
    }):history();
    load.catch(error=>{if(active())note(error.message,true)}).finally(()=>{busy=false});
  }
  return {escape,dispose:()=>clearTimeout(timer)};
}
