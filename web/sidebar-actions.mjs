const icon=name=>`<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const renameItem=['rename','edit','重命名'],moveItem=['move','folder','移动到…'];
const choices={
  root:[['root','plus','新建一级分类']],
  category:[['child','child','新建子分类'],['sibling','plus','新建同级分类'],renameItem,moveItem,['delete','trash','删除空分类']],
  skill:[renameItem,['note','book','编辑备注'],['copy','copy','复制调用'],moveItem,['delete','trash','移入回收站']]
};

export function setupSidebarActions({context,render,refresh,save,command,notify}){
  let active=null;
  const idle=()=>document.dispatchEvent(new Event('menu-idle'));
  const label=id=>document.querySelector(`.library-menus [data-menu-select="${CSS.escape(id)}"]`);
  function open(anchor,point){
    if(active)return;
    const {menuKind:kind='root',menuId:id}=anchor.dataset;
    const trigger=anchor.querySelector(':scope > .menu-add');
    const restoreTo=trigger||anchor.querySelector(':scope > .menu-label')||document.querySelector('.menu-section-add');
    const menu=document.createElement('div');
    menu.className='sidebar-actions';
    menu.setAttribute('role','menu');
    menu.setAttribute('aria-label',anchor.querySelector(':scope > .menu-label span')?.textContent||'分类操作');
    menu.innerHTML=choices[kind].map(([key,symbol,text])=>`
      ${key==='delete'?'<hr role="separator">':''}
      <button role="menuitem" type="button" tabindex="-1" data-sidebar-action="${key}">
        ${symbol==='child'?'<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M5 4v8a2 2 0 0 0 2 2h13m-5-5 5 5-5 5"/></svg>':icon(symbol)}
        ${text}${key==='rename'?'<kbd aria-hidden="true">F2</kbd>':''}
      </button>`).join('');
    document.body.append(menu);
    active=menu;
    if(id)anchor.classList.add('sidebar-target');
    trigger?.setAttribute('aria-expanded','true');
    const {right,top}=anchor.getBoundingClientRect();
    const x=id?right+5:(point?.clientX??right+5),y=id?top:(point?.clientY??top);
    menu.style.left=Math.max(6,Math.min(x,innerWidth-menu.offsetWidth-6))+'px';
    menu.style.top=Math.max(6,Math.min(y,innerHeight-menu.offsetHeight-6))+'px';
    const controller=new AbortController();
    const {signal}=controller;
    function close(restore=false){
      controller.abort();
      menu.remove();
      anchor.classList.remove('sidebar-target');
      trigger?.removeAttribute('aria-expanded');
      active=null;
      if(restore)restoreTo?.focus({preventScroll:true});
      idle();
    }
    document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))close()},{capture:true,signal});
    const sidebar=anchor.closest('.library-menus');
    const initialScroll=sidebar.scrollTop;
    sidebar.addEventListener('scroll',()=>{if(sidebar.scrollTop!==initialScroll)close()},{signal});
    window.addEventListener('blur',()=>close(),{signal});
    window.addEventListener('resize',()=>close(),{signal});
    menu.oncontextmenu=e=>e.preventDefault();
    menu.onclick=async e=>{
      e.stopPropagation();
      const key=e.target.closest('button')?.dataset.sidebarAction;
      if(!key)return;
      close(true);
      try{
        if(key==='root')create(null);
        else if(key==='child')create(id);
        else if(key==='sibling')create(context().state.categories.find(item=>item.id===id).parentId,id);
        else if(key==='rename')rename(label(id)?.closest('.menu-row'));
        else await command(key,anchor);
      }catch(error){notify(error.message)}
    };
    const items=[...menu.querySelectorAll('button')];
    menu.onkeydown=e=>{
      e.stopPropagation();
      if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();close(true);return}
      if(e.key==='F2'&&id){e.preventDefault();menu.querySelector('[data-sidebar-action=rename]').click();return}
      const i=items.indexOf(document.activeElement);
      const index={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key];
      if(index===undefined)return;
      e.preventDefault();
      items[(index+items.length)%items.length].focus();
    };
    items[0].focus({preventScroll:true});
  }

  function create(parentId=null,siblingId=null){
    if(active)return;
    const {expanded}=context();
    expanded.add('skills');
    if(parentId)expanded.add('skills:'+parentId);
    render();
    const row=document.createElement('div');
    row.className='menu-row folder-row';
    if(siblingId)label(siblingId).closest('.menu-node-block').after(row);
    else if(parentId){
      const branch=label(parentId).closest('.menu-node-block').querySelector(':scope > .menu-branch');
      branch.prepend(row);
    }else document.querySelector('.menu-contents > .menu-node-block').after(row);
    edit(row,'category',null,parentId,'');
  }

  function rename(row){
    if(active)return;
    if(!row){notify('标签已变化，请重新选择。');return}
    const {menuKind:kind,menuId:id}=row.dataset;
    const parentId=context().state.categories.find(c=>c.id===id)?.parentId??null;
    edit(row,kind,id,parentId,row.querySelector('.menu-label span').textContent);
  }

  function edit(row,kind,id,parentId,original){
    const {repoId}=context();
    const type=kind==='category'?'分类':'技能';
    const editor=document.createElement('div');
    editor.className='sidebar-editor';
    editor.innerHTML=`${icon(kind==='category'?'folder':'skill')}
      <input class="sidebar-name" aria-label="${id?'重命名':'新建'}${type}" autocomplete="off" spellcheck="false" placeholder="${type}名称">
      <div class="sidebar-error" role="alert" hidden></div>`;
    const input=editor.querySelector('input'),error=editor.querySelector('.sidebar-error');
    input.value=original;
    active=editor;
    row.draggable=false;
    row.classList.add('sidebar-editing');
    row.append(editor);
    input.focus({preventScroll:true});
    input.select();
    row.scrollIntoView({block:'nearest'});

    function finish(){
      input.onblur=null;
      if(id){
        editor.remove();
        row.classList.remove('sidebar-editing');
        row.draggable=true;
      }else row.remove();
      active=null;
      idle();
    }
    function focusRow(target){
      const button=target?label(target):document.querySelector('.menu-section-add');
      button?.focus({preventScroll:true});
      button?.scrollIntoView({block:'nearest'});
    }
    function showError(message){
      error.textContent=message;
      error.hidden=false;
      input.setAttribute('aria-invalid','true');
      input.focus({preventScroll:true});
      row.scrollIntoView({block:'nearest'});
    }
    async function commit(blur){
      if(input.readOnly)return;
      const name=input.value.trim();
      if(!name&&!blur){showError('请输入'+type+'名称');return}
      if(!name||name===original){
        finish();
        if(!blur)focusRow(id||parentId);
        return;
      }
      input.readOnly=true;
      let result;
      try{result=await save({repoId,kind,id,parentId,name})}
      catch(err){input.readOnly=false;showError(err.message);return}
      finish();
      try{
        await refresh();
        if(!blur)focusRow(result);
        else label(result)?.scrollIntoView({block:'nearest'});
      }catch(err){notify('已保存，刷新失败：'+err.message)}
    }
    input.oninput=()=>{error.hidden=true;input.removeAttribute('aria-invalid')};
    input.onblur=()=>commit(true);
    input.onkeydown=e=>{
      e.stopPropagation();
      if(input.readOnly||e.isComposing||e.keyCode===229)return;
      if(e.key==='Enter'){e.preventDefault();commit(false)}
      if(e.key==='Escape'){e.preventDefault();finish();focusRow(id||parentId)}
    };
  }
  return {open,create,rename,get active(){return active!==null}};
}
