import {menuNodes} from '/menu-order.mjs';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function menuIcon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function menuView({state,repoId,page,selected,category,expanded,quick=false}){
  const editable=!quick&&!state.combined;
  const counts = new Map();
  const parents = new Map(state.categories.filter(c=>c.repoId===repoId).map(c=>[c.id,c.parentId]));
  let total = 0, unclassified = 0, visibleSelection = false;
  for (const skill of state.skills) {
    if (skill.repoId !== repoId) continue;
    total++;
    if (!skill.categoryId) unclassified++;
    let visible = skill.id === selected && (skill.categoryId || 'none') === category &&
      (skill.categoryId || expanded.has('skills:unclassified'));
    for (let id=skill.categoryId; id; id=parents.get(id)) {
      counts.set(id,(counts.get(id)||0)+1);
      visible = visible && expanded.has('skills:'+id);
    }
    if (visible) visibleSelection = true;
  }
  function children(id) {
    return menuNodes(state,repoId,'skills',id).map(n=>row(n,'skills')).join('') || '<div class="menu-empty">空分类</div>';
  }
  function row(node,section){
    const isCategory=node.kind==='category',open=expanded.has(`${section}:${node.id}`);
    const active=page===section&&(isCategory?!visibleSelection&&category===node.id:visibleSelection&&selected===node.id);
    const name=esc(node.displayName?.trim()||node.name);
    return `<div class="menu-node-block">
      <div class="menu-row ${isCategory?'folder-row':'tag-row'} ${active?'active':''}" ${editable?'draggable="true"':''} data-menu-section="${section}" data-menu-kind="${node.kind}" data-menu-id="${node.id}" data-menu-key="${node.key}" title="${isCategory?name:name+' · '+esc(node.slug||node.name)}">
        ${isCategory?`<button class="menu-disclosure" data-menu-toggle="${section}:${node.id}" aria-expanded="${open}" aria-label="${open?'收起':'展开'} ${name}"></button>`:'<span class="drag-grip" aria-hidden="true">'+menuIcon('skill')+'</span>'}
        <button class="menu-label" draggable="${editable}" data-menu-select="${node.id}" data-menu-section="${section}" data-menu-kind="${node.kind}" aria-current="${active}"${isCategory?` aria-expanded="${open}"`:''}>${isCategory?menuIcon('folder'):''}<span>${name}</span>${node.scanError?'<span class="notice" title="本次未更新">!</span>':''}</button>
        ${isCategory?`<span class="menu-count">${counts.get(node.id)||0}</span>`:''}
        ${!editable?'':`<button class="menu-add" ${isCategory?'data-category-menu':'data-skill-menu'}="${node.id}" aria-label="${name} ${isCategory?'分类选项':'更多操作'}" aria-haspopup="menu">${menuIcon('more')}</button>`}
      </div>
      ${isCategory?`<div class="menu-branch" data-menu-branch="${section}:${node.id}" ${open?'':'hidden'}>${open?children(node.id):''}</div>`:''}
    </div>`;
  }
  function suiteNav(){
    if(quick||!state.suites?.length)return '';
    const open=expanded.has('suites');
    return `<div class="suite-nav" role="group" aria-label="技能套件">
      <button class="menu-all" data-menu-toggle="suites" aria-expanded="${open}">${menuIcon('repo')}技能套件<span class="menu-count">${state.suites.length}</span><span class="section-chevron"></span></button>
      ${open?state.suites.map(({key,label,items})=>{
        const active=page==='skills'&&category===key;
        return `<button class="menu-all suite-item ${active?'active':''}" data-menu-filter="${esc(key)}" aria-current="${active}" title="${esc(label)}"><span>${esc(label)}</span><span class="menu-count">${items.length}</span></button>`;
      }).join(''):''}
    </div>`;
  }
  function tree(){
    const section='skills',label='技能库',open=expanded.has(section),rootOpen=expanded.has(`${section}:unclassified`);
    const rootState=rootOpen?state:{categories:state.categories,skills:[],menuOrder:state.menuOrder};
    const nodes=open?menuNodes(rootState,repoId,section):[],items=nodes.filter(n=>n.kind!=='category');
    const rootActive=page===section&&category==='none'&&!visibleSelection;
    return `<section class="library-menu" aria-label="${label}菜单">
      <div class="menu-section-row" data-menu-section="${section}" data-menu-kind="root">
        <button class="menu-section-title" data-menu-section-toggle="${section}" aria-expanded="${open}"><span class="section-chevron"></span>${label}<span class="menu-count">${state.availableCount??total}</span></button>
        ${!editable?'':`<button class="menu-section-add" data-new-category="${section}" aria-label="新建一级分类" title="新建一级分类">${menuIcon('plus')}</button>`}
      </div>
      <div class="menu-contents" ${open?'':'hidden'}>
        ${quick?'':[['all','grid','全部技能']].map(([id,icon,text])=>{
          const active=page===section&&category===id;
          return `<button class="menu-all ${active?'active':''}" data-menu-filter="${id}" ${id==='all'?'data-menu-section="skills"':''} aria-current="${active}">${menuIcon(icon)}${text}</button>`;
        }).join('')}
        ${suiteNav()}
        ${!quick&&state.inactiveCount?`<button class="menu-all ${page===section&&category==='inactive'?'active':''}" data-menu-filter="inactive" aria-current="${page===section&&category==='inactive'}">${menuIcon('inbox')}未启用<span class="menu-count">${state.inactiveCount}</span></button>`:''}
        ${quick?'':`<div class="category-divider" data-menu-section="${section}" data-menu-kind="root" data-drop-kind="category">分类</div>`}
        <div class="menu-node-block">
          <div class="menu-row folder-row ${rootActive?'active':''}" data-menu-section="${section}" data-menu-kind="root" data-drop-kind="skill">
            <button class="menu-disclosure" data-menu-toggle="${section}:unclassified" aria-expanded="${rootOpen}" aria-label="${rootOpen?'收起':'展开'}未分类技能"></button>
            <button class="menu-label" data-menu-filter="none" data-menu-section="${section}" aria-current="${rootActive}" aria-expanded="${rootOpen}">${menuIcon('inbox')}未分类</button>
            <span class="menu-count">${unclassified}</span>
          </div>
          <div class="menu-branch" data-menu-branch="${section}:unclassified" ${rootOpen?'':'hidden'}>${rootOpen?(items.map(n=>row(n,section)).join('')||'<div class="menu-empty">暂无内容</div>'):''}</div>
        </div>
        ${nodes.filter(n=>n.kind==='category').map(n=>row(n,section)).join('')}
      </div>
    </section>`;
  }
  return {tree,children};
}

