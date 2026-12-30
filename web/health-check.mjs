const groups={impact:'影响使用',organize:'建议整理',info:'仅供提示'};
const guidance={
  unreadable:{group:'impact',label:'无法读取',impact:'部分文件未能读取，技能可能无法加载或完成体检。',action:'点击「打开文件夹」，核对文件是否还在、是否允许读取。'},
  format:{group:'impact',label:'正文格式错误',impact:'管理器无法正确识别技能说明。',action:'展开查看原因，修正 SKILL.md 后重新扫描。'},
  missing:{group:'impact',label:'缺少引用文件',impact:'展开技能核对原文。有同名文件时可预览替换。',action:'仅在确认技能需要该文件时补齐或修改路径。'},
  entry:{group:'impact',label:'共享入口异常',impact:'应用可能找不到技能或读到其他版本。',action:'先核对入口和目标位置。有「预览修复」时，可查看确认后会改动哪些文件。'},
  reserved:{group:'impact',label:'保留目录名',impact:'文件夹使用了保留名称，扫描时无法正常导入。',action:'核对文件夹用途，确属技能目录时改名后重新扫描。'},
  duplicate:{group:'organize',label:'完全重复',impact:'这些技能的文件相同，分别修改可能导致版本不一致。',action:'保留需要的版本。移入回收站前可核对会停止使用该技能的应用。'},
  name:{group:'organize',label:'技能同名',impact:'调用时容易混淆，同名技能的内容可能不同。',action:'可设置不同的显示名称，原始名称和调用方式保持不变。'},
  directory:{group:'organize',label:'目录冲突',impact:'同名文件夹只在共用加载位置时可能冲突。',action:'核对各自的路径和用途。已分开使用的可以保留，不要直接改动共享目录名。'},
  legacy:{group:'info',label:'兼容格式',impact:'管理器可以读取这份说明。',action:'如果名称和用途显示正确，可以保留原格式。'},
  uncertain:{group:'info',label:'路径待核对',impact:'请先核对每条引用的用途。示例、输出文件和项目配置通常无需补到技能目录。',action:'确实写错时可直接修改引用。'}
};
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');

export function mergeChecks(report,partial) {
  const updated=new Map(partial.items.map(item=>[item.replaced||item.id,item]));
  const retained=report.issues.filter(issue=>!issue.comparison&&!issue.ids.some(id=>updated.has(id)));
  return {...report,items:report.items.map(item=>updated.get(item.id)||item),issues:[...retained,...partial.issues]};
}

