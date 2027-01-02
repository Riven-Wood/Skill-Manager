const labels={
  healthRepair:'体检一键修复',healthUndo:'撤销一键修复',
  initial:'首次收录',baseline:'首次保存快照',manual:'手动保存',external:'发现外部修改',prior:'旧版目录摘要',
  review:'采纳审查修改',reviewRestore:'撤销审查修改',structureOriginal:'原技能归档',structureOutput:'生成新技能',
  structureRestore:'恢复原技能',beforeRestore:'恢复前备份',restore:'恢复历史正文'
};
const date=record=>new Date(record.time).toLocaleString();
const label=record=>record.source==='external'&&record.issue?'外部读取异常':labels[record.source]||record.source;

function compareText(left,right,first,second){
  left.replaceChildren();
  right.replaceChildren();
  if(first==null||second==null||first===second){
    left.textContent=first??'未保存正文快照';
    right.textContent=second??'未保存正文快照';
    return;
  }
  let start=0,end=0;
  while(start<first.length&&first[start]===second[start])start++;
  while(end<Math.min(first.length,second.length)-start&&first.at(-1-end)===second.at(-1-end))end++;
  // Keep both UTF-16 code units of a supplementary character inside the same text node.
  if(first.codePointAt(start-1)>0xffff)start--;
  if(first.codePointAt(first.length-end-1)>0xffff)end--;
  for(const [view,text] of [[left,first],[right,second]]){
    const mark=document.createElement('mark');
    mark.textContent=text.slice(start,text.length-end);
    view.append(text.slice(0,start),mark,text.slice(text.length-end));
    view.scrollTop=mark.offsetTop-24;
  }
}