export function menuMarkup(options){return menuView(options).tree()}

export function updateMenuSelection(category,selected){
  const folder=document.querySelector(category==='none'?'.menu-label[data-menu-filter=none]':
    `.folder-row [data-menu-select="${CSS.escape(category)}"]`);
  if(!folder)return;
  const skill=selected&&document.querySelector(`.tag-row [data-menu-select="${CSS.escape(selected)}"]`);
  const target=skill&&skill.closest('.menu-branch')===folder.closest('.menu-row').nextElementSibling?skill:folder;
  const previous=document.querySelector('.menu-row.active .menu-label');
  if(previous===target)return;
  previous?.setAttribute('aria-current','false');
  previous?.closest('.menu-row').classList.remove('active');
  target.setAttribute('aria-current','true');
  target.closest('.menu-row').classList.add('active');
}

export function setupMenuDrag({context,move,refresh,expand,notify}){
  let dragging=null,hover=null,hoverPosition=null,hoverTimer=null,saving=false,suppressClickUntil=0;
  let scrollDirection=0,scrollStart=0;
  function clearTarget(){
    const hint=document.querySelector('#drag-status');
    if(hint)hint.hidden=true;
    clearTimeout(hoverTimer);
    if(hover)hover.classList.remove('drop-'+hoverPosition);
    hover=null;
  }
  function finish(){
    clearTarget();
    dragging=null;
    scrollDirection=0;
    document.body.classList.remove('menu-dragging');
    document.body.classList.remove('dragging-category');
  }
  function scrollSidebar(event){
    const sidebar=event.target.closest('.sidebar')?.querySelector('.library-menus');
    if(!sidebar){scrollDirection=0;return}
    const r=sidebar.getBoundingClientRect();
    const direction=event.clientY<r.top+30?-1:event.clientY>r.bottom-30?1:0;
    if(direction!==scrollDirection){
      scrollDirection=direction;
      scrollStart=Date.now();
    }
    if(!direction)return;
    const overRow=event.target.closest('.menu-row,.menu-section-row,.category-divider');
    if(overRow&&Date.now()-scrollStart<300)return;
    sidebar.scrollTop+=direction*12;
  }
  function destination(event){
    const row=event.target.closest('.menu-row,.menu-section-row,.category-divider');if(!dragging||!row||row.dataset.menuSection!==dragging.section)return null;
    const {state,repoId,selectedIds=[]}=context();if(repoId!==dragging.repoId)return null;const selectedSkills=dragging.kind==='skill'&&selectedIds.includes(dragging.id)?selectedIds:[];
    const kind=row.dataset.menuKind,id=row.dataset.menuId;
    if(row.dataset.dropKind&&row.dataset.dropKind!==dragging.kind)return null;
    if(kind==='root')return {row,parentId:null,beforeKey:null,position:'inside'};
    if(kind===dragging.kind&&id===dragging.id||kind==='skill'&&selectedSkills.includes(id))return null;
    const rect=row.getBoundingClientRect(),fraction=(event.clientY-rect.top)/rect.height;
    const list=kind==='category'?state.categories:state.skills;
    const target=list.find(n=>n.id===id);if(!target)return null;
    if(dragging.kind==='category'){
      let parent=kind==='category'?id:target.categoryId;
      if(!parent)return null;
      while(parent){
        if(parent===dragging.id)return null;
        parent=state.categories.find(c=>c.id===parent)?.parentId;
      }
    }
    if(kind==='category'&&fraction>=.25&&fraction<=.75)return {row,parentId:id,beforeKey:null,position:'inside'};
    const parentId=kind==='category'?target.parentId:target.categoryId,position=fraction<.5?'before':'after';
    const siblings=menuNodes(state,repoId,dragging.section,parentId).filter(n=>n.key!==`${dragging.kind}:${dragging.id}`&&!(n.kind==='skill'&&selectedSkills.includes(n.id))),index=siblings.findIndex(n=>n.id===id&&n.kind===kind);
    return {row,parentId,beforeKey:position==='before'?`${kind}:${id}`:siblings[index+1]?.key??null,position};
  }
  document.addEventListener('dragstart',event=>{
    const row=event.target.closest('[draggable="true"][data-menu-id]');
    const {repoId,state}=context();
    if(!row||saving||state.combined||event.target.matches?.('.sidebar-name')){event.preventDefault();return}
    dragging={repoId,section:row.dataset.menuSection,kind:row.dataset.menuKind,id:row.dataset.menuId};
    event.dataTransfer.effectAllowed='move';
    event.dataTransfer.setData('application/x-skillmanager-node',JSON.stringify(dragging));
    document.body.classList.add('menu-dragging');
    if(dragging.kind==='category')document.body.classList.add('dragging-category');
  });
  document.addEventListener('dragleave',event=>{
    if(hover&&hover.contains(event.target)&&!hover.contains(event.relatedTarget))clearTarget();
  });
  document.addEventListener('dragover',event=>{
    if(!dragging)return;
    scrollSidebar(event);
    const dest=destination(event);
    if(!dest){clearTarget();return}
    event.preventDefault();
    event.dataTransfer.dropEffect='move';
    if(hover===dest.row&&hoverPosition===dest.position)return;
    clearTarget();
    hover=dest.row;
    hoverPosition=dest.position;
    dest.row.classList.add('drop-'+dest.position);
    const hint=document.querySelector('#drag-status');
    if(hint){const {state,selectedIds=[]}=context();const parts=[];let id=dest.parentId;while(id){const c=state.categories.find(c=>c.id===id);if(!c)break;parts.unshift(c.name);id=c.parentId}const count=dragging.kind==='skill'&&selectedIds.includes(dragging.id)?selectedIds.length:1;hint.textContent=`移动 ${count} 个${dragging.kind==='category'?'分类':'技能'} → ${parts.join(' / ')||(dragging.kind==='category'?'技能库根目录':'未分类')}${dest.position==='inside'?'':dest.position==='before'?' · 放在目标之前':' · 放在目标之后'}`;hint.hidden=false}
    if(dest.position==='inside'&&dest.row.dataset.menuKind==='category')hoverTimer=setTimeout(()=>{
      const key=`${dragging?.section}:${dest.row.dataset.menuId}`,branch=dest.row.parentElement.querySelector(':scope > .menu-branch');if(!dragging||!branch)return;if (branch.hidden) {
        expand(key);
        const options=context();
        branch.innerHTML=menuView(options).children(dest.row.dataset.menuId);
        branch.hidden=false;
        const button=dest.row.querySelector('[data-menu-toggle]');
        button.setAttribute('aria-expanded','true');
        dest.row.querySelector('.menu-label').setAttribute('aria-expanded','true');
        button.setAttribute('aria-label','收起 '+dest.row.title);
      }
    },650);
  });
  document.addEventListener('drop',async event=>{
    const dest=destination(event);if(!dest)return;event.preventDefault();const payload={...dragging,parentId:dest.parentId,beforeKey:dest.beforeKey};finish();saving=true;document.body.classList.add('menu-saving');suppressClickUntil=Date.now()+300;
    try{
      if(await move(payload)===false)return;
      if(dest.parentId)expand(`${payload.section}:${dest.parentId}`);
      else if(payload.kind==='skill')expand(`${payload.section}:unclassified`);
      if(dest.row.dataset.menuKind==='root')expand(payload.section);
      await refresh();
      notify('分类位置已保存');
    }catch(e){notify(e.message);return}
    finally{
      saving=false;
      document.body.classList.remove('menu-saving');
      document.dispatchEvent(new Event('menu-idle'));
    }
    document.querySelector(`.library-menus [data-menu-select="${payload.id}"]`)?.scrollIntoView({block:'nearest'});
  });
  document.addEventListener('dragend',()=>{suppressClickUntil=Date.now()+250;finish();document.dispatchEvent(new Event('menu-idle'))});
  document.addEventListener('mousedown',()=>{suppressClickUntil=0},true);
  document.addEventListener('click',event=>{if(event.detail>0&&Date.now()<suppressClickUntil){event.preventDefault();event.stopImmediatePropagation()}},true);
}
