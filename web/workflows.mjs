import {openIntegration,packageDetails} from './workflow-integration.mjs';
import {mountWorkflowEditor} from './workflow-editor.mjs';
import {workflowRuns} from './workflow-runs.mjs';
import {selectionProblem} from './selection.mjs';

const normalize=value=>value.normalize('NFKC').toLowerCase();

export function openWorkflows({host,onExit,repoId,seed,position,view,action,refresh,copy,reveal,native,esc,icon}){
  if(repoId==='unified')throw Error('请先切换到具体仓库');
  const panel=document.createElement('section');
  panel.className='flow-panel';
  panel.setAttribute('aria-labelledby','flow-title');
  panel.innerHTML=`<form>
    <header></header>
    <section class="flow-body"></section>
    <div class="flow-note" role="status" hidden></div>
    <footer></footer>
  </form>`;
  host.replaceChildren(panel);
  const find=q=>panel.querySelector(q),body=find('.flow-body'),form=find('form'),footer=find('footer');
  let editor=null,pending=null,back=null,integration=null,resume=null;
  const {records:recordPosition,...flows}=position?.repoId===repoId?position:{repoId};
  const runList={...recordPosition};
  let browsing=null,removal=null,lastField=null,updatePending=false;
  let visible=[];
  const call=request=>action('workflow',[request]);
  const workflows=()=>(view().state.workflows||[]).filter(w=>w.repoId===repoId);
  const button=(op,label,cls='',disabled=false)=>`<button type="button" data-flow="${op}" class="${cls}"${disabled?' disabled':''}>${label}</button>`;
  const newButton=button('new',icon('plus')+'新建工作流','primary');
  const key=({id,revision})=>({id,revision,repoId});
  const skillList=()=>{
    const lib=view();
    return [...lib.items,...lib.inactive].filter(s=>s.repoId===repoId).map(s=>({
      id:s.id,name:s.name,displayName:s.displayName,description:s.description,
      readOnly:!!s.readOnly,
      categoryPath:s.readOnly?(s.pluginName?['插件',s.pluginName]:['外部入口']):lib.categoryName(s.categoryId).split(' / '),
      category:s.readOnly?s.pluginName||'外部入口':lib.categoryName(s.categoryId),
      reason:selectionProblem(s,lib,'all','copy')
    }));
  };
  function message(text='',error=false){
    const note=find('.flow-note');
    note.hidden=!text;
    note.classList.toggle('error',error);
    note.textContent=text;
  }
  function screen(title,actions,content,buttons='',heading){
    editor=browsing=removal=lastField=null;
    visible=[];
    updatePending=false;
    form.inert=false;
    const header=find('header');
    header.classList.toggle('run-heading',!!heading);
    header.innerHTML=heading||`<h2 id="flow-title">${esc(title)}</h2><div class="flow-head-actions">${actions}</div>`;
    body.remove();
    body.innerHTML=content;
    header.after(body);
    footer.innerHTML=buttons;
    footer.hidden=!buttons;
    message();
  }
  function remember(target=document.activeElement){
    if(!browsing)return;
    browsing.top=body.scrollTop;
    const field=find('.flow-search input');
    if(field)browsing.cursor=[field.selectionStart,field.selectionEnd];
    if(!panel.contains(target))return;
    const row=target.closest('[data-flow-id],[data-run-id]');
    browsing.id=row?.dataset.flowId||row?.dataset.runId;
    browsing.op=target.dataset.flow||target.dataset.run;
    browsing.offset=row?row.getBoundingClientRect().top-body.getBoundingClientRect().top:null;
  }
  function browse(state,rows,focus=true,selectedId){
    browsing=state;
    const records=state===runList;
    let field=find('.flow-search input');
    if(!field){
      const scope=records?'执行记录':'工作流';
      find('#flow-title').insertAdjacentHTML('afterend',`<div class="search-wrap flow-search">${icon('search')}
        <input class="search" role="searchbox" aria-label="搜索${scope}" aria-keyshortcuts="Meta+f Control+f" aria-describedby="flow-hint"
          placeholder="${records?'搜索任务名称或工作流':'搜索名称、目标或步骤'}" autocomplete="off" spellcheck="false">
        <span role="status"></span>
        <button class="subtle" type="button" aria-label="清空搜索">${icon('close')}</button>
      </div>`);
      field=find('.flow-search input');
      field.value=state.query||'';
      body.innerHTML='<p class="flow-intro" id="flow-hint"></p><div class="flow-results"></div>';
    }
    const clear=find('.flow-search button'),count=find('.flow-search [role=status]');
    const hint=find('#flow-hint'),results=find('.flow-results');
    function filter(){
      state.query=field.value;
      const words=normalize(state.query.trim()).split(/\s+/);
      const matches=rows.filter(row=>words.every(word=>row.index.includes(word)));
      clear.hidden=!state.query;
      const countText=state.query?matches.length+' / '+rows.length:'共 '+rows.length+' 项';
      if(count.textContent!==countText)count.textContent=countText;
      const enter=records?'按回车打开第一条记录，按 ↓ 选择记录。':'按回车查看第一项的手册，按 ↓ 选择工作流。';
      const intro=records?'':'复制调用会按需更新手册并复制指令。分阶段执行可逐步核对和保存成果。';
      hint.textContent=matches.length?(state.query?enter:intro):'';
      const sameOrder=matches.length===visible.length&&matches.every((r,i)=>r.id===visible[i].id);
      if(sameOrder&&results.firstChild&&matches.every((r,i)=>r.html===visible[i].html))return false;
      if(!matches.length){
        results.innerHTML=`<div class="flow-empty"><h3>没有匹配的${records?'执行记录':'工作流'}</h3>
          <p>请更换关键词或清空搜索。</p><button type="button">清空搜索</button></div>`;
        results.querySelector('button').onclick=()=>clear.click();
      }else if(sameOrder){
        matches.forEach((row,i)=>{
          if(row.html!==visible[i].html)results.children[i].outerHTML=row.html;
        });
      }else{
        results.innerHTML=matches.map(row=>row.html).join('');
      }
      visible=matches;
      return true;
    }
    clear.onclick=()=>{field.value='';field.oninput();field.focus()};
    field.oninput=()=>{
      filter();body.scrollTop=0;message();
      if(pending?.readButton)finish();
    };
    field.onkeydown=e=>{
      if(e.isComposing||e.keyCode===229||e.altKey||e.metaKey||e.ctrlKey||pending)return;
      if(e.key==='Enter'){
        e.preventDefault();
        if(!e.repeat)results.querySelector('[data-flow=read],[data-run=read]')?.click();
      }else if(e.key==='ArrowDown'){
        e.preventDefault();
        results.querySelector('button:enabled')?.focus();
      }
    };
    if(!filter())return;
    const id=selectedId||state.id;
    const row=[...results.children].find(el=>id&&(el.dataset.flowId===id||el.dataset.runId===id));
    body.scrollTop=state.top||0;
    if(row&&id===state.id&&state.offset!=null)body.scrollTop+=row.getBoundingClientRect().top-body.getBoundingClientRect().top-state.offset;
    if(!focus)return;
    const command=!id&&state.op&&find('header [data-'+(records?'run':'flow')+'="'+state.op+'"]');
    if(row){
      const target=records?row:row.querySelector(`[data-flow="${state.op}"]:enabled`)||row.querySelector('button:enabled');
      target.focus({preventScroll:true});
      const bounds=body.getBoundingClientRect(),rect=target.getBoundingClientRect();
      if(rect.top<bounds.top||rect.bottom>bounds.bottom)target.scrollIntoView({block:'nearest'});
    }else if(command){
      command.focus({preventScroll:true});
    }else if(document.activeElement!==field){
      const cursor=state.cursor;
      field.focus({preventScroll:true});
      if(cursor)field.setSelectionRange(...cursor);
    }
  }
  function list(text='',selectedId,updating=false){
    const records=workflows(),focus=!updating||panel.contains(document.activeElement);
    const empty=`<div class="flow-empty">${icon('workflow')}<h3>还没有工作流</h3>
      <p>选择技能并安排执行顺序和条件。保存后，应用会在本机生成工作流手册。</p>${newButton}</div>`;
    back=null;
    if(updating&&!records.length&&!find('.flow-search'))return;
    if(!updating||!records.length||!find('.flow-search'))
      screen('工作流',button('runs',icon('recent')+'执行记录','subtle')+(records.length?newButton:''),records.length?'':empty);
    if(text)message(text);
    if(!records.length){
      browsing=flows;
      if(focus)find('[data-flow=new]').focus({preventScroll:true});
      return;
    }
    const library=view();
    const rows=records.map(w=>{
      const deep=w.mode==='deep';
      const names=[w.name,w.goal],blocked=[];
      for(const [i,step] of w.steps.entries()){
        names.push(step.label);
        if(deep)continue;
        const item=library.byId.get(step.skillId);
        const skill=item?.repoId===repoId?item:null;
        const reason=selectionProblem(skill,library,'all','copy');
        names.push(skill?.displayName,skill?.name);
        if(reason)blocked.push(`第 ${i+1} 步「${skill?.displayName||skill?.name||step.label}」${reason}`);
      }
      const unavailable=blocked.length>0;
      const fix='请编辑步骤或在恢复技能后重新扫描。';
      const warning=blocked.length>1?
        `<details class="notice flow-issues"><summary>${blocked.length} 个步骤不可用。${fix}</summary>
          <ul>${blocked.map(issue=>`<li>${esc(issue)}</li>`).join('')}</ul></details>`:
        unavailable?`<p class="notice">${esc(blocked[0])}。${fix}</p>`:'';
      return {
        id:w.id,
        index:normalize(names.join(' ')),
        html:`<article data-flow-id="${esc(w.id)}" aria-label="${esc(w.name)}">
          <div class="flow-summary"><h3>${esc(w.name)}</h3><span>${deep?'独立包':'引用原技能'} · ${w.steps.length} 步</span></div>
          <p>${esc(w.goal)}</p>
          ${warning}
          <div class="flow-tools">
            ${unavailable?button('edit','编辑步骤','flow-copy'):''}
            ${button('copy',icon('copy')+'复制调用',unavailable?'subtle':'flow-copy',unavailable)}
            ${button('run','分阶段执行',unavailable?'subtle':'',unavailable)}
            ${button('read','查看手册','subtle')}
            ${deep?button('rebuild','重新整合','subtle'):unavailable?'':button('edit','编辑','subtle')}
            ${button('locate',native?'在访达中显示':'复制目录路径','subtle')}
            ${button('remove','移除','subtle flow-remove')}
          </div></article>`
      };
    });
    browse(flows,rows,focus,selectedId);
    if(text&&selectedId&&flows.query&&!visible.some(row=>row.id===selectedId))
      message(text+'已保存的工作流不在当前搜索结果中。');
  }
  function update(){
    if(back||integration)return;
    if(pending){updatePending=true;return}
    remember();
    list('',null,true);
  }
  function focusSearch(){
    if(integration||resume||pending)return false;
    const field=find('.flow-search input,.wf-detail [type=search]');
    if(!field||!field.getClientRects().length)return false;
    field.focus();field.select();
    return true;
  }
  function edit(record,items=[],adopted=false){
    const draft=record||{repoId,name:'',goal:'',steps:items.map(s=>({skillId:s.id,label:s.displayName||s.name,purpose:'',condition:''}))};
    screen(record?.id?'编辑工作流':'新建工作流',button('integrate',icon('integrate')+'用 Codex 整合…'),
      '<div class="flow-editor"></div>',
      button('back','返回工作流','subtle')+button('save','保存工作流','primary'));
    editor=mountWorkflowEditor(find('.flow-editor'),{
      draft:structuredClone(draft),skills:skillList(),preview:data=>call({...data,repoId,op:'preview'})
    });
    if(adopted){editor.dirty=()=>true;message('已采用建议。可以继续编辑，保存后生效。')}
    back=()=>list();
    body.querySelector('input')?.focus({preventScroll:true});
  }
  function navigate(next,cancelled=()=>{},discarded=next){
    if(integration){integration.warn();cancelled();return}
    if(pending){message('操作正在进行，请稍后再切换页面。');cancelled();return}
    if(resume){find('[data-flow=stay]').focus();cancelled();return}
    if(!editor?.dirty()){next();return}
    const original=footer.innerHTML,head=find('.flow-head-actions');
    footer.innerHTML='<span>放弃未保存的修改？</span>'+button('stay','继续编辑')+button('discard','放弃修改','flow-remove');
    find('[data-flow=stay]').focus();
    body.inert=head.inert=true;
    resume=(discard=false)=>{
      footer.innerHTML=original;
      body.inert=head.inert=false;
      resume=null;
      if(!discard){
        (lastField?.isConnected?lastField:editor.target||find('[data-flow=save]'))?.focus();
        cancelled();
      }
    };
    find('[data-flow=stay]').onclick=()=>resume();
    find('[data-flow=discard]').onclick=()=>{resume(true);editor=null;discarded()};
  }
  function escape(){
    if(integration){integration.escape();return}
    if(resume){resume();return}
    const field=find('.flow-search input');
    if(field?.value){find('.flow-search button').click();return}
    navigate(back?()=>perform(back):onExit);
  }
  function restoreEditor(){
    host.replaceChildren(panel);
    integration=null;
    find('[data-flow=integrate]')?.focus({preventScroll:true});
  }
  const runs=workflowRuns({body,action,repoId,native,copy,reveal,esc,icon,list,message,
    show({title,actions='',content,buttons='',returnTo,field,heading,records,selectedId}){
      screen(title,actions,content,buttons,heading);
      back=returnTo;
      if(records?.length)browse(runList,records,true,selectedId);
      else if(field){
        editor={target:find(field),dirty:()=>[...body.querySelectorAll('input,textarea,select')].some(el=>
          el.tagName==='SELECT'?el.selectedIndex!==0:el.value!==el.defaultValue)};
        editor.target.focus({preventScroll:true});
      }else if(!heading){
        if(records)browsing=runList;
        find('footer button,header button')?.focus({preventScroll:true});
      }
    }
  });
  form.onsubmit=e=>e.preventDefault();
  form.addEventListener('focusin',e=>{
    if(browsing)remember(e.target);
    else if(body.contains(e.target))lastField=e.target;
  });
  body.addEventListener('keydown',e=>{
    if(!e.target.matches('button'))return;
    const item=e.target.closest('[data-stage],[data-flow-id],[data-run-id]');
    if(!item||e.altKey||e.metaKey||e.ctrlKey||e.isComposing||e.keyCode===229||pending)return;
    const items=[...body.querySelectorAll('[data-stage],[data-flow-id],[data-run-id]')];
    const index=items.indexOf(item);
    const moves={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:items.length-1};
    if(!Object.hasOwn(moves,e.key))return;
    e.preventDefault();
    if(browsing&&index===0&&e.key==='ArrowUp'){find('.flow-search input').focus();return}
    const next=items[moves[e.key]];
    if(!next)return;
    if(next.matches('button'))next.focus();
    else (next.querySelector('[data-flow="'+e.target.dataset.flow+'"]:enabled')||next.querySelector('button:enabled')).focus();
  });
  function finish(){
    pending=null;
    form.inert=false;
    form.removeAttribute('aria-busy');
    if(updatePending){updatePending=false;update()}
  }
  async function perform(task,readButton){
    const request={readButton};
    pending=request;
    const current=()=>pending===request;
    form.setAttribute('aria-busy','true');
    message();
    try{await task(current)}
    catch(error){
      if(!current())return;
      message(error.message,true);
      if(form.inert){
        form.inert=false;
        (removal?find('[data-flow=back]'):lastField||find('[data-flow=save]'))?.focus();
      }
    }
    finally{if(current())finish()}
  }
  panel.onclick=async e=>{
    const b=e.target.closest('button[data-flow],button[data-run]');
    if(!b)return;
    if(pending?.readButton&&pending.readButton!==b)finish();
    if(pending||!b.isConnected)return;
    if(browsing)remember(!e.detail&&document.activeElement.matches('.flow-search input')?document.activeElement:b);
    const op=b.dataset.flow;
    if(op==='back'||b.dataset.run==='back'){escape();return}
    if(op==='new'){edit();return}
    if(op==='integrate'){
      const draft=editor.value();
      if(!draft.goal.trim()||!draft.steps.length){
        message('请先填写工作流目标并选择至少一个技能。名称可以由模型建议。',true);
        return;
      }
      message();
      integration=openIntegration({host,draft,skills:skillList(),action,esc,restoreEditor,
        adopt:result=>edit(result,[],true),
        saved:result=>perform(async()=>{
          form.inert=true;
          try{await refresh();list('已保存独立技能包，原技能保持不变。',result.id)}
          catch(e){list();message('独立包已保存，列表更新失败。'+e.message,true)}
        })
      });
      return;
    }
    const id=b.closest('[data-flow-id]')?.dataset.flowId;
    const record=workflows().find(w=>w.id===id);
    if(op==='edit'){edit(record);return}
    if(op==='rebuild'){
      edit({repoId,name:'',goal:record.goal,steps:record.sources.map(s=>({skillId:s.id,label:s.name,purpose:'',condition:''}))});
      message('已载入来源清单。请核对当前技能，再用 Codex 整合并另存新版本。');
      return;
    }
    if(op==='remove'){
      screen('移除工作流','','<p>确定移除「'+esc(record.name)+'」？'+(record.mode==='deep'?'总手册和专用子技能':'手册')+'会移入本机备份，原技能保持不变。执行记录和成果会保留，原任务无法继续执行。</p>',
        button('back','取消')+button('confirm','移除工作流','flow-remove'));
      removal=key(record);
      back=()=>list();
      find('[data-flow=back]').focus();
      return;
    }
    await perform(async current=>{
      if(op==='runs'){
        await runs.records();
      }else if(op==='run'||b.dataset.run){
        await runs.handle(b,record,current);
      }else if(op==='save'||op==='confirm'){
        const saving=op==='save';
        const data=saving?{...editor.value(),repoId,op:'save'}:{...removal,op:'remove'};
        form.inert=true;
        const result=await call(data);
        editor=null;
        const outcome=saving?'已保存工作流和总手册。':'已移除工作流，成员技能仍在原处。';
        try{await refresh();list(outcome,result.id)}
        catch(e){list();message(outcome+'列表更新失败。'+e.message,true)}
      }else if(op==='copy'){
        let result;
        try{result=await call({...key(record),op:'copy'})}
        catch(error){
          try{await refresh();list()}
          catch(refreshError){throw Error(error.message+'。列表更新失败。'+refreshError.message)}
          throw error;
        }
        await copy(result.text);
        message('已复制调用指令。粘贴到 Agent 后填写任务即可。');
      }else if(op==='read'){
        const result=await call({...key(record),op:'read'});
        if(!current())return;
        screen(record.name,'','<pre class="flow-manual" tabindex="0"></pre>',button('back','返回工作流'));
        find('.flow-manual').textContent=result.manual;
        if(record.mode==='deep')body.insertAdjacentHTML('beforeend',packageDetails(result,record,esc));
        find('.flow-manual').focus({preventScroll:true});
        back=()=>list();
      }else if(op==='locate'){
        await reveal(record.path);
        if(!native)message('已复制工作流文件夹路径。');
      }
    },op==='read'||b.dataset.run==='read'?b:null);
  };
  if(seed)edit(null,seed);
  else if(recordPosition){
    screen('执行记录',button('back','返回工作流','subtle'),'');
    back=()=>list();
    perform(()=>runs.records());
    message('正在读取执行记录…');
  }else list();
  return {repoId,navigate,escape,update,focusSearch,position(){
    remember();
    return browsing===runList?{...flows,records:{...runList}}:{...flows};
  }};
}