export function openChecks({state,repoId,skillIds,action,toast,reveal,openSkill,repair,copy,edit,rename,refresh}) {
  const dialog=document.createElement('dialog');
  dialog.className='health-check';
  dialog.setAttribute('aria-labelledby','check-title');
  const selected=skillIds?.length?[...new Set(skillIds)]:[];
  const initial=selected.length?'selected':repoId||'unified';
  const repos=state.repos.map(repo=>`<option value="${esc(repo.id)}">${esc(repo.name)}</option>`).join('');
  const icon=name=>`<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  dialog.innerHTML=`<header>
    <h2 id="check-title">${icon('health')}技能库体检</h2>
    <select id="check-scope" aria-label="体检范围">
      ${selected.length?'<option value="selected">已勾选的 '+selected.length+' 项</option>':''}
      ${state.unifiedRepoIds?.length?'<option value="unified">统一管理的仓库</option>':''}${repos}
    </select>
    <button data-health="run">${icon('refresh')}重新体检</button>
    <button class="primary" data-health="batch" aria-haspopup="dialog" disabled>一键修复</button>
    <button data-health="close" aria-label="关闭" class="icon-button subtle">${icon('close')}</button>
  </header>
  <div class="check-layout">
    <nav class="check-tabs" aria-label="体检项目" hidden></nav>
    <div class="check-results">
      <div class="batch-outcome" role="status" hidden></div>
      <div class="check-status" role="status"></div>
      <div class="check-list"></div>
    </div>
  </div>`;
  const find=selector=>dialog.querySelector(selector);
  const scope=find('select'), list=find('.check-list'), status=find('.check-status'), tabs=find('.check-tabs');
  scope.value=initial;
  if(!scope.value)scope.selectedIndex=0;
  let report,byId,buckets,tab,lastBatch,busy=false,repairing=false;
  const batchButton=find('[data-health=batch]'),outcome=find('.batch-outcome');
  const personal=new Map(state.skills.map(s=>[s.id,s.displayName?.trim()]));
  const title=item=>personal.get(item.id)||item.name;
  const location=item=>report.repoIds.length>1?item.repository+' / '+item.category:item.category;

  // Group repeated references for a skill but keep each comparison set intact.
  function indexReport(){
    byId=new Map(report.items.map(i=>[i.id,i]));
    buckets=new Map();
    report.issues.forEach((issue,index)=>{
      const kind=issue.kind==='directory'&&!issue.comparison?'reserved':issue.kind;
      if(!buckets.has(kind))buckets.set(kind,new Map());
      const rows=buckets.get(kind), key=issue.comparison?index:issue.ids[0];
      if(!rows.has(key))rows.set(key,[]);
      rows.get(key).push(index);
    });
  }
  function renderNav(){
    if(tab!=='items'&&!buckets.has(tab))tab=Object.keys(guidance).find(k=>buckets.has(k));
    const menu=Object.entries(groups).map(([group,label])=>{
      const kinds=Object.keys(guidance).filter(k=>guidance[k].group===group&&buckets.has(k));
      return kinds.length?`<section data-section="${group}"><h3>${label}</h3>
        ${kinds.map(k=>`<button data-kind="${k}">${guidance[k].label}<span>${buckets.get(k).size}</span></button>`).join('')}
      </section>`:'';
    }).join('');
    tabs.innerHTML=`<button data-health="items">${icon('grid')}全部项目<span>${report.items.length}</span></button>
      ${menu}<small>本机体检，不调用模型<br>确认修复后才改动文件</small>`;
    tabs.hidden=false;
  }
  function actions(item){
    const id=esc(item.id),editable=!item.readOnly&&item.version;
    return `<div class="check-file">
      <span>${esc(item.name)} · ${esc(location(item))}</span>
      ${editable&&tab==='name'?`<button data-alias="${id}">设置显示名称</button>`:''}
      ${editable&&tab==='duplicate'?`<button data-remove-copy="${id}">移入回收站…</button>`:''}
      ${editable&&tab==='format'?`<button data-correct="${id}">修正格式</button>`:''}
      ${item.exception?'':`<button data-detail="${id}" class="subtle">详情</button>`}
      <button data-location="${id}" class="subtle">打开文件夹</button>
      <div class="mono">${esc(item.path)}</div>
      ${item.readOnly?`<small>${item.exception?'此位置尚未成功导入。请在原目录修正后重新扫描。':'此技能为只读。请在来源应用中更新或重新安装。'}</small>`:''}
    </div>`;
  }
  function referencePlan(item,index){
    const issue=report.issues[index],options=issue.candidates||[],editable=!item.readOnly&&item.version;
    const missing=issue.kind==='missing';
    const advice=missing?(options.length?'找到同名文件。请核对用途，选择正确的路径。':
      '未找到可直接替换的路径。若此文件随技能提供，请从原始安装包补回，或改为现有文件的路径。'):issue.reason;
    return `<div class="check-reference">
      <div class="check-ref"><span>第 ${issue.line} 行</span><code>${esc(issue.reference)}</code>
        ${editable?`<button data-change-ref="${index}">修改引用</button>`:''}</div>
      <div class="check-source">${esc(issue.snippet)}</div>
      <div>${esc(advice)}</div>
      ${options.length?`<div class="check-ref">
        ${options.length===1?`<code>${esc(options[0])}</code>`:`<select aria-label="选择第 ${issue.line} 行的替换路径"><option value="">请选择同名文件（${options.length} 个）</option>${options.map((v,n)=>`<option value="${n}">${esc(v)}</option>`).join('')}</select>`}
        ${editable?`<button data-change-ref="${index}" data-option="0" ${options.length>1?'disabled':''}>预览替换</button>`:''}
      </div>`:''}
      ${missing&&!options.length?`<button class="subtle" data-copy-ref="${index}">复制应放位置</button>`:''}
    </div>`;
  }
  function evidence(indices,items){
    const issues=(indices||[]).map(i=>report.issues[i]);
    const reasons=new Set(issues.filter(i=>!i.reference).map(i=>i.reason));
    const paths=new Set(issues.filter(i=>!i.reference&&i.path&&i.path!==items[0].path).map(i=>i.path));
    const first=items[0];
    return `<div class="check-evidence">
      ${[...reasons].map(r=>`<div>${esc(r)}</div>`).join('')}
      ${issues[0]?.proposedHeader&&!first.readOnly?`<button data-header="${indices[0]}">预览标准格式</button>`:''}
      ${[...paths].map(p=>`<div class="mono">${esc(p)}</div>`).join('')}
      ${items.map(actions).join('')}
      ${(indices||[]).filter(i=>report.issues[i].reference).map(i=>referencePlan(first,i)).join('')}
    </div>`;
  }
  function row(items,indices){
    const first=items[0],issues=indices?.map(i=>report.issues[i])||[];
    const comparison=items.length>1;
    const names=[...new Set(items.map(title))].join('、');
    const subtitle=comparison?items.map(location).join('、'):location(first);
    const count=comparison?items.length+' 项':issues.length?issues.length+' 条':'';
    const recheck=indices?`data-issue="${indices[0]}"`:`data-recheck="${esc(first.id)}"`;
    return `<article class="check-item">
      <details>
        <summary><span class="check-name"><strong title="${esc(names)}">${esc(names)}</strong>
          <small title="${esc(subtitle)}">${esc(subtitle)}</small></span><span class="check-count">${count}</span></summary>
        <div data-evidence="${indices?indices.join(','):''}" data-item="${esc(first.id)}"></div>
      </details>
      <div class="check-actions">
        ${issues.some(i=>i.repair)?`<button data-repair="${esc(first.id)}">预览修复</button>`:
          indices?`<button class="check-solve" data-solve aria-expanded="false">${issues.some(i=>i.candidates?.length)&&!first.readOnly?'可替换':'处理'}</button>`:''}
        <button ${recheck} class="subtle" aria-label="复查 ${esc(names)}" title="复查此项">${icon('refresh')}</button>
      </div>
    </article>`;
  }
  function render(position=0){
    for(const b of tabs.querySelectorAll('button'))b.setAttribute('aria-pressed',(b.dataset.kind||b.dataset.health)===tab);
    if(!report.items.length){list.innerHTML='<p>当前范围没有可体检的项目。</p>';return}
    if(!tab){list.innerHTML='<p class="healthy">本次体检未发现本地文件或共享入口问题。</p>';return}
    const all=tab==='items',rows=all?report.items:[...buckets.get(tab).values()];
    const info=guidance[tab];
    let count=rows.length+' 项';
    if(!all){
      if(report.issues[rows[0][0]].comparison)count=rows.length+' 组';
      else{
        const total=rows.reduce((n,row)=>n+row.length,0);
        if(total>rows.length)count+=' · '+total+' 条记录';
      }
    }
    list.innerHTML=`<div class="check-intro">
      <h3>${all?'全部项目':info.label}<span>${count}</span></h3>
      <p>${all?'展开查看文件位置，或打开技能详情。':info.impact+info.action}</p>
    </div>
    <div class="check-rows" tabindex="0">${rows.map(r=>all?row([r]):row(report.issues[r[0]].ids.map(id=>byId.get(id)),r)).join('')}</div>`;
    find('.check-rows').scrollTop=position;
  }
  list.addEventListener('toggle',event=>{
    const row=event.target;
    if(!row.matches('details')||!row.isConnected)return;
    const solve=row.parentElement.querySelector('[data-solve]');
    if(solve){
      solve.dataset.label??=solve.textContent;
      solve.textContent=row.open?'收起':solve.dataset.label;
      solve.setAttribute('aria-expanded',row.open);
    }
    if(!row.open)return;
    const panel=row.querySelector('[data-evidence]');
    if(!panel.firstChild){
      const indices=panel.dataset.evidence?panel.dataset.evidence.split(',').map(Number):[];
      const items=indices.length?report.issues[indices[0]].ids.map(id=>byId.get(id)):[byId.get(panel.dataset.item)];
      panel.innerHTML=evidence(indices,items);
    }
    const viewport=find('.check-rows');
    const space=viewport.getBoundingClientRect().bottom-row.getBoundingClientRect().top;
    const needed=Math.min(viewport.clientHeight,row.offsetHeight+8);
    if(space<needed)viewport.scrollTop+=needed-space;
  },true);
  async function run(ids){
    const position=ids?find('.check-rows').scrollTop:0, previous=tab;
    const request=scope.value==='selected'?{skillIds:selected}:{repoId:scope.value};
    if(ids){
      request.skillIds=ids;
      delete request.repoId;
      const skip=new Set(ids);
      request.compareWith=report.items.filter(i=>!skip.has(i.id)&&!i.exception).map(({id,name,slug,signature,parsed})=>({id,name,slug,signature,parsed}));
    }else{
      report=null;
      list.replaceChildren();
      tabs.hidden=true;
    }
    busy=true;
    batchButton.disabled=true;
    const undo=find('[data-health=undo]');
    if(undo)undo.disabled=true;
    scope.disabled=find('[data-health=run]').disabled=true;
    list.inert=true;
    status.classList.remove('error');
    status.textContent=ids?'正在复查相关项目…':'正在本地检查正文、引用、共享入口和目录…';
    try{
      const next=await action('checkSkills',request);
      if(!dialog.open)return;
      report=ids?mergeChecks(report,next):next;
      if(!ids&&next.lastBatch&&next.lastBatch.batchId!==lastBatch?.batchId){
        lastBatch={...next.lastBatch,range:scope.selectedOptions[0].textContent};
        outcome.hidden=false;
        outcome.innerHTML=`<span>最近一次修复 · ${new Date(lastBatch.time).toLocaleString('zh-CN')} · ${lastBatch.count} 个技能</span><button data-health="undo">撤销本次修复</button>`;
      }else if(!ids&&!next.lastBatch&&lastBatch){
        lastBatch=null;
        outcome.hidden=true;
        outcome.replaceChildren();
      }
      indexReport();
      renderNav();
      render(previous===tab?position:0);
      status.textContent=ids?'已复查 '+next.items.length+' 项，其余项目保留上次结果。':'';
      if(ids){list.inert=false;find('.check-rows')?.focus({preventScroll:true})}
    }catch(error){status.textContent='体检未完成。'+error.message;status.classList.add('error')}
    finally{
      busy=false;
      batchButton.disabled=!report?.items.length;
      if(undo)undo.disabled=false;
      scope.disabled=find('[data-health=run]').disabled=false;
      list.inert=false;
    }
  }
  function openBatch(undo){
    const panel=document.createElement('dialog');
    panel.className='batch-confirm';
    panel.setAttribute('aria-labelledby','batch-title');
    const range=undo?lastBatch.range:scope.selectedOptions[0].textContent;
    const skillIds=undo?null:report.items.map(item=>item.id);
    panel.innerHTML=`<h2 id="batch-title">${undo?'撤销本次修复？':'一键修复'}</h2>
      <div class="batch-body"></div><div role="alert" class="error"></div>
      <footer><button data-batch="cancel" autofocus>取消</button>
        <button data-batch="${undo?'undo':'apply'}" class="primary" disabled>${undo?'确认撤销':'备份并修复'}</button></footer>`;
    const body=panel.querySelector('.batch-body'),alert=panel.querySelector('[role=alert]');
    const submit=panel.querySelector('.primary'),cancel=panel.querySelector('[data-batch=cancel]');
    let token,writing=false;
    function failure(error){
      alert.textContent=error.message;
      submit.disabled=false;
      cancel.disabled=false;
      if(!undo){
        submit.dataset.batch='retry';
        submit.textContent='重新预览';
      }
    }
    async function preview(){
      submit.disabled=true;
      submit.dataset.batch='apply';
      submit.textContent='备份并修复';
      alert.textContent='';
      body.innerHTML='<p role="status">正在核对可修复的项目…</p>';
      try{
        const plan=await action('healthRepair',{op:'preview',skillIds});
        if(!panel.open)return;
        token=plan.token;
        const edits=plan.changes.flatMap(item=>item.edits);
        const total=edits.length,headers=edits.filter(edit=>edit.kind==='header').length;
        const summary=[headers&&`规范 ${headers} 处文件头`,total-headers&&`更新 ${total-headers} 处引用路径`].filter(Boolean).join('，');
        body.innerHTML=`<p>${esc(range)} · 包括本次体检范围内的所有问题类型</p>
          ${total?`<h3>将修复 ${plan.changes.length} 个技能，共 ${total} 处</h3>
            <p>${summary}。可展开查看每项改动。确认后先备份原文，修复后自动复查，可整批撤销。</p>`:
            '<h3>没有可一键修复的项目</h3><p>未改动文件。请返回体检结果查看单项处理建议。</p>'}
          ${plan.skipped.length?`<details class="batch-skipped" ${total?'':'open'}><summary>跳过 ${plan.skipped.reduce((n,item)=>n+item.count,0)} 条记录，查看原因</summary>
            ${plan.skipped.map(item=>`<div>${esc(item.reason)}<b>${esc(item.count)}</b></div>`).join('')}</details>`:''}
          ${plan.changes.map(item=>`<details><summary><strong>${esc(item.name)}</strong> · ${item.edits.length} 处</summary>
            <small class="mono">${esc(item.repository)} · ${esc(item.path)}</small>
            ${item.edits.map(edit=>`<section><strong>${edit.kind==='header'?'文件头':'引用路径'} · 第 ${esc(edit.line)} 行</strong>
              <div><span>原文</span><code>${esc(edit.before||'（无）')}</code></div>
              <div><span>改为</span><code>${esc(edit.after)}</code></div></section>`).join('')}</details>`).join('')}`;
        submit.disabled=!total;
      }catch(error){failure(error)}
    }
    panel.oncancel=e=>{if(writing)e.preventDefault()};
    panel.onclose=()=>panel.remove();
    panel.onclick=async e=>{
      e.stopPropagation();
      const op=e.target.closest('button')?.dataset.batch;
      if(!op||writing)return;
      if(op==='cancel')return panel.close();
      if(op==='retry')return preview();
      if(submit.disabled)return;
      writing=submit.disabled=cancel.disabled=true;
      alert.textContent='';
      submit.textContent=undo?'正在撤销…':'正在备份并修复…';
      let result;
      try{
        result=await action('healthRepair',undo?{op:'undo',batchId:lastBatch.batchId}:{op:'apply',skillIds,token});
      }catch(error){
        writing=false;
        if(undo)submit.textContent='再次撤销';
        failure(error);
        return;
      }
      panel.close();
      lastBatch=undo?null:{...result,range};
      outcome.hidden=false;
      outcome.innerHTML=undo?`已撤销修复，恢复了 ${result.count} 个技能。`:
        `<span>已备份并修复 ${result.count} 个技能，共 ${result.edits} 处。</span><button data-health="undo">撤销本次修复</button>`;
      await run();
      try{await refresh()}catch(error){toast('主窗口刷新失败。'+error.message)}
    };
    dialog.append(panel);
    panel.showModal();
    if(undo){
      body.innerHTML=`<p>将恢复「${esc(range)}」这次修复前的 ${lastBatch.count} 个技能正文。如果文件已有新改动，撤销将停止。</p>`;
      submit.disabled=false;
    }else preview();
  }
  async function correct(item,issue,option){
    const replacement=issue?.candidates?.[option];
    if(replacement){
      const latest=await action('checkSkills',{skillIds:[item.id]});
      if(!latest.issues.some(i=>i.line===issue.line&&i.reference===issue.reference&&i.candidates?.includes(replacement)))
        throw Error('引用或候选文件已经变化，请复查后重新选择。');
    }
    await edit(item,body=>{
      if(issue?.proposedHeader){
        const {before,after}=issue.proposedHeader;
        const start=body.startsWith('\uFEFF')?1:0;
        const original=before.replace(/\r\n?/g,'\n');
        if(!body.startsWith(original,start))throw Error('文件头已变化，请复查。');
        return {start,end:start+original.length,replacement:after.replace(/\r\n?/g,'\n'),
          message:before?'预览已为含冒号的字段加上引号，正文内容保留。':'预览已根据标题和首段补上名称与说明，原文保留。'};
      }
      if(!issue)return {start:0,end:0,message:'请按体检提示修正文件头，保留技能名称与用途说明。'};
      const lines=body.split('\n'),line=lines[issue.line-1],ref=issue.reference;
      const offset=line?.indexOf(ref)??-1;
      if(offset<0)throw Error('未找到该处引用，请复查。');
      const start=lines.slice(0,issue.line-1).join('\n').length+(issue.line>1?1:0)+offset;
      const ambiguous=line.lastIndexOf(ref)!==offset;
      return {start,end:start+ref.length,replacement:ambiguous?undefined:replacement,
        message:`第 ${issue.line} 行 · `+(ambiguous?'同一行多次出现该内容，请手动核对修改。':
          replacement?`将「${ref}」替换为「${replacement}」，请核对文件用途。`:'已选中对应引用，请核对后修改。')};
    },()=>{if(dialog.open)run([item.id])});
  }
  scope.onchange=e=>{e.stopPropagation();tab=null;lastBatch=null;outcome.hidden=true;outcome.replaceChildren();run()};
  list.onchange=e=>{
    const preview=e.target.closest('.check-ref')?.querySelector('[data-option]');
    if(preview){preview.disabled=!e.target.value;preview.dataset.option=e.target.value}
  };
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onclick=async e=>{
    e.stopPropagation();
    const button=e.target.closest('button');
    if(!button)return;
    const d=button.dataset;
    if(d.health==='close')return dialog.close();
    if(busy)return;
    try{
      if(d.health==='run')return run();
      if(d.health==='batch'||d.health==='undo')return openBatch(d.health==='undo');
      if(d.health||d.kind){tab=d.health||d.kind;render();return}
      if(d.issue!==undefined)return run(report.issues[Number(d.issue)].ids);
      if(d.recheck)return run([d.recheck]);
      if(d.solve!==undefined){
        const details=button.closest('article').querySelector('details');
        details.open=!details.open;
        return;
      }
      if(d.changeRef!==undefined||d.header!==undefined||d.correct){
        const issue=report.issues[d.changeRef??d.header];
        const item=byId.get(d.correct||issue.ids[0]);
        status.textContent='';
        busy=true;
        try{await correct(item,issue,d.option)}finally{busy=false}
        return;
      }
      if(d.copyRef!==undefined){
        const issue=report.issues[d.copyRef],item=byId.get(issue.ids[0]);
        const path=decodeURIComponent(issue.reference.split('#')[0]);
        await copy(item.path+'/'+path);
        button.textContent='已复制位置';
        return;
      }
      if(d.alias){dialog.close();return rename(d.alias)}
      if(d.removeCopy){
        const group=report.issues.find(i=>i.kind==='duplicate'&&i.ids.includes(d.removeCopy));
        const latest=await action('checkSkills',{skillIds:group.ids});
        if(!latest.issues.some(i=>i.kind==='duplicate'&&i.ids.length===group.ids.length)||
           !latest.items.every(item=>item.signature===byId.get(item.id)?.signature))
          throw Error('文件已变化，请复查后重新核对重复项。');
        if(!dialog.open||!button.isConnected)return;
        dialog.close();return openSkill(d.removeCopy,true);
      }
      if(d.location)return await reveal(byId.get(d.location).path);
      if(d.repair){
        repairing=true;
        dialog.close();
        try {await repair(byId.get(d.repair).repoId)}
        finally {repairing=false;dialog.showModal();button.focus({preventScroll:true})}
        return;
      }
      if(d.detail){dialog.close();return await openSkill(d.detail)}
    }catch(error){
      if(!dialog.open)return toast(error.message);
      status.textContent=error.message;
      status.classList.add('error');
    }
  };
  dialog.onclose=()=>{if(!repairing&&!dialog.open)dialog.remove()};
  document.body.append(dialog);
  dialog.showModal();
  return run();
}
