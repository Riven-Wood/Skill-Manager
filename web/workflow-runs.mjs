const formats={md:'Markdown',txt:'纯文本',docx:'Word',pdf:'PDF',xlsx:'Excel',csv:'CSV',json:'JSON'};
const number=i=>String(i+1).padStart(2,'0');
const date=time=>new Date(time).toLocaleString('zh-CN',{hour12:false});
const button=(op,label,cls='')=>`<button type="button" data-run="${op}" class="${cls}">${label}</button>`;
const back=label=>button('back',label,'subtle');

export function workflowRuns({body,action,repoId,native,copy,reveal,esc,icon,list,message,show}){
  let actions={},fromRecords=false;
  function page(props,handlers){
    actions=handlers;
    show(props);
  }
  const call=(op,data={})=>action('workflowRun',[{op,repoId,...data}]);
  const folder=(path,name)=>`<button type="button" data-run="locate" data-dir="${esc(path)}" class="subtle run-link">
    ${icon('folder')}${native?'在访达中显示'+name:'复制'+name+'路径'}</button>`;
  async function save(op,data){
    body.inert=true;
    try{return await call(op,data)}
    finally{body.inert=false}
  }
  function setup(flow){
    fromRecords=false;
    const options=Object.entries(formats).map(([ext,name])=>`<option value="${ext}">${name} (.${ext})</option>`).join('');
    page({title:'分阶段执行',field:'[name=task]',returnTo:()=>list(),
      content:`<div class="run-setup">
        <h3>${esc(flow.name)} · ${flow.steps.length} 步</h3>
        <p class="muted">每步成果都单独保存在本机，核对后再交给下一步。</p>
        <label>任务说明<textarea name="task" rows="5" required placeholder="这次要完成什么？有哪些具体要求？"></textarea></label>
        <label>任务名称（选填）<input name="title" maxlength="80" placeholder="${esc(flow.name)}"></label>
        <details class="run-plans"><summary>设置每步的材料和成果格式（可选）</summary>
          <p class="muted">各步都会使用任务说明和最近确认的成果。默认保存为 Markdown 文本，开始该步后再放入所需材料。</p>
          ${flow.steps.map((s,i)=>`<details data-plan="${i}" name="phase-settings" ${i===0?'open':''}>
            <summary>${i+1}　${esc(s.label)}<span>Markdown</span></summary>
            ${s.condition?`<p class="muted">执行条件　${esc(s.condition)}</p>`:''}
            <div class="run-pair">
              <label>要查看的部分<input name="parts" maxlength="500"></label>
              <label>交付要求<input name="deliverable" maxlength="500"></label>
              <label>必备材料（每行一个文件名，最多 10 个）<textarea name="required" rows="2" placeholder="请保留扩展名，无需填写路径"></textarea></label>
              <label>成果格式<select name="format">${options}</select></label>
            </div>
          </details>`).join('')}
        </details></div>`,
      buttons:back('返回工作流')+button('create','创建执行记录','primary')
    },{
      create:async()=>{
        const task=body.querySelector('[name=task]');
        if(!task.value.trim()){task.focus();throw Error('请填写本次任务说明。')}
        if(task.value.length>32000){task.focus();throw Error('任务说明请控制在 32000 字以内。')}
        const plans=[...body.querySelectorAll('[data-plan]')].map(el=>{
          const value=name=>el.querySelector('[name='+name+']').value.trim();
          return {parts:value('parts'),deliverable:value('deliverable'),format:value('format'),
            required:value('required').split('\n').map(s=>s.trim()).filter(Boolean)};
        });
        const run=await save('create',{workflowId:flow.id,workflowRevision:flow.revision,
          title:body.querySelector('[name=title]').value.trim(),task:task.value,plans});
        detail(run);
      }
    });
    for(const box of body.querySelectorAll('[data-plan]')){
      box.oninput=()=>{
        const count=box.querySelector('[name=required]').value.split('\n').filter(v=>v.trim()).length;
        const name=formats[box.querySelector('[name=format]').value];
        box.querySelector('summary span').textContent=count?count+' 份材料 · '+name:name;
      };
    }
  }
  async function records(selected){
    const {runs}=await call('list');
    page({title:'执行记录',returnTo:()=>list(),actions:button('list','返回工作流','subtle'),selectedId:selected,
      records:runs.map(r=>({
        id:r.id,
        index:[r.title,r.workflowName].join(' ').normalize('NFKC').toLowerCase(),
        html:`
        <button type="button" data-run="read" data-run-id="${esc(r.id)}" class="run-record">
          <span><b>${esc(r.title)}</b><small>${esc(r.workflowName)} · ${date(r.createdAt)} 创建${r.removed?' · 工作流已移除':''}</small></span>
          <span>${r.removed?'查看记录':r.completed?'上次已完成 · 查看成果':'上次停在第 '+(r.current+1)+' 步'}</span>
        </button>`
      })),
      content:runs.length?'':`<div class="flow-empty">${icon('recent')}<h3>暂无执行记录</h3>
        <p>在工作流中选择“分阶段执行”后，可以在这里接着完成任务或查找成果。</p></div>`
    },{
      list:()=>list(),read:async (b,current)=>{
        const run=await call('read',{id:b.dataset.runId});
        if(!current())return;
        fromRecords=true;
        detail(run);
      }
    });
  }
  function status(run,step,index){
    if(index===run.changedIndex)return '待复核';
    if(run.changedIndex!=null&&index>run.changedIndex&&step.status!=='pending')return '等待复核';
    if(step.status==='skipped')return '已跳过';
    if(step.status==='confirmed')return '已确认';
    if(run.removed)return step.status==='active'?'已中止':'';
    if(index!==run.current)return step.condition?'可选':'';
    if(step.issue||run.issue)return '待处理';
    if(step.status==='pending')return '待开始';
    return step.hasOutput?'待核对':'进行中';
  }

  function fileRow(label,names,state,dir,kind,done,prompt=false){
    const action=(native?'在访达中显示':'复制')+kind+'文件夹'+(native?'':'路径');
    const row=`<span class="run-role">${label}</span>
      <span class="run-filenames">${names.map(name=>`<span>${icon('skill')}<span>${esc(name)}</span></span>`).join('')}</span>
      <span class="run-file-status${done?' healthy':''}">${prompt?(native?'在访达中显示':'复制路径'):state}</span>`;
    if(!dir)return `<div class="run-file">${row}</div>`;
    return `<button type="button" class="run-file${prompt?' prompt-file':''}" data-run="locate" data-dir="${esc(dir)}" title="${action}">
      ${row}<span class="run-file-open">${icon('folder')}<span class="sr-only">${action}</span></span></button>`;
  }

  function detail(run,index=run.changedIndex??Math.min(run.current,run.total-1),preview=null){
    const step=run.steps[index],active=step.status==='active',pending=step.status==='pending';
    const prior=run.steps.slice(0,index).findLast(s=>s.status==='confirmed');
    const file='成果.'+step.format,canPaste=['md','txt','csv','json'].includes(step.format);
    const issues=[...new Set([run.issue,step.issue].filter(Boolean))];
    const ready=active&&!step.hasOutput&&!issues.length&&!run.removed;
    const title=number(index)+'　'+esc(step.label);
    const request=(op,data={})=>call(op,{id:run.id,revision:run.revision,index,...data});
    const refresh=async()=>{
      const next=await call('read',{id:run.id});
      detail(next,next.changedIndex??(next.current===run.current?index:undefined));
    };
    const returnTo=()=>detail(run,index);
    if(preview)return review(preview);

    const progress=run.completed?'已完成':run.changedIndex!=null||run.current>=run.total?'待复核':
      run.total>5?'第 '+(run.current+1)+' / '+run.total+' 步':'';
    const notices=issues.map(issue=>`<p class="notice">${esc(issue)}</p>`).join('');
    const output=active||step.status==='confirmed';
    const rows=[];
    if(step.status!=='skipped'){
      if(prior&&index<=(run.changedIndex??run.current)){
        rows.push(fileRow('前序成果',[prior.label],'已确认',prior.path,'前序阶段',true));
      }
      if(step.required.length){
        const materialState=step.inputsReady?'已就绪':pending?'开始后添加':'待核对';
        rows.push(fileRow('所需材料',step.required,materialState,step.materialsDir,'材料',step.inputsReady,active&&!step.inputsReady));
      }
      const approved=step.status==='confirmed'&&(run.changedIndex==null||index<run.changedIndex);
      rows.push(fileRow('本步成果',[file],approved?'已确认':step.hasOutput?'待核对':'待提交',step.path,'阶段',approved));
    }
    const files=rows.length?`<div class="run-files">${rows.join('')}</div>`:'';
    const actions=[
      step.canBegin&&button('begin','开始本阶段','primary'),
      ready&&button('copy',icon('copy')+'复制本步指令','primary'),
      ready&&canPaste&&button('paste','粘贴文本成果'),
      output&&step.hasOutput&&button('review',active||run.changedIndex===index?'核对成果':'查看成果','primary'),
      step.canSkip&&button('skip','跳过本步','subtle')
    ].filter(Boolean).join('');
    let next='';
    if(active&&step.required.length&&!step.inputsReady&&!run.issue){
      next='把文件放入材料文件夹后，点「刷新核对」。';
    }else if(ready&&!canPaste){
      next='将成果保存到本步文件夹后，点击「刷新核对」。';
    }else if(pending&&index>run.current&&!run.removed){
      next='请先处理第 '+(run.current+1)+' 步。';
    }
    const description=step.status==='skipped'?'<p>本步已跳过，后续步骤会沿用最近一次确认的成果。</p>':`
      ${step.condition?`<p class="run-condition">执行条件　${esc(step.condition)}</p>`:''}
      ${step.purpose&&!step.usesDescription&&step.purpose.trim()!==step.label.trim()?`<p>${esc(step.purpose)}</p>`:''}
      ${step.parts?`<p>${esc(step.parts)}</p>`:''}
      ${step.deliverable?`<p>交付要求　${esc(step.deliverable)}</p>`:''}`;
    const expanded=`<section id="run-detail" aria-labelledby="run-label-${index}">
        ${description}${notices}${files}
        ${next?`<p class="run-hint">${esc(next)}</p>`:''}
        ${actions?`<div class="run-primary">${actions}</div>`:''}
      </section>`;
    const stages=run.steps.map((item,i)=>{
      const selected=i===index,text=status(run,item,i);
      const current=i===(run.changedIndex??run.current);
      const done=item.status==='confirmed'&&(run.changedIndex==null||i<run.changedIndex);
      return `<li class="run-node${selected?' chosen':''}${done?' done':''}">
        <div class="run-step-head">
          <button type="button" data-run="stage" data-stage="${i}" aria-expanded="${selected}"
            ${selected?'aria-controls="run-detail" aria-disabled="true"':''} ${current?'aria-current="step"':''}>
            <span class="run-index">${done?icon('step-done')+'<span class="sr-only">第 '+(i+1)+' 步</span>':i+1}</span>
            <strong id="run-label-${i}">${esc(item.label)}</strong>
            ${text?`<span class="run-state${item.issue||i===run.changedIndex?' notice':''}">${text}</span>`:''}
            ${selected?'':icon('step-next')}
          </button>
          ${selected&&(item.number||item.history.length||item.canRerun)?
            `<button type="button" class="subtle run-more" data-run="more" title="步骤详情、手册和历史文件" aria-label="更多步骤操作">${icon('more')}</button>`:''}
        </div>${selected?expanded:''}</li>`;
    }).join('');
    page({returnTo:fromRecords?()=>records():()=>list(),
      heading:`<button type="button" data-run="list" class="subtle" title="返回工作流" aria-label="返回工作流">${icon('back')}</button>
        <h2 id="flow-title" title="${esc(run.title)}">${esc(run.title)}</h2>
        <span class="run-info" role="status">${progress}</span>
        ${button('task','任务详情','subtle')}
        <div class="flow-head-actions">${button('records',icon('recent')+'执行记录','subtle')}${button('refresh',icon('refresh')+'刷新核对','subtle')}</div>`,
      content:`${run.removed?'<p class="notice">原工作流已移除，仍可查看执行记录和成果。</p>':''}
        <ol class="run-timeline" aria-label="执行步骤">${stages}</ol>`
    },{
      list:()=>list(),records:()=>records(run.id),refresh,
      stage:b=>{
        if(Number(b.dataset.stage)===index)return;
        detail(run,Number(b.dataset.stage));
      },
      task:()=>page({title:'任务详情',returnTo,buttons:back('返回执行'),
        content:`<div class="run-edit"><h3>${esc(run.title)}</h3>
          <p class="muted">${esc(run.workflowName)} · ${date(run.createdAt)} 创建</p>
          <p>${esc(run.task||run.issue)}</p>
          <div>${folder(run.path,'任务文件夹')}<div class="mono">${esc(run.taskPath)}</div></div></div>`
      },{}),
      more:moreOptions,
      begin:async()=>detail(await request('begin')),
      skip:()=>decide('skip'),
      copy:async()=>{
        const result=await request('copy');
        run.revision=result.revision;
        await copy(result.text);
        message('已复制本步指令。请粘贴给 Agent，等成果保存后点击「刷新核对」。');
      },
      paste:()=>editOutput(),review:async()=>review(await request('review'))
    });
    const node=body.querySelector('.run-node.chosen');
    node.querySelector('[data-stage]').focus({preventScroll:true});
    const top=node.getBoundingClientRect().top-body.getBoundingClientRect().top;
    if(top+node.offsetHeight>body.clientHeight-12)body.scrollTop=Math.max(0,top-10);

    function moreOptions(){
      const history=step.history.length?`<h3>以往尝试</h3>${step.history.slice().reverse().map(h=>`
        <div><b>第 ${h.number} 次</b> ${folder(h.path,'文件夹')}
          <div class="mono">${esc(h.outputPath)}</div></div>`).join('')}`:'';
      page({title:'步骤详情',returnTo,buttons:back('返回阶段')+(step.canRerun?button('rerun','重跑本步'):''),
        content:`<div class="run-edit"><h3>${title}</h3>
          ${step.purpose?`<p>${esc(step.purpose)}</p>`:''}
          ${step.number?`<div><b>第 ${step.number} 次</b> ${folder(step.path,'阶段文件夹')}
            <div class="mono">${esc(step.outputPath)}</div></div>
            <div>${button('guide',icon('book')+'查看阶段手册')}</div>`:''}
          ${history}</div>`
      },{
        guide:async()=>{
          const guide=await request('guide');
          page({title:'阶段手册',returnTo,buttons:back('返回阶段'),
            content:`<pre class="flow-manual">${esc(guide.text)}</pre>`},{});
        },
        rerun:()=>decide('rerun')
      });
    }

    function decide(op){
      const skip=op==='skip';
      page({title:skip?'跳过本步？':'重新执行本步？',returnTo,
        content:`<div class="run-edit"><h3>${title}</h3>${skip?
          `<p>执行条件　${esc(step.condition)}</p><p>若条件不满足，可跳过这一步。已有文件会保留，后续步骤只使用此前已确认的成果。</p>`:
          '<p>应用会新建阶段文件夹，保留所有旧文件。本步和后续步骤需要重新执行和确认。</p>'}
          ${!skip&&step.required.length?'<p>本步所需材料请重新放入新文件夹。</p>':''}</div>`,
        buttons:back('取消')+button('approve',skip?'确认跳过':'确认重跑','primary')
      },{approve:async()=>detail(await request(op))});
    }

    function review(result){
      const external=result.truncated||typeof result.text!=='string';
      const changed=step.status==='confirmed'&&result.canConfirm;
      const editable=result.editable&&!external&&canPaste;
      page({title:'核对成果',returnTo,
        actions:button('refresh',icon('refresh')+'重新核对'),
        content:`<div class="run-edit">
          <h3>${title}${step.number>1?' · 第 '+step.number+' 次':''}</h3>
          <div class="run-reviewed-file">
            <span>${icon('skill')} ${esc(file)}</span><span>${date(result.mtimeMs)} 修改</span>
            ${folder(step.path,'阶段文件夹')}
          </div>
          ${result.issue?`<p class="notice">${esc(result.issue)}</p>`:''}
          ${external?`<p class="notice">${result.truncated?'这里只显示部分内容。':'此格式无法在应用内预览。'}请先在外部应用中打开文件，核对完整内容。</p>`:''}
          ${typeof result.text==='string'?'<pre class="flow-manual run-preview"></pre>':''}
          ${result.canConfirm?`<p class="${changed?'notice':'muted'}">${changed?'重新确认会保留旧文件，后续步骤需要重新执行。':index===run.total-1?'确认后，本次任务完成。':'确认后，下一步将使用当前版本。'}</p>`:''}
          <details><summary>文件信息</summary>
            <p class="muted">${result.size.toLocaleString('zh-CN')} 字节</p>
            <div class="mono">${esc(result.path)}</div>
          </details>
        </div>`,
        buttons:back('返回阶段')+(editable?button('edit','修改文本'):'')+
          (result.canConfirm?button('confirm',changed?'重新确认成果':'已核对，确认成果','primary'):'')
      },{
        refresh:async()=>{
          const next=await call('read',{id:run.id});
          const current=next.steps[index];
          if(!current.hasOutput||!['active','confirmed'].includes(current.status))return detail(next);
          const latest=await call('review',{id:next.id,revision:next.revision,index});
          detail(next,index,latest);
        },
        edit:()=>editOutput(result),
        confirm:async b=>{
          let next;
          try{next=await request('confirm',{stamp:result.stamp})}
          catch(error){
            b.disabled=true;
            const edit=b.parentNode.querySelector('[data-run=edit]');
            if(edit)edit.disabled=true;
            throw Error(error.message+' 请重新核对后再确认。');
          }
          detail(next);
        }
      });
      const preview=body.querySelector('.run-preview');
      if(preview)preview.textContent=result.text;
    }

    function editOutput(result){
      let leave=result?()=>review(result):returnTo;
      page({title:result?'修改文本成果':'粘贴文本成果',field:'[name=output]',returnTo:()=>leave(),
        content:`<div class="run-edit">
          <h3>${title}</h3>
          <p>${result?'修订稿会另存到新的阶段文件夹，原文件保留。本步需要重新确认，后续步骤需要重新执行。':
            '内容会保存为本次阶段文件夹中的“'+esc(file)+'”。保存后请核对并确认成果。'}</p>
          <div hidden class="run-conflict">${button('draft','复制未保存的正文')}</div>
          <label>成果正文<textarea name="output" rows="14" required></textarea></label>
        </div>`,
        buttons:back('取消')+button('write',result?'另存修订稿':'保存成果','primary')
      },{
        write:async b=>{
          if(!field.value.trim()){field.focus();throw Error('请先填写成果正文。')}
          if(new TextEncoder().encode(field.value).length>512*1024)throw Error('正文超过 512 KB，请在外部编辑后保存到阶段文件夹。');
          let next;
          try{next=await save('write',{id:run.id,revision:run.revision,index,text:field.value,stamp:result?.stamp??''})}
          catch(error){
            b.disabled=true;
            body.querySelector('.run-conflict').hidden=false;
            body.querySelector('[data-run=draft]').focus();
            leave=returnTo;
            throw Error(error.message+' 正文仍在这里。请先复制正文，再返回阶段刷新核对。');
          }
          detail(next);
          message('已保存文本，请核对成果后再确认。');
        },
        draft:async()=>{await copy(field.value);message('已复制未保存的正文。')}
      });
      const field=body.querySelector('[name=output]');
      if(result)field.defaultValue=result.text;
    }
  }
  async function handle(b,flow,current){
    if(b.dataset.flow==='run')return setup(flow);
    if(b.dataset.run==='locate'){
      await reveal(b.dataset.dir);
      if(!native)message('已复制文件夹路径。');
      return;
    }
    return actions[b.dataset.run](b,current);
  }
  return {records,handle};
}
