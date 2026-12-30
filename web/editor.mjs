const normalized=text=>text.replace(/\r\n?/g,'\n');

// Bound the work for a large pasted document. Show the entire changed span, including intermediate lines.
function differences(original,value,view) {
  const before=normalized(original).split('\n'),after=normalized(value).split('\n');
  let start=0,end=0;
  while(start<before.length&&before[start]===after[start])start++;
  while(end<Math.min(before.length,after.length)-start&&before.at(-1-end)===after.at(-1-end))end++;
  const mark=document.createElement('mark');
  mark.textContent=after.slice(start,after.length-end).join('\n')||
    (before.length===after.length&&start===after.length?'（无变化）':'（此处有删除或空行）');
  view.replaceChildren(after.slice(0,start).join('\n')+(start?'\n':''),mark,
    end?'\n'+after.slice(-end).join('\n'):'');
  view.scrollTop=Math.max(0,mark.offsetTop-24);
}

export function openEditor({skillId,name,documentData,sharing,request,action,copy,refresh,toast,correction,onSaved}) {
  const editor=document.createElement('dialog');
  editor.id='editor';
  editor.setAttribute('aria-labelledby','edit-heading');
  editor.innerHTML=`
    <header><h2 id="edit-heading">编辑技能正文</h2><span></span></header>
    ${sharing}
    <div class="edit-correction" hidden></div>
    <div class="drafts"><select aria-label="选择草稿"></select></div>
    <section id="compare" hidden>
      <strong>磁盘正文已变化，请核对标记的修改范围。</strong>
      <div class="versions"><div>原始版本<pre></pre></div><div>磁盘当前版本<pre></pre></div><div>本地草稿<pre></pre></div></div>
      <button data-edit="adopt">采用磁盘版本…</button>
      <span>请在下方合并修改，保存前将再次核对磁盘版本。</span>
    </section>
    <textarea class="code" name="body" spellcheck="false" aria-label="技能正文"></textarea>
    <div role="status"></div>
    <footer>
      <button data-edit="fork" hidden>另存为新草稿</button>
      <button data-edit="copy">复制草稿</button>
      <button data-edit="close">取消</button>
      <button class="primary" data-edit="save">保存正文</button>
    </footer>
    <dialog aria-labelledby="exit-heading">
      <h2 id="exit-heading"></h2><p></p>
      <footer>
        <button data-edit="back">继续编辑</button>
        <button class="destructive" data-edit="discard">放弃修改</button>
        <button data-edit="keep">保留草稿并关闭</button>
        <button class="primary" data-edit="submit">保存正文</button>
      </footer>
    </dialog>`;
  document.body.append(editor);
  const find=selector=>editor.querySelector(selector);
  const button=key=>find('[data-edit="'+key+'"]');
  const field=find('textarea'),status=find('[role=status]'),choice=find('select'),confirm=find('dialog');
  const [baseView,diskView,localView]=editor.querySelectorAll('pre');
  find('header span').textContent=name;
  const url='/api/editor?id='+encodeURIComponent(skillId)+'&draft=';
  let disk,original,version,saved,ref,timer,confirmMode,resolveClose,busy=false,restored=false;
  let writes=Promise.resolve(),releaseDraft,opening=true;
  // The revision check in SQLite also protects editors outside this browser.
  function reserve(id){
    releaseDraft?.();
    releaseDraft=null;
    if(!navigator.locks)return Promise.resolve(true);
    return new Promise((resolve,reject)=>{
      navigator.locks.request('skill-draft-'+id,{ifAvailable:true},lock=>{
        if(!lock||!editor.open){resolve(false);return}
        return new Promise(release=>{releaseDraft=release;resolve(true)});
      }).catch(reject);
    });
  }
  const body=()=>original.includes('\r\n')?field.value.replaceAll('\n','\r\n'):field.value;
  const conflict=()=>disk.version!==version;
  const dirty=()=>body()!==original;
  const show=(message,failed=false)=>{
    status.classList.toggle('error',failed);
    status.textContent=message;
  };
  function showComparison() {
    find('#compare').hidden=!conflict();
    for(const key of ['save','submit'])button(key).textContent=conflict()?'合并后保存':'保存正文';
    if(!conflict())return;
    baseView.textContent=original;
    differences(original,disk.body,diskView);
    differences(original,body(),localView);
    baseView.scrollTop=diskView.scrollTop;
  }
  async function load(data) {
    const {drafts}=data;
    let draft=data.draft;
    const occupied=draft&&!await reserve(draft.id);
    if(occupied)draft=null;
    disk={body:data.body,version:data.version};
    restored=!!draft;
    original=draft?.original??disk.body;
    version=draft?.version??disk.version;
    field.value=draft?.body??original;
    saved=body();
    ref=draft?{id:draft.id,revision:draft.revision}:{id:crypto.randomUUID(),revision:0};
    if(!draft)await reserve(ref.id);
    if(!editor.open)return;
    choice.parentNode.hidden=!drafts.length;
    choice.replaceChildren(new Option('从磁盘正文开始新草稿',''));
    drafts.forEach((d,i)=>choice.add(new Option('草稿 '+(i+1)+' · '+new Date(d.updatedAt).toLocaleString(),d.id)));
    choice.value=draft?.id??'';
    button('fork').hidden=true;
    show(occupied?'另一窗口正在编辑该草稿。本窗口从磁盘正文开始，修改将另存。':draft?'已恢复本机草稿，正式正文尚未修改。':'修改后将自动保存本机草稿。');
    showComparison();
    field.focus();
    const hint=find('.edit-correction');
    hint.hidden=true;
    if(correction&&data===documentData){
      const {start,end,replacement,message}=correction;
      hint.textContent=message+' 保存正文后会备份原版并复查。'+(drafts.length?' 已有草稿单独保留。':'');
      hint.hidden=false;
      if(replacement!==undefined)field.setRangeText(replacement,start,end,'select');
      else field.setSelectionRange(start,end);
      // Reveal the selection even when earlier lines wrap in the text area.
      const prefix=field.value.slice(0,field.selectionStart), full=field.value;
      const from=field.selectionStart,to=field.selectionEnd;
      field.value=prefix;
      const offset=field.scrollHeight>field.clientHeight?field.scrollHeight-field.clientHeight/2:0;
      field.value=full;
      field.setSelectionRange(from,to);
      field.scrollTop=offset;
    }
  }
  async function persist() {
    const text=body();
    if(text===saved)return;
    show('正在保存草稿…');
    const result=await action('saveDraft',[{...ref,skillId,original,version,body:text}]);
    ref={id:result.id,revision:result.revision};
    saved=text;
    button('fork').hidden=true;
    if(text===body())show('草稿已保存 · '+new Date(result.updatedAt).toLocaleTimeString());
  }
  function flush() {
    clearTimeout(timer);
    const pending=writes.then(persist);
    writes=pending.catch(error=>{
      show('草稿未保存。'+error.message+'。可以复制草稿。',true);
      button('fork').hidden=false;
    });
    return pending;
  }
  function answer(value){
    resolveClose?.(value);
    resolveClose=null;
  }
  function finish(message) {
    clearTimeout(timer);
    releaseDraft?.();
    editor.close();
    editor.remove();
    delete window.requestEditorClose;
    answer(true);
    if(message)toast(message);
    refresh().catch(error=>toast(error.message));
  }
  function ask(mode='close') {
    if(opening&&!documentData.draft)return finish();
    if(busy||confirm.open)return;
    if(!dirty()&&!restored&&!conflict()&&mode!=='adopt'){
      return run(async()=>{
        if(ref.revision)await action('discardDraft',[skillId,ref]);
        finish();
      });
    }
    confirmMode=mode;
    const adopt=mode==='adopt';
    find('#exit-heading').textContent=adopt?'采用磁盘版本？':'如何处理正文修改？';
    find('dialog p').textContent=adopt?'将放弃这份本地草稿，保留磁盘上的正文。':'保留草稿后，可在下次编辑该技能时继续。';
    button('discard').textContent=adopt?'放弃草稿并采用磁盘版本':'放弃修改';
    button('keep').hidden=button('submit').hidden=adopt;
    confirm.showModal();
    button('back').focus();
  }
  window.requestEditorClose=()=>{
    if(busy||resolveClose)return false;
    return new Promise(resolve=>{resolveClose=resolve;ask()});
  };
  function resume(){
    confirm.close();
    answer(false);
    field.focus();
  }
  editor.oncancel=e=>{e.preventDefault();ask()};
  confirm.oncancel=e=>{e.preventDefault();e.stopPropagation();resume()};
  editor.onkeydown=e=>{
    e.stopPropagation();
    if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Escape'){
      e.preventDefault();
      if(confirm.open){if(!busy)resume()}else ask();
    }
    if((e.metaKey||e.ctrlKey)&&e.key==='s'&&!confirm.open){
      e.preventDefault();
      button('save').click();
    }
  };
  field.oninput=()=>{
    show('草稿尚未保存');
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(conflict())differences(original,body(),localView);
      if(body()===saved)show(ref.revision?'草稿已保存':'正文未修改');
      flush().catch(()=>{});
    },300);
  };
  async function run(fn) {
    if(busy)return;
    busy=true;
    choice.disabled=field.readOnly=true;
    clearTimeout(timer);
    try {await writes;await fn()}
    catch(error){
      answer(false);
      show(error.message+'。输入仍在，可复制草稿。',true);
    }finally{
      choice.disabled=field.readOnly=busy=false;
      if(editor.open&&!confirm.open)field.focus();
    }
  }
  choice.onchange=()=>run(async()=>{
    const next=choice.value;
    choice.value=ref.revision?ref.id:'';
    await flush();
    await load(await request(url+encodeURIComponent(next)));
  });
  async function submit() {
    await flush();
    const current=await request(url);
    if(current.version!==disk.version){
      disk=current;
      showComparison();
      answer(false);
      show('保存已暂停。磁盘正文有新的修改，请重新核对。',true);
      return;
    }
    if(body()!==current.body){
      try{
        await action('editSkill',[skillId,body(),disk.version,ref.revision?ref:null]);
      }catch(error){
        disk=await request(url);
        showComparison();
        throw error;
      }
    } else if(ref.revision)await action('discardDraft',[skillId,ref]);
    finish('已保存正文');
    onSaved?.();
  }
  editor.onclick=e=>{
    e.stopPropagation();
    const key=e.target.closest('button')?.dataset.edit;
    if(!key||busy)return;
    if(key==='back')return resume();
    if(key==='close'||key==='adopt')return ask(key);
    if(key==='copy'){
      copy(body()).then(()=>show('已复制草稿'),error=>show(error.message,true));
      return;
    }
    if(confirm.open)confirm.close();
    run(async()=>{
      if(key==='fork'){
        ref={id:crypto.randomUUID(),revision:0};
        await reserve(ref.id);
        saved=null;
        await flush();
      }else if(key==='save'||key==='submit')await submit();
      else if(key==='keep'){await flush();finish('已保留草稿')}
      else if(key==='discard'){
        if(ref.revision)await action('discardDraft',[skillId,ref]);
        if(confirmMode==='adopt'){answer(false);await load(await request(url))}
        else finish('已放弃修改');
      }
    });
  };
  editor.showModal();
  run(()=>load(documentData)).finally(()=>{opening=false});
}
