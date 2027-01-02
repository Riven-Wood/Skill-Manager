import {createWorkflowCategories} from './workflow-categories.mjs';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normalize=value=>value.normalize('NFKC').toLowerCase();
const label=s=>s?.displayName?.trim()||s?.name;
const maxSteps=50;

export function mountWorkflowEditor(host,{draft,skills,preview}){
  const categories=createWorkflowCategories(skills);
  const byId=new Map(skills.map(s=>[s.id,s]));
  const choices=skills.map(s=>({skill:s,index:normalize([label(s),s.name,s.category,s.description].join(' '))}));
  const steps=(draft.steps??[]).map(({skillId,purpose='',condition='',label})=>({skillId,purpose,condition,label}));
  const initial=steps.findIndex(step=>problem(step));
  let current=Math.max(0,initial);
  const find=selector=>host.querySelector(selector);
  const nameOf=step=>label(byId.get(step.skillId))||step.label||'已移除的技能';
  function problem(step){
    const skill=byId.get(step.skillId);
    return skill?skill.reason:'技能已移除或不在当前仓库';
  }

  host.classList.add('wf-editor');
  host.innerHTML=`
    <div class="wf-meta">
      <label>名称<input name="name" maxlength="60" placeholder="工作流名称" autocomplete="off"></label>
      <label>目标<textarea name="goal" maxlength="1000" rows="2" placeholder="完成这个工作流后，需要交付什么？"></textarea></label>
    </div>
    <div class="wf-tools">
      <strong>执行步骤 <span class="wf-count"></span></strong>
      <button type="button" class="wf-add"><svg aria-hidden="true" class="icon"><use href="#i-plus"/></svg>添加步骤</button>
      <button type="button" class="wf-preview"><svg aria-hidden="true" class="icon"><use href="#i-book"/></svg>预览手册</button>
    </div>
    <div class="wf-panels">
      <div class="wf-order" role="group" aria-label="步骤顺序"></div>
      <div class="wf-detail"></div>
    </div>
    <div class="wf-error" role="alert" hidden></div>
    <pre class="wf-manual" tabindex="0" hidden></pre>`;
  const name=find('[name=name]'),goal=find('[name=goal]');
  const order=find('.wf-order'),detail=find('.wf-detail'),add=find('.wf-add');
  const show=find('.wf-preview'),manual=find('.wf-manual'),error=find('.wf-error');
  name.value=draft.name??'';
  goal.value=draft.goal??'';
  function value(){
    return {...(draft.id?{id:draft.id,revision:draft.revision}:{}),repoId:draft.repoId,name:name.value,goal:goal.value,
      steps:steps.map(({skillId,purpose,condition})=>({skillId,purpose,condition}))};
  }
  const saved=JSON.stringify(value());

  function renderOrder(){
    find('.wf-count').textContent=steps.length+' / '+maxSteps;
    add.disabled=steps.length>=maxSteps;
    add.title=add.disabled?'已达到 50 步上限':'在末尾添加一步';
    order.innerHTML=steps.map((step,i)=>`
      <button type="button" data-wf-index="${i}" aria-current="${i===current?'step':'false'}">
        <span>${i+1}</span><div><b title="${esc(nameOf(step))}">${esc(nameOf(step))}</b>
        <small class="${problem(step)?'wf-warning':''}">${esc(problem(step)||step.condition.trim()||'必做')}</small></div>
      </button>`).join('')||'<div class="wf-empty">请先选择一个技能，添加第一步。</div>';
    const selected=order.children[current];
    if(selected){
      const top=selected.offsetTop;
      if(top<order.scrollTop)order.scrollTop=top;
      else if(top+selected.offsetHeight>order.scrollTop+order.clientHeight)order.scrollTop=top+selected.offsetHeight-order.clientHeight;
    }
  }

  function editStep(){
    const step=steps[current];
    renderOrder();
    if(!step){pick(false);return}
    const reason=problem(step);
    detail.innerHTML=`
      <div class="wf-actions">
        <select aria-label="调整步骤顺序" title="移到指定位置">${steps.map((s,i)=>`<option value="${i}" ${i===current?'selected':''}>第 ${i+1} 步</option>`).join('')}</select>
        <button type="button" class="wf-change">更换技能</button>
        <button type="button" class="wf-remove">移除步骤</button>
      </div>
      <strong>${esc(nameOf(step))}</strong>
      ${reason?`<small class="wf-warning">${esc(reason)}。请更换技能或移除这一步。</small>`:''}
      <label>步骤用途<textarea name="purpose" rows="2" maxlength="500" placeholder="留空时使用技能简介"></textarea></label>
      <label>执行条件<textarea name="condition" rows="2" maxlength="500" placeholder="满足什么条件时执行？留空表示必做"></textarea></label>`;
    for(const key of ['purpose','condition']){
      const field=find('[name='+key+']');
      field.value=step[key];
      field.oninput=()=>{
        step[key]=field.value;
        if(key==='condition'&&!reason)order.children[current].querySelector('small').textContent=field.value.trim()||'必做';
      };
    }
    find('select').onchange=e=>{
      steps.splice(current,1);
      current=Number(e.target.value);
      steps.splice(current,0,step);
      editStep();
      find('select').focus();
    };
    find('.wf-change').onclick=()=>pick(true);
    find('.wf-remove').onclick=()=>{
      steps.splice(current,1);
      current=Math.max(0,Math.min(current,steps.length-1));
      editStep();
      (find('[type=search]')||order.children[current]).focus();
    };
  }

  function pick(replace){
    const used=new Set(steps.map(s=>s.skillId));
    detail.innerHTML=`
      <div class="wf-actions"><strong>${replace?'更换第 '+(current+1)+' 步的技能':'选择第 '+(steps.length+1)+' 步的技能'}</strong>
        ${steps.length?'<button type="button" class="wf-return">返回步骤</button>':''}</div>
      <input type="search" aria-label="搜索技能" aria-describedby="wf-matches" aria-keyshortcuts="Meta+f Control+f"
        placeholder="搜索技能名称、分类或简介" autocomplete="off">
      <div class="wf-filters"></div>
      <small id="wf-matches" role="status"></small>
      <div class="wf-results"></div>`;
    const search=find('[type=search]'),results=find('.wf-results');
    function filter(){
      const words=normalize(search.value.trim()).split(/\s+/);
      let count=0,available=0;
      results.innerHTML=choices.map(({skill:s,index},i)=>{
        if(!categories.matches(s)||!words.every(word=>index.includes(word)))return '';
        const reason=s.reason||(used.has(s.id)?'已添加':'');
        count++;
        if(!reason)available++;
        return `<button type="button" data-wf-pick="${i}" ${reason?'disabled':''}>
          <div class="wf-match"><b>${esc(label(s))}</b><span class="wf-skill-category" title="${esc(s.category)}">${esc(categories.label(s))}</span></div>
          <small title="${esc(s.description)}">${esc(reason||[label(s)!==s.name?s.name:'',s.description].filter(Boolean).join(' · ')||s.name)}</small>
        </button>`;
      }).join('');
      find('#wf-matches').textContent=!choices.length?'当前仓库还没有技能，请返回技能库导入或扫描。':
        !count?'没有匹配的技能。请更换分类或关键词。':
        !available?'当前结果中没有可选技能，请更换分类或关键词。':
        available+' 项可选 · 回车选择首个可用技能';
      results.scrollTop=0;
    }
    categories.mount(find('.wf-filters'),filter);
    search.oninput=filter;
    search.onkeydown=e=>{
      if(e.isComposing||e.keyCode===229)return;
      if(e.key==='Enter'||e.key==='ArrowDown'){
        e.preventDefault();
        const first=results.querySelector('button:enabled');
        if(e.key==='Enter')first?.click();
        else first?.focus();
      }
    };
    results.onclick=e=>{
      const item=e.target.closest('button:enabled');
      if(!item)return;
      const skillId=choices[item.dataset.wfPick].skill.id;
      if(replace)steps[current].skillId=skillId;
      else{
        current=steps.length;
        steps.push({skillId,purpose:'',condition:''});
      }
      editStep();
      find('[name=purpose]').focus();
    };
    const back=find('.wf-return');
    if(back)back.onclick=()=>{editStep();order.children[current].focus()};
    filter();
    if(steps.length||name.value){
      search.focus({preventScroll:true});
      detail.scrollIntoView({block:'nearest'});
    }
  }

  function editing(edit){
    find('.wf-meta').hidden=add.hidden=find('.wf-panels').hidden=!edit;
    manual.hidden=edit;
    show.lastChild.textContent=edit?'预览手册':'返回编辑';
    if(edit){renderOrder();show.focus()}
  }
  show.onclick=async()=>{
    if(!manual.hidden){editing(true);return}
    error.hidden=true;
    const request=value();
    show.disabled=true;
    try{
      const response=await preview(request);
      if(!host.isConnected||JSON.stringify(request)!==JSON.stringify(value()))return;
      manual.textContent=response.manual;
      editing(false);
      manual.scrollTop=0;
      manual.focus();
    }catch(err){
      error.textContent=err.message;
      error.hidden=false;
      error.scrollIntoView({block:'nearest'});
    }finally{show.disabled=false}
  };
  host.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||e.metaKey||e.altKey||e.ctrlKey)return;
    const row=e.target.closest('[data-wf-index],[data-wf-pick]');
    if(row){
      const buttons=[...row.parentNode.querySelectorAll('button:enabled')];
      const i=buttons.indexOf(row);
      const moves={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:buttons.length-1};
      if(Object.hasOwn(moves,e.key)){
        e.preventDefault();
        if(i===0&&e.key==='ArrowUp'&&row.hasAttribute('data-wf-pick'))find('[type=search]').focus();
        else buttons[moves[e.key]]?.focus();
      }
    }
    if(e.key!=='Escape')return;
    const search=find('[type=search]');
    if(!manual.hidden)editing(true);
    else if(search?.value){search.value='';search.oninput();search.focus()}
    else if(search&&steps.length)find('.wf-return').click();
    else return;
    e.preventDefault();
  });
  order.onclick=e=>{
    const item=e.target.closest('[data-wf-index]');
    if(!item)return;
    current=Number(item.dataset.wfIndex);
    editStep();
    order.children[current].focus({preventScroll:true});
  };
  add.onclick=()=>{
    if(!steps.length)find('[type=search]').focus();
    else pick(false);
  };
  host.oninput=()=>{error.hidden=true};
  host.onclick=e=>{e.stopPropagation();if(!show.contains(e.target))error.hidden=true};
  editStep();
  return {value,dirty:()=>JSON.stringify(value())!==saved};
}
