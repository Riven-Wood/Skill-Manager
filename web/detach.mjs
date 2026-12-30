const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const choices={
  keep:['保留当前技能','勾选的技能会成为独立副本，此后仓库修改不再同步。未勾选的入口会撤回。'],
  restore:['恢复首次接入前的内容','还原原目录或原链接。接入后新增或共享的技能留在仓库，撤回其加载入口。'],
  unlink:['仅解除共享入口','只撤回本应用建立的入口。此后无法从这些位置调用所列技能，仓库和备份仍保留。']
};
const origins={original:'接入前已有',added:'接入后新增',shared:'仅来自共享仓库',unknown:'首次来源待核对'};
const actions={copy:'复制为独立目录',restore:'还原原目录',link:'还原原链接',unlink:'撤回入口',none:'保持原状'};
const done={copy:'已复制',restore:'已还原目录',link:'已还原链接',unlink:'已撤回'};
const taskNames={classify:'自动分类',structure:'拆分合并分析',deep:'深度验证'};

function row(item,i){
  const selectable=item.action==='copy',blocked=item.error||item.protection;
  const backup=item.before?(item.before.link===null?'首次备份已核验':'原链接目标可用'):
    item.backupError?'首次备份不可用':item.importError?'导入备份不可用':item.importBackup?'仅有导入备份':'无首次备份';
  const changes=item.changes?.length?item.changes.length+' 项变化':item.changes?'与当前相同':'';
  return `<section>
    <label>${selectable?`<input type="checkbox" data-copy="${i}" ${blocked?'disabled':'checked'}>`:''}
      <strong>${esc(item.name)}</strong><span>${origins[item.origin]}${item.shared&&item.origin!=='shared'?' · 当前共享':''}</span>
      <b data-effect>${item.error?'存在冲突':item.protection?(selectable?actions.unlink:'暂停还原'):actions[item.action]}</b></label>
    <p class="mono">${esc(item.path)}</p>
    ${blocked?`<p class="${item.error?'error':'notice'}">${esc(blocked)}</p>`:''}
    <details><summary>${esc(item.repo||'当前无入口')} · ${backup}${changes?' · '+changes:''}</summary>
      <p>当前指向 <span class="mono">${esc(item.current||'无')}</span></p>
      ${item.target&&item.current!==item.target?`<p>预期指向 <span class="mono">${esc(item.target)}</span></p>`:''}
      ${item.backup?`<p>首次备份 · ${esc(item.originalName)} <span class="mono">${esc(item.backup)}</span></p>`:''}
      ${item.importBackup&&item.importBackup!==item.backup?`<p>导入备份记录 <span class="mono">${esc(item.importBackup)}</span></p>`:''}
      ${item.importError?`<p class="error">${esc(item.importError)}</p>`:''}
      ${item.backupError?`<p class="error">${esc(item.backupError)}</p>`:''}
      ${item.before?.link?`<p>原链接指向 <span class="mono">${esc(item.before.link)}</span>。还原后将读取目标的现有内容。</p>`:''}
      ${item.changes?.length?`<ul>${item.changes.map(c=>'<li>'+esc(c)+'</li>').join('')}</ul>`:''}
    </details>
  </section>`;
}

function report(plan){
  return `<p>${choices[plan.mode][1]}</p>
    <h3>加载目录 · ${plan.roots.length}</h3>
    ${plan.roots.map(r=>`<p class="mono">${esc(r.dir)}</p>
      <small>${r.time?'首次接入于 '+new Date(r.time).toLocaleString():'首次接入时间未知'} · ${r.peers.length?'共用此位置的 Agent 有 '+esc(r.peers.join('、')):'无其他 Agent 共用'}</small>
      ${r.error?`<p class="error">${esc(r.error)}</p>`:''}`).join('')}
    ${plan.tasks.length?`<details><summary>将停止 ${plan.tasks.length} 项后台任务</summary>
      ${plan.tasks.map(t=>`<p>${taskNames[t.type]||'常规审查'} · ${t.status==='running'?'运行中':'排队中'} · ${esc(t.id)}</p>`).join('')}</details>`:
      '<p class="muted">当前没有需要停止的后台任务。</p>'}
    <h3>技能与目标位置 · ${plan.items.length}</h3>
    ${plan.items.map(row).join('')||'<p>无需更改加载目录。</p>'}`;
}

