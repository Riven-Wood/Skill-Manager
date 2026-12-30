import {openIntegration,packageDetails} from './workflow-integration.mjs';
import {mountWorkflowEditor} from './workflow-editor.mjs';
import {workflowRuns} from './workflow-runs.mjs';
import {selectionProblem} from './selection.mjs';

export function openWorkflows({host,onExit,repoId,seed,view,action,refresh,copy,reveal,native,esc,icon}){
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
  let editor=null,pending=false,back=null,integration=null,resume=null;
  const call=request=>action('workflow',[request]);
  const workflows=()=>(view().state.workflows||[]).filter(w=>w.repoId===repoId);
  const button=(op,label,cls='')=>`<button type="button" data-flow="${op}" class="${cls}">${label}</button>`;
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
    editor=null;
    const header=find('header');
    header.classList.toggle('run-heading',!!heading);
    header.innerHTML=heading||`<h2 id="flow-title">${esc(title)}</h2><div class="flow-head-actions">${actions}</div>`;
    body.innerHTML=content;
    body.scrollTop=0;
    footer.innerHTML=buttons;
    footer.hidden=!buttons;
    message();
  }
  function list(text='',selectedId){
    const records=workflows(),skills=new Map(skillList().map(s=>[s.id,s]));
    back=null;
    screen('工作流',button('runs',icon('recent')+'执行记录','subtle')+(records.length?newButton:''),records.length?
      `<p class="flow-intro">复制调用可将整个任务交给 Agent。需要逐步核对和保存成果时，请选择分阶段执行。</p>`+
      records.map(w=>{
        const deep=w.mode==='deep';
        const blocked=deep?[]:w.steps.flatMap((step,i)=>{
          const s=skills.get(step.skillId);
          const reason=s?s.reason:'已移除或不可用';
          return reason?[`第 ${i+1} 步「${s?.displayName||s?.name||step.label}」${reason}`]:[];
        });
        return `<article data-flow-id="${esc(w.id)}">
          <div class="flow-summary"><h3>${esc(w.name)}</h3><span>${deep?'独立包':'引用原技能'} · ${w.steps.length} 步</span></div>
          <p>${esc(w.goal)}</p>
          ${blocked.length?`<p class="notice">${esc(blocked.join('，'))}。请编辑步骤或恢复技能。</p>`:''}
          <div class="flow-tools">
            ${button('copy',icon('copy')+'复制调用','flow-copy')}
            ${button('run','分阶段执行')}
            ${button('read','查看手册','subtle')}
            ${deep?button('rebuild','重新整合','subtle'):button('edit','编辑','subtle')}
            ${button('locate',native?'在访达中显示':'复制目录路径','subtle')}
            ${button('remove','移除','subtle flow-remove')}
          </div></article>`;
      }).join(''):
      `<div class="flow-empty">${icon('network')}<h3>让技能按需参与任务</h3>
        <p>选择技能，安排执行顺序和条件。保存后，应用会生成一份可以直接调用的工作流手册。</p>${newButton}</div>`);
    if(text)message(text);
    const target=[...body.querySelectorAll('article')].find(el=>el.dataset.flowId===selectedId);
    target?.scrollIntoView({block:'nearest'});
    target?.querySelector('button')?.focus({preventScroll:true});
  }
  function edit(record,items=[],adopted=false){
    const draft=record||{repoId,name:'',goal:'',steps:items.map(s=>({skillId:s.id,label:s.displayName||s.name,purpose:'',condition:''}))};
    screen(record?.id?'编辑工作流':'新建工作流',button('integrate',icon('network')+'一键整合','primary'),
      '<div class="flow-editor"></div>',
      button('back','返回工作流','subtle')+button('save','保存工作流','primary'));
    editor=mountWorkflowEditor(find('.flow-editor'),{
      draft:structuredClone(draft),skills:skillList(),preview:data=>call({...data,repoId,op:'preview'})
    });
    if(adopted){editor.dirty=()=>true;message('已采用建议。可以继续编辑，保存后生效。')}
    back=()=>list('',record?.id);
    body.querySelector('input')?.focus({preventScroll:true});
  }
  function navigate(next,cancelled=()=>{}){
    if(integration){integration.warn();cancelled();return}
    if(pending){message('操作正在进行，请稍后再切换页面。');cancelled();return}
    if(resume){find('[data-flow=stay]').focus();cancelled();return}
    if(!editor?.dirty()){next();return}
    const original=footer.innerHTML,active=document.activeElement,head=find('.flow-head-actions');
    footer.innerHTML='<span>放弃未保存的修改？</span>'+button('stay','继续编辑')+button('discard','放弃修改','flow-remove');
    find('[data-flow=stay]').focus();
    body.inert=head.inert=true;
    resume=(discard=false)=>{
      footer.innerHTML=original;
      body.inert=head.inert=false;
      resume=null;
      if(!discard){
        (body.contains(active)?active:editor.target||find('[data-flow=save]'))?.focus({preventScroll:true});
        cancelled();
      }
    };
    find('[data-flow=stay]').onclick=()=>resume();
    find('[data-flow=discard]').onclick=()=>{resume(true);editor=null;next()};
  }
  function escape(){
    if(integration){integration.escape();return}
    if(resume){resume();return}
    navigate(back||onExit);
  }
  function restoreEditor(){
    host.replaceChildren(panel);
    integration=null;
    find('[data-flow=integrate]')?.focus({preventScroll:true});
  }
  const runs=workflowRuns({body,action,repoId,native,copy,reveal,esc,icon,list,message,
    show({title,actions='',content,buttons='',returnTo,field,heading}){
      screen(title,actions,content,buttons,heading);
      back=returnTo;
      if(field){
        editor={target:find(field),dirty:()=>[...body.querySelectorAll('input,textarea,select')].some(el=>
          el.tagName==='SELECT'?el.selectedIndex!==0:el.value!==el.defaultValue)};
        editor.target.focus({preventScroll:true});
      }
    }
  });
  form.onsubmit=e=>e.preventDefault();
  body.addEventListener('keydown',e=>{
    const button=e.target.closest('[data-stage]');
    if(!button||e.altKey||e.metaKey||e.ctrlKey||pending)return;
    const steps=body.querySelectorAll('[data-stage]');
    const position=Number(button.dataset.stage);
    const moves={ArrowDown:position+1,ArrowUp:position-1,Home:0,End:steps.length-1};
    if(!Object.hasOwn(moves,e.key))return;
    e.preventDefault();
    steps[moves[e.key]]?.focus();
  });
  panel.onclick=async e=>{
    const b=e.target.closest('button[data-flow],button[data-run]');
    if(!b||pending||!b.isConnected)return;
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
        saved:async result=>{
          pending=true;form.inert=true;
          try{await refresh();list('已保存独立技能包，原技能保持不变。',result.id)}
          catch(e){list();message('独立包已保存，列表更新失败。'+e.message,true)}
          finally{pending=false;form.inert=false}
        }
      });
      return;
    }
    const id=b.closest('[data-flow-id]')?.dataset.flowId;
    const record=workflows().find(w=>w.id===id);
    if(op==='edit'){edit(record);return}
    if(op==='rebuild'){
      edit({repoId,name:'',goal:record.goal,steps:record.sources.map(s=>({skillId:s.id,label:s.name,purpose:'',condition:''}))});
      message('已载入来源清单。请核对当前技能并点击“一键整合”，另存新版本。');
      return;
    }
    if(op==='remove'){
      screen('移除工作流','','<p>确定移除「'+esc(record.name)+'」？'+(record.mode==='deep'?'总手册和专用子技能':'手册')+'会移入本机备份，原技能保持不变。执行记录和成果会保留，原任务无法继续执行。</p>',
        button('back','取消')+button('confirm','移除工作流','flow-remove'));
      footer.dataset.flowId=record.id;
      back=()=>{delete footer.dataset.flowId;list('',record.id)};
      find('[data-flow=back]').focus();
      return;
    }
    pending=true;
    form.setAttribute('aria-busy','true');
    message();
    try{
      if(op==='run'||op==='runs'||b.dataset.run){
        await runs(b,record);
      }else if(op==='save'||op==='confirm'){
        const saving=op==='save';
        const data=saving?{...editor.value(),repoId,op:'save'}:{...key(record),op:'remove'};
        form.inert=true;
        const result=await call(data);
        delete footer.dataset.flowId;
        editor=null;
        const outcome=saving?'已保存工作流和总手册。':'已移除工作流，成员技能仍在原处。';
        try{await refresh();list(outcome,result.id)}
        catch(e){list();message(outcome+'列表更新失败。'+e.message,true)}
      }else if(op==='copy'){
        const result=await call({...key(record),op:'copy'});
        await copy(result.text);
        message('已复制调用指令。粘贴到 Agent 后填写任务即可。');
      }else if(op==='read'){
        const result=await call({...key(record),op:'read'});
        screen(record.name,'','<pre class="flow-manual"></pre>',button('back','返回工作流'));
        find('.flow-manual').textContent=result.manual;
        if(record.mode==='deep')body.insertAdjacentHTML('beforeend',packageDetails(result,record,esc));
        back=()=>list('',record.id);
      }else if(op==='locate'){
        await reveal(record.path);
        if(!native)message('已复制工作流文件夹路径。');
      }
    }catch(error){
      if(op==='copy'){
        try{await refresh();list('',id)}
        catch(refreshError){message(error.message+'。列表更新失败。'+refreshError.message,true);return}
      }
      message(error.message,true);
    }finally{
      pending=false;
      form.inert=false;
      form.removeAttribute('aria-busy');
    }
  };
  if(seed)edit(null,seed);
  else list();
  return {navigate,escape,isList:()=>!back&&!pending&&!integration};
}
