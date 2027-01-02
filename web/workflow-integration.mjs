function moduleList(modules,esc,preview=false){
  return modules.map((m,i)=>`<details class="wi-module">
    <summary>${preview?'查看正文':'第 '+(i+1)+' 步　'+esc(m.title)} · ${m.assets} 个附属文件</summary>
    <pre class="flow-manual">${esc(m.document)}</pre>
  </details>`).join('');
}

export function packageDetails(result,record,esc){
  return `<div class="wi-extra"><h3>专用子技能</h3>${moduleList(result.modules,esc)}
    <h3>整合说明</h3><p>${esc(record.summary)}</p>
    <h3>完整性复核</h3><p>${esc(record.review.summary)}</p>
    <small>来源　${record.sources.map(s=>esc(s.name)).join('、')}</small></div>`;
}

export function openIntegration({host,restoreEditor,draft,skills,action,esc,adopt,saved}){
  const panel=document.createElement('section');
  panel.className='flow-panel wi-panel';
  panel.setAttribute('aria-labelledby','wi-title');
  host.replaceChildren(panel);
  const selected=draft.steps.map(step=>skills.find(s=>s.id===step.skillId));
  const label=s=>s?.displayName?.trim()||s?.name||'已移除的技能';
  const unavailable=selected.findIndex(s=>!s||s.reason);
  const readonly=selected.find(s=>s.readOnly);
  const call=request=>action('integrateWorkflow',[request]);
  let requestId,phase='choose',mode=readonly?'shallow':'deep';
  const find=s=>panel.querySelector(s);
  const button=(op,text,cls='')=>`<button type="button" class="${cls}" data-wi="${op}">${text}</button>`;
  function render(title,body,tools){
    panel.innerHTML=`<form><header><h2 id="wi-title">${title}</h2></header>
      <section class="flow-body">${body}</section>
      <div class="flow-note error" role="alert" hidden></div><footer>${tools}</footer></form>`;
    find('form').onsubmit=e=>e.preventDefault();
    find('footer button')?.focus({preventScroll:true});
  }
  function error(text){
    const note=find('[role=alert]');
    note.textContent=text;
    note.hidden=false;
  }
  function choose(){
    phase='choose';
    render('用 Codex 整合',`<div class="wi-goal">${esc(draft.goal)}</div>
      <details class="wi-sources"><summary>核对所选的 ${selected.length} 个技能</summary>
      <ol>${selected.map(s=>`<li>${esc(label(s))}</li>`).join('')}</ol></details>
      <div class="wi-modes">
        <label><input type="radio" name="mode" value="shallow" ${mode==='shallow'?'checked':''}>
          <span><strong>浅度整合</strong><small>调用 1 次</small>
          <span>编排顺序和条件，引用原技能。采用后仍可手动修改。</span></span></label>
        <label><input type="radio" name="mode" value="deep" ${mode==='deep'?'checked':''} ${readonly?'disabled':''}>
          <span><strong>深度整合</strong><small>最多 2 次</small>
          <span>拆分或合并职责，重写专用子技能。复核通过后另存为独立包。</span></span></label>
      </div>
      ${readonly?`<p class="notice">「${esc(label(readonly))}」为只读技能。深度整合仅支持受管技能。</p>`:''}
      <p class="muted">提交后，Codex 会收到工作流名称、目标、步骤说明和所选技能的完整正文。深度复核还会提交新稿。使用已登录账号的额度，附属文件内容留在本机。</p>`,
      button('close','返回编辑','subtle')+button('start','确认调用 Codex','primary'));
    if(unavailable>=0){
      error('第 '+(unavailable+1)+' 步'+(selected[unavailable]?.reason||'已不可用')+'，请先更换技能。');
      find('[data-wi=start]').disabled=true;
    }
  }
  function proposal({plan,preview,review}){
    phase='review';
    const deep=mode==='deep';
    const sourceName=id=>label(selected.find(s=>s.id===id));
    const warnings=(heading,items)=>items?.length?`<h3>${heading}</h3><ul>${items.map(s=>`<li>${esc(s)}</li>`).join('')}</ul>`:'';
    const stepList=plan.steps.map((s,i)=>`<li><h3>${i+1}. ${esc(s.title)}</h3><p>${esc(s.purpose)}</p>
       <small>执行条件　${esc(s.condition||'必做')}</small>
       <small>来源　${s.sourceIds.map(id=>esc(sourceName(id))).join('、')}</small>
       ${deep?moduleList([preview.modules[i]],esc,true):''}</li>`).join('');
    render(deep?'深度整合方案':'浅度整合方案',`<div class="wi-result">
      ${deep?`<label>独立包名称<input name="packageName" maxlength="60" value="${esc(plan.name)}"></label>`:`<h3>${esc(plan.name)}</h3>`}
      <p>${esc(plan.goal)}</p><p class="muted">${esc(plan.summary)}</p>
      ${review?`<div class="wi-audit"><strong class="${review.passed?'healthy':'error'}">完整性复核${review.passed?'通过':'未通过'}</strong>
        <p>${esc(review.summary)}</p>${warnings('需要修正',review.issues)}</div>`:''}
      ${warnings('冲突与处理',plan.conflicts)}${warnings('能力缺口',plan.gaps)}
      <ol class="wi-plan">${stepList}</ol>
      ${deep?`<details class="wi-module"><summary>查看总手册</summary><pre class="flow-manual">${esc(preview.manual)}</pre></details>
      <small>请核对专业要求和限制。每个子技能会复制对应来源的附属文件。原技能保持不变。</small>`:''}</div>`,
      button('close','返回原稿','subtle')+button('accept',deep?'保存独立包':'采用并编辑','primary'));
    if(deep){
      const manual=find('.wi-result > details pre');
      find('[name=packageName]').oninput=e=>{
        manual.textContent=preview.manual.replace(/^name: .*$/m,()=> 'name: '+JSON.stringify(e.target.value.trim()));
      };
    }
    if(deep&&!review.passed)find('[data-wi=accept]').disabled=true;
  }
  async function start(){
    mode=find('[name=mode]:checked').value;
    requestId=crypto.randomUUID();
    phase='running';
    render(mode==='deep'?'正在生成并复核子技能':'正在编排工作流',
      '<p role="status">Codex 正在分析所选技能。整合期间不会改动原技能或已保存的工作流。</p>',
      button('close','取消整合'));
    try{
      const result=await call({op:'start',mode,requestId,draft,confirmed:true});
      if(phase==='running')proposal(result);
    }catch(e){
      if(phase!=='running')return;
      choose();
      error(e.message);
    }
  }
  async function close(){
    if(phase==='saving'||phase==='closing')return;
    const prior=phase;
    phase='closing';
    try{
      if(requestId)await call({op:'cancel',requestId});
      restoreEditor();
    }catch(e){phase=prior;error('未能取消，请重试。'+e.message)}
  }
  async function accept(){
    phase='saving';
    find('form').inert=true;
    try{
      const name=find('[name=packageName]')?.value;
      const result=await call({op:'accept',requestId,name});
      restoreEditor();
      if(mode==='deep')await saved(result);
      else adopt(result);
    }catch(e){
      phase='review';
      find('form').inert=false;
      error(e.message);
    }
  }
  panel.onclick=e=>{
    const op=e.target.closest('[data-wi]')?.dataset.wi;
    if(op==='close')void close();
    if(op==='start'&&phase==='choose')void start();
    if(op==='accept'&&phase==='review')void accept();
  };
  choose();
  return {
    escape:()=>void close(),
    warn(){
      if(phase==='saving'||phase==='closing')error('请等待当前操作完成。');
      else if(phase==='running')error('请先取消整合或等待生成完成。');
      else error(phase==='choose'?'请先返回编辑，再切换页面。':'请先处理整合方案或返回原稿，再切换页面。');
    }
  };
}
