const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=name=>`<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const normalize=value=>value.normalize('NFKC').toLowerCase().replace(/\s*\/\s*/g,'/').trim();

export function mountCategoryPicker(host,{categories,selectedId,rootLabel,fieldName,categoryName,ownerName}){
  const root=rootLabel?{id:'',name:rootLabel}:null;
  const byId=new Map(categories.map(c=>[c.id,c]));
  const children=new Map();
  for(const item of categories){
    const parent=byId.has(item.parentId)?item.parentId:'';
    if(!children.has(parent))children.set(parent,[]);
    children.get(parent).push(item);
  }
  const path=id=>id?categoryName(id):rootLabel;
  const expanded=new Set();
  function reveal(id){
    for(let parent=byId.get(id)?.parentId;byId.has(parent);parent=byId.get(parent).parentId)expanded.add(parent);
  }

  host.classList.add('category-picker');
  host.innerHTML=`
    <input type="hidden" name="${escapeHtml(fieldName)}">
    <div class="category-lookup">
      ${root?'':'<span class="parent-label">上级分类</span>'}
      ${icon('search')}
      <input type="search" placeholder="搜索分类或路径" aria-label="搜索分类或路径" autocomplete="off" spellcheck="false">
      ${ownerName?`<span title="${escapeHtml(ownerName)}">${icon('repo')}<span>${escapeHtml(ownerName)}</span></span>`:''}
    </div>
    <div class="category-tree" role="group" aria-label="可选分类"></div>
    ${root?'<div class="category-current" aria-live="polite"><span></span><strong></strong></div>':''}`;
  const field=host.querySelector('input[type=hidden]');
  const search=host.querySelector('input[type=search]');
  const tree=host.querySelector('.category-tree');
  const current=host.querySelector('.category-current strong');
  field.value=byId.has(selectedId)?selectedId:'';
  function showPath(){
    if(!current)return;
    const parent=fieldName==='parentId';
    current.previousElementSibling.textContent=parent?'上级分类':'目标分类';
    current.title=current.textContent=parent&&!field.value?'无（一级分类）':path(field.value);
  }

  function row(item,searching){
    const {id,name}=item;
    const branch=!searching&&id&&children.has(id);
    const open=expanded.has(id);
    const full=path(id);
    const key=escapeHtml(id);
    const selected=field.value===id;
    return `<div class="category-item">
      ${branch?`<button type="button" tabindex="-1" data-category-toggle="${key}" aria-expanded="${open}" aria-label="${open?'收起':'展开'} ${escapeHtml(name)}"></button>`:''}
      <button type="button" data-category-pick="${key}" aria-pressed="${selected}" title="${escapeHtml(full)}" tabindex="-1">
        ${icon(id?'folder':fieldName==='parentId'?'repo':'inbox')}
        <span class="category-caption"><span>${escapeHtml(name)}</span>${searching&&full!==name?`<small>${escapeHtml(full)}</small>`:''}</span>
        <svg class="icon category-tick" aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>
      </button>
    </div>${branch&&open?`<div class="category-branch">${children.get(id).map(child=>row(child,false)).join('')}</div>`:''}`;
  }

  let picks=[];
  function highlight(target,focus){
    if(!target)return;
    const old=tree.querySelector('[tabindex="0"]');
    if(old)old.tabIndex=-1;
    target.tabIndex=0;
    if(focus)target.focus({preventScroll:true});
    target.scrollIntoView({block:'nearest'});
  }
  function render(focusId){
    const term=normalize(search.value);
    let items=categories;
    if(root)items=[root,...(term?categories:children.get('')||[])];
    if(term)items=items.filter(c=>normalize(path(c.id)).includes(term));
    tree.innerHTML=items.map(c=>row(c,!!term||!root)).join('')||'<div class="category-no-results" role="status">没有匹配的分类</div>';
    picks=[...tree.querySelectorAll('[data-category-pick]')];
    const target=picks.find(b=>b.dataset.categoryPick===(focusId??field.value))||picks[0];
    if(term)tree.scrollTop=0;
    highlight(term&&focusId===undefined?picks[0]:target,focusId!==undefined);
    showPath();
  }
  function choose(target){
    if(!target)return;
    const previous=tree.querySelector('[aria-pressed=true]');
    previous?.setAttribute('aria-pressed','false');
    target.setAttribute('aria-pressed','true');
    field.value=target.dataset.categoryPick;
    showPath();
    highlight(target,true);
    field.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function toggle(id){
    if(expanded.has(id))expanded.delete(id);
    else expanded.add(id);
    render(id);
  }

  tree.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    event.stopPropagation();
    if(button.hasAttribute('data-category-toggle'))toggle(button.dataset.categoryToggle);
    else choose(button);
  });
  let composing=false;
  function filter(){
    if(!search.value.trim())reveal(field.value);
    render();
  }
  search.addEventListener('compositionstart',()=>{composing=true});
  search.addEventListener('compositionend',()=>{composing=false;filter()});
  search.addEventListener('input',event=>{if(!event.isComposing&&!composing)filter()});
  host.onkeydown=event=>{
    const key=event.key;
    if(composing||event.isComposing||event.keyCode===229){event.stopPropagation();return}
    if(event.target===search){
      if(key==='Escape'&&search.value){
        event.preventDefault();event.stopPropagation();search.value='';filter();return;
      }
      if(!['ArrowDown','ArrowUp','Enter'].includes(key))return;
      event.preventDefault();event.stopPropagation();
      if(key==='Enter')choose(tree.querySelector('[tabindex="0"]'));
      else highlight(key==='ArrowDown'?picks[0]:picks.at(-1),true);
      return;
    }
    const pos=picks.indexOf(event.target);
    if(pos<0||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Enter'].includes(key))return;
    event.preventDefault();event.stopPropagation();
    const id=event.target.dataset.categoryPick;
    if(key==='Enter'){choose(event.target);return}
    if(key==='Home'||key==='End'){highlight(key==='Home'?picks[0]:picks.at(-1),true);return}
    if(key==='ArrowUp'&&pos===0){search.focus();return}
    if(key==='ArrowDown'||key==='ArrowUp'){highlight(picks[pos+(key==='ArrowDown'?1:-1)],true);return}
    if(search.value.trim()||!id)return;
    if(key==='ArrowRight'&&children.has(id)){
      if(expanded.has(id))highlight(picks[pos+1],true);
      else toggle(id);
    }
    if(key==='ArrowLeft'){
      if(expanded.has(id))toggle(id);
      else highlight(picks.find(b=>b.dataset.categoryPick===byId.get(id)?.parentId),true);
    }
  };
  reveal(field.value);
  render();
}