export function openDetach(agentId,{state,action,refresh,reveal}){
  const dialog=document.createElement('dialog');
  const name=state.agents.find(a=>a.id===agentId)?.name||agentId;
  dialog.id='detach-dialog';
  dialog.setAttribute('aria-labelledby','detach-title');
  dialog.innerHTML=`<h2 id="detach-title">停止管理 · ${esc(name)}</h2>
    <div class="detach-modes" role="radiogroup" aria-label="退出方式">
      ${Object.entries(choices).map(([mode,[label]])=>`<label><input type="radio" name="detach-mode" value="${mode}" ${mode==='keep'?'checked':''}>${label}</label>`).join('')}
    </div>
    <main></main>
    <p role="alert" class="error"></p>
    <footer><span role="status"></span><button id="detach-refresh">重新预览</button>
      <button id="detach-close">取消</button><button class="primary" id="detach-apply" disabled>确认停止管理</button>
    </footer>`;
  document.body.append(dialog);
  const find=s=>dialog.querySelector(s);
  const main=find('main'),status=find('[role=status]'),error=find('[role=alert]');
  const confirm=find('#detach-apply'),cancel=find('#detach-close'),retry=find('#detach-refresh');
  const modes=find('.detach-modes');
  let plan,loading=0,committing=false;
  const boxes=()=>[...main.querySelectorAll('input[data-copy]')];
  const selected=()=>boxes().filter(c=>c.checked).map(c=>plan.items[c.dataset.copy].path);
  function update(){
    if(!plan)return;
    const conflict=plan.roots.some(r=>r.error)||plan.items.some(i=>i.error||i.protection&&i.action!=='copy');
    const copy=selected().length,total=boxes().length;
    const remove=plan.items.filter(i=>i.action==='unlink').length+total-copy;
    const restore=plan.items.filter(i=>['restore','link'].includes(i.action)).length;
    status.textContent=conflict?'存在冲突，未更改目录':total&&!copy?'请选择要保留的技能或仅解除共享入口':
      [copy&&'复制 '+copy+' 项',restore&&'还原 '+restore+' 项',remove&&'撤回 '+remove+' 项'].filter(Boolean).join(' · ')||'仅解除绑定';
    confirm.disabled=!!(conflict||total&&!copy);
  }
  async function preview(){
    const attempt=++loading;
    plan=null;
    confirm.disabled=true;
    error.textContent='';
    status.textContent='正在核验文件与备份…';
    main.replaceChildren();
    try{
      const result=await action('previewDetach',{agentId,mode:find('input:checked').value});
      if(attempt!==loading||!dialog.open)return;
      plan=result;
      main.innerHTML=report(plan);
      main.scrollTop=0;
      update();
    }catch(e){
      if(attempt!==loading)return;
      status.textContent='未完成预览';
      error.textContent=e.message;
    }
  }
  async function apply(){
    if(!plan||committing||confirm.disabled)return;
    const request={agentId,mode:plan.mode,previewId:plan.previewId};
    if(plan.mode==='keep')request.paths=selected();
    committing=true;
    for(const el of dialog.querySelectorAll('button,input'))el.disabled=true;
    status.textContent='正在核验并处理入口…';
    error.textContent='';
    let result;
    try{result=await action('detachAgent',request)}
    catch(e){
      plan=null;
      status.textContent='请核对后重新预览';
      error.textContent=e.message;
      for(const el of modes.querySelectorAll('input'))el.disabled=false;
      retry.disabled=false;
      return;
    }finally{committing=false;cancel.disabled=false}
    find('h2').textContent='已停止管理 · '+name;
    modes.remove();
    retry.remove();
    confirm.remove();
    cancel.textContent='完成';
    status.textContent='共处理 '+result.results.length+' 个位置';
    main.innerHTML=`<p>仓库与备份已保留，其他 Agent 的关联保持不变。</p>
      ${result.roots.map((dir,i)=>`<p><button data-dir="${i}">在访达中查看</button> <span class="mono">${esc(dir)}</span></p>`).join('')}
      ${result.results.map(item=>`<section><strong>${done[item.action]} · ${esc(item.name)}</strong><p class="mono">${esc(item.path)}</p></section>`).join('')}`;
    main.scrollTop=0;
    cancel.focus();
    for(const button of main.querySelectorAll('[data-dir]'))button.onclick=async()=>{
      try{await reveal(result.roots[button.dataset.dir])}catch(e){error.textContent=e.message}
    };
    try{await refresh()}catch(e){error.textContent='已停止管理，主窗口刷新失败。'+e.message}
  }
  modes.onchange=preview;
  main.onchange=e=>{
    const box=e.target;
    if(!plan||!box.matches('[data-copy]'))return;
    box.closest('section').querySelector('[data-effect]').textContent=box.checked?actions.copy:actions.unlink;
    update();
  };
  retry.onclick=preview;
  confirm.onclick=apply;
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(committing)e.preventDefault()};
  dialog.onclose=()=>dialog.remove();
  dialog.onkeydown=dialog.onclick=e=>e.stopPropagation();
  dialog.showModal();
  preview();
}