export function openHistory(skillId,{state,action,refresh,toast,openReview}){
  const dialog=document.createElement('dialog');
  dialog.id='skill-history';
  dialog.setAttribute('aria-labelledby','history-heading');
  dialog.innerHTML=`
    <header><h2 id="history-heading">版本历史</h2><strong></strong></header>
    <div class="history-columns">
      <div class="history-index" aria-label="历史版本">
        <section></section>
        <button data-history="more" hidden>查看更多</button>
      </div>
      <section class="history-detail" hidden>
        <strong></strong>
        <p class="relation"></p>
        <div class="history-tabs">
          <button data-history="current">与当前版本比较</button>
          <button data-history="previous">看本次变化</button>
        </div>
        <small class="history-summary"></small>
        <div class="history-pair">
          <div><strong></strong><pre tabindex="0"></pre></div>
          <div><strong></strong><pre tabindex="0"></pre></div>
        </div>
        <details><summary></summary><ul></ul></details>
        <p class="history-scope"></p>
        <small class="mono"></small>
        <p class="notice"></p>
      </section>
    </div>
    <footer>
      <span role="status"></span>
      <button data-history="review" hidden>查看原审查记录</button>
      <button data-history="close">关闭</button>
      <button class="primary" data-history="restore" disabled>仅恢复正文</button>
    </footer>`;
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  const button=key=>find('[data-history="'+key+'"]');
  const detail=find('.history-detail'),index=find('.history-index section'),status=find('[role=status]');
  const skill=state.skills.find(s=>s.id===skillId);
  find('header strong').textContent=skill?.name??'';
  document.querySelector('.detail [data-do=history]')?.focus({preventScroll:true});
  dialog.showModal();
  let selected,requestId=0,busy=false,cursor;

  function display(usePrevious){
    const {record,previous,current,changes,compared,reason,agents,file,token}=selected;
    const first=usePrevious?previous?.body:record.body,second=usePrevious?record.body:current;
    const files=usePrevious?changes:compared;
    button('current').setAttribute('aria-pressed',String(!usePrevious));
    button('previous').setAttribute('aria-pressed',String(usePrevious));
    button('previous').disabled=!previous;
    button('restore').disabled=!token||usePrevious;
    button('review').hidden=!record.reviewId;
    detail.hidden=false;
    find('.history-detail strong').textContent=label(record)+' · '+date(record);
    const relation=record.relation;
    find('.relation').textContent=relation?
      relation.originals.map(s=>s.name).join('、')+(relation.kind==='split'?' 拆分为 ':' 合并为 ')+
      relation.outputs.map(s=>s.name).join('、')+'。如需整组恢复，请查看原审查记录。':'';
    const [a,b]=dialog.querySelectorAll('.history-pair strong');
    a.textContent=usePrevious?'上一条记录':'所选版本';
    b.textContent=usePrevious?'所选版本':'当前磁盘版本';
    find('.history-summary').textContent=first==null||second==null?'缺少正文，无法比较。':first===second?'正文相同。':'已标出首处至末处差异之间的正文。';
    compareText(...dialog.querySelectorAll('pre'),first,second);
    find('summary').textContent=files==null?'附属文件缺少摘要，无法比较':files.length?'附属文件变化 · '+files.length+' 项':'附属文件未变化';
    find('details').open=!!files?.length&&files.length<=4;
    const list=find('ul');
    list.replaceChildren();
    for(const {name,change} of files??[]){
      const li=document.createElement('li');
      li.textContent=change+' · '+name;
      list.append(li);
    }
    find('.history-scope').textContent=usePrevious?'切换到“与当前版本比较”可查看恢复范围。':
      '仅替换 SKILL.md，先备份当前版本。分类、备注、收藏和附属文件保持原样。'+
      (!agents?'':agents.length?'受影响的 Agent 包括 '+agents.map(a=>a.name).join('、')+'。':'当前没有共享入口。');
    find('.mono').textContent=file;
    find('.notice').textContent=record.issue||reason||'';
  }

  async function preview(row){
    const seq=++requestId;
    for(const other of index.children)other.setAttribute('aria-pressed',String(other===row));
    row.focus();
    status.className='';
    status.textContent='正在比较…';
    button('restore').disabled=true;
    button('review').hidden=true;
    detail.hidden=true;
    try {
      const data=await action('skillHistory',{op:'preview',skillId,id:Number(row.dataset.version)});
      if(seq!==requestId||!dialog.open)return;
      selected=data;
      status.textContent='';
      display(false);
      detail.scrollTop=0;
    }catch(error){
      if(seq===requestId){status.className='error';status.textContent=error.message}
    }
  }

  async function load(){
    button('more').disabled=true;
    try {
      const {items,more}=await action('skillHistory',{op:'list',skillId,before:cursor});
      if(!dialog.open)return;
      for(const item of items){
        const row=document.createElement('button');
        row.dataset.version=item.id;
        row.textContent=label(item);
        const time=document.createElement('small');
        time.textContent=date(item)+(item.hasBody?'':' · 无快照');
        row.append(time);
        row.onclick=()=>{if(!busy)preview(row)};
        index.append(row);
      }
      button('more').hidden=!more;
      if(!index.children.length)status.textContent='尚无历史记录。扫描后将保存可核实的版本。';
      else if(!cursor)preview(index.firstChild);
      cursor=items.at(-1)?.id;
    }catch(error){
      status.className='error';
      status.textContent=error.message;
      button('more').hidden=false;
    }finally{button('more').disabled=false}
  }

  button('restore').onclick=async()=>{
    const {record,token}=selected;
    busy=true;
    status.className='';
    status.textContent='正在核对并恢复…';
    for(const item of dialog.querySelectorAll('button'))item.disabled=true;
    try{
      await action('skillHistory',{op:'restore',skillId,id:record.id,token});
      dialog.close();
      toast('已恢复正文，恢复前的版本已保存。');
    }catch(error){
      status.className='error';
      status.textContent=error.message;
      for(const item of dialog.querySelectorAll('button'))item.disabled=false;
      selected.token=null;
      display(false);
      const retry=document.createElement('button');
      retry.textContent='重新比较';
      retry.onclick=()=>preview(index.querySelector('[aria-pressed=true]'));
      status.append(retry);
      retry.focus();
      return;
    }finally{busy=false}
    try {await refresh()}catch(error){toast('正文已恢复，刷新失败。'+error.message)}
  };
  button('more').onclick=load;
  button('current').onclick=()=>display(false);
  button('previous').onclick=()=>display(true);
  button('review').onclick=()=>{dialog.close();openReview(selected.record.reviewId)};
  button('close').onclick=()=>dialog.close();
  dialog.oncancel=event=>{if(busy)event.preventDefault()};
  dialog.onclose=()=>dialog.remove();
  load();
}
