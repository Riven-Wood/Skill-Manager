const fields=[
  ['name','任务名称',80,'多任务验证或保存模板时必填'],
  ['task','真实任务',16000,'写明要做的事和期望交付的结果。'],
  ['material','文字材料',16000,'可选。请直接粘贴所需材料，运行时不会读取外部文件。'],
  ['rubric','评分规则',4000,'列出可核对的要求与分值。'],
  ['standard','通过标准',4000,'可选。写明必须满足的条件，或在评分规则中一并说明。']
];

export function caseText(item,esc){
  return fields.slice(1).map(([key,label])=>`<h4>${label}</h4><p class="review-text">${esc(item[key]||'未单列')}</p>`).join('');
}

// Keep the form controls themselves as the draft. Template refreshes and other
// task edits never replace an input or consume unsubmitted text.
export function caseEditor({root,repo,send,esc,button,note,updatePlan,templatesToRestore}){
  const templates=new Map(), originals=new WeakMap();
  const status=root.querySelector('.template-load'),list=root.querySelector('.review-templates'),drafts=root.querySelector('.review-drafts');
  const checked=()=>Array.from(root.querySelectorAll('[data-case]:checked'));
  const values=card=>Object.fromEntries(fields.map(([key])=>[key,card.querySelector(`[name="${key}"]`).value]));
  const clean=card=>!Object.values(values(card)).some(value=>value.trim());
  const select=card=>card.querySelector('[data-case]');
  const dirty=(scope=drafts)=>Array.from(scope.querySelectorAll('[name]')).some(field=>field.value!==field.defaultValue);
  function submitted(){
    for(const card of drafts.children)if(select(card).checked){
      for(const field of card.querySelectorAll('[name]'))field.defaultValue=field.value;
    }
  }
  let serial=0,loading,previousCount;
  function update(){
    const count=checked().length;
    if(count===previousCount)return;
    previousCount=count;
    root.querySelector('.review-case-count').textContent=`已选 ${count} 项任务`;
    if(root.isConnected&&!root.hidden)updatePlan(count);
  }
  function uncheckBlank(){
    for(const card of drafts.children)if(clean(card))select(card).checked=false;
  }
  function addDraft(item={},editing=false){
    uncheckBlank();
    const prefix=serial++?'review-'+serial:'review';
    const card=document.createElement('article');
    card.className='review-draft';
    card.innerHTML=`<div class="actions">
      <label><input type="checkbox" data-case ${item.id?'checked':''}>${editing?'修改模板':item.id?'编辑副本':'新任务'}</label>
      ${button('removeDraft','移除','subtle')}
      </div>
      ${fields.map(([key,label,max,placeholder])=>`<label for="${prefix}-${key}">${label}</label>
        ${key==='name'?`<input id="${prefix}-${key}" name="${key}" maxlength="${max}" placeholder="${placeholder}">`:
          `<textarea name="${key}" id="${prefix}-${key}" maxlength="${max}" placeholder="${placeholder}"></textarea>`}`).join('')}
      <div class="actions">${button('saveTemplate',editing?'更新原模板':'保存为模板')}
        <small>${editing?'更新只影响以后复用。':'仅保存在当前仓库，不调用模型。'}</small></div>`;
    if(editing)originals.set(card,item);
    for(const [key] of fields)card.querySelector(`[name="${key}"]`).defaultValue=item[key]||'';
    drafts.append(card);
    if(serial>1)card.querySelector('[name=name]').focus();
    update();
  }
  function draw(item,selected=false){
    const card=document.createElement('article');
    card.className='review-template';
    card.innerHTML=`<div class="actions">
      <label><input type="checkbox" data-case value="${esc(item.id)}">${esc(item.name)}</label>
      ${button('copyTemplate','编辑副本')}${button('editTemplate','修改模板','subtle')}${button('deleteTemplate','删除','subtle error')}
      </div>
      <details><summary>查看任务、材料与评分标准</summary>${caseText(item,esc)}</details>
      <div class="actions" hidden>确认删除此模板？历史报告和已编辑的副本会保留。
        ${button('keepTemplate','取消')}${button('confirmTemplateDelete','确认删除','error')}</div>`;
    select(card).checked=selected;
    const old=templates.get(item.id);
    if(old)old.card.replaceWith(card);
    else list.append(card);
    templates.set(item.id,{item,card});
    return card;
  }
  function load(){
    return loading??=readTemplates();
  }
  function templatePosition(){
    return templatesToRestore??[...templates.values()].map(({item:{id,updatedAt},card})=>({id,updatedAt,checked:select(card).checked}));
  }
  async function readTemplates(){
    status.textContent='正在读取当前仓库的模板…';
    try{
      const items=await send('templates',{repoId:repo.id});
      status.replaceChildren();
      const previous=templatePosition();
      templatesToRestore=null;
      const byId=new Map(items.map(item=>[item.id,item]));
      const changed=previous.some(({id,updatedAt,checked})=>checked&&byId.get(id)?.updatedAt!==updatedAt);
      if(changed)status.textContent='原选模板已修改或删除，请重新选择验证任务。';
      list.replaceChildren();
      templates.clear();
      for(const {id,checked} of previous)if(byId.has(id)){
        draw(byId.get(id),checked&&!changed);
        byId.delete(id);
      }
      for(const item of byId.values())draw(item);
      update();
    }catch(error){
      loading=undefined;
      status.innerHTML=button('reloadTemplates','重新读取模板');
      if(root.isConnected&&!root.hidden)note(error.message,true);
    }
  }
  function read(card,requireName){
    const item=values(card);
    for(const [key,label] of fields){
      if((key==='task'||key==='rubric'||(key==='name'&&requireName))&&!item[key].trim()){
        card.querySelector(`[name="${key}"]`).focus();
        throw Error('请填写'+label+'。');
      }
    }
    return item;
  }
  function selection(){
    const inputs=checked();
    if(!inputs.length||inputs.length>20)throw Error('请选择 1 至 20 项任务。');
    return inputs.map(input=>{
      const card=input.closest('article');
      if(card.parentElement===drafts)return read(card,inputs.length>1);
      const item=templates.get(input.value).item;
      return Object.fromEntries(fields.map(([key])=>[key,item[key]]));
    });
  }
  async function handle(op,b){
    if(op==='reloadTemplates')return load();
    if(op==='addDraft')return addDraft();
    const card=b.closest('article'),input=select(card);
    if(op==='removeDraft'){
      card.remove();
      update();
      root.querySelector('[data-review=addDraft]').focus();
      return;
    }
    if(op==='saveTemplate'){
      await loading;
      const original=originals.get(card);
      const template={...original,...read(card,true)};
      const saved=await send('saveTemplate',{repoId:repo.id,template});
      const current=values(card);
      const changed=fields.some(([key])=>current[key]!==template[key]);
      const row=draw(saved,!changed&&input.checked);
      if(!changed){
        card.remove();
        select(row).focus();
      }else{
        for(const [key] of fields)card.querySelector(`[name="${key}"]`).defaultValue=saved[key];
        if(original)originals.set(card,saved);
      }
      update();
      note(changed?'模板已保存，之后输入的内容仍在编辑区。':'已保存在「'+repo.name+'」，未提交验证。');
      return;
    }
    const item=templates.get(input.value).item;
    if(op==='copyTemplate'||op==='editTemplate'){
      input.checked=false;
      addDraft(item,op==='editTemplate');
    }else if(op==='confirmTemplateDelete'){
      await send('deleteTemplate',{repoId:repo.id,id:item.id,updatedAt:item.updatedAt});
      templates.delete(item.id);
      card.remove();
      update();
      note('已删除模板，历史报告未变。');
    }else{
      const remove=op==='deleteTemplate';
      card.lastElementChild.hidden=!remove;
      card.querySelector(remove?'[data-review=keepTemplate]':'[data-review=deleteTemplate]').focus();
    }
  }
  root.oninput=e=>{
    if(e.target.matches('[data-case]')){
      if(e.target.checked&&e.target.closest('.review-template'))uncheckBlank();
    }else{
      const card=e.target.closest('.review-draft');
      if(!card)return;
      select(card).checked=!clean(card);
    }
    update();
  };
  addDraft();
  return {load,selection,handle,dirty,submitted,templatePosition,count:()=>checked().length};
}
