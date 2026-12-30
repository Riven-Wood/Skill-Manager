const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
const option = (id, label, selected) => `<option value="${esc(id)}" ${id===selected?'selected':''}>${esc(label)}</option>`;
const title = skill => skill.displayName?.trim() || skill.name;
const types = {alternative:'替代', together:'配合', required:'必需依赖'};
const blankRule = id => ({id, when:'', avoid:'', extraDomainIds:[], links:[], exclude:false});
const hasRule = rule => rule.when || rule.avoid || rule.exclude || rule.links.length || rule.extraDomainIds.length;
const isCustom = id => id.startsWith('custom-');
const matches = (text, query) => text.toLowerCase().includes(query.trim().toLowerCase());
const byId = (items, id) => items.find(item => item.id===id);

export function openSkillIndex({state, repoId, action, copy, reveal, native}) {
  if (document.getElementById('skillIndexDialog')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'skillIndexDialog';
  dialog.setAttribute('aria-labelledby','si-title');
  dialog.innerHTML = `
    <header class="si-header">
      <h2 id="si-title">${icon('book')}技能索引</h2>
      <div class="si-scope">
        <label for="si-repo">仓库</label><select id="si-repo" autofocus></select>
        <label for="si-agent">Agent</label><select id="si-agent"></select>
        <button id="si-reload" class="subtle" aria-label="重新读取" title="重新读取">${icon('refresh')}</button>
      </div>
      <button id="si-copy" class="primary">${icon('copy')}复制引导语</button>
      <button id="si-close" class="subtle" aria-label="关闭" title="关闭">${icon('close')}</button>
    </header>
    <nav class="si-bar" aria-label="索引管理">
      <button id="si-domains">领域与手册</button>
      <button id="si-rules">技能规则</button>
      <button id="si-issues"></button>
      <button id="si-entries" hidden>领域入口</button>
      <span id="si-summary"></span>
    </nav>
    <section id="si-body"></section>
    <footer>
      <div id="si-status" role="status" aria-live="polite" tabindex="-1"></div>
      <button id="si-preview">核对预览</button>
      <button id="si-save">保存并生成</button>
    </footer>
    <dialog id="si-confirm" aria-labelledby="si-question">
      <h3 id="si-question"></h3>
      <div id="si-entry-plan" tabindex="0"></div>
      <footer><button id="si-keep" autofocus>取消</button><button id="si-discard"></button></footer>
    </dialog>`;
  const get = id => dialog.querySelector('#si-'+id);
  const body = get('body'), prompt = get('confirm');
  const group = state.unifiedRepoIds || [];
  const repos = state.repos.filter(r=>repoId!=='unified' || group.includes(r.id));
  const agents = id => state.agents.filter(a => a.repoId===id || (group.includes(id) && group.includes(a.repoId)));
  const defaultAgent = id => agents(id).find(a=>a.id==='codex')?.id || agents(id)[0]?.id || '';
  let repo = repoId==='unified' ? '' : repoId, agent = repo ? defaultAgent(repo) : '';
  let result, draft, savedJSON, previewJSON, pending = false;
  let tab = 'domains', domainId = '', skillId = '', domainQuery = '', skillQuery = '';
  let entryList, entryDomainId = '', entryQuery = '';
  const skills = new Map(), reasons = new Map(), searchTerms = new Map();
  const former = id => result.formerNames[id] || id;
  const dirty = () => JSON.stringify(draft)!==savedJSON;
  const stale = () => JSON.stringify(draft)!==previewJSON;

  function scope() {
    get('repo').innerHTML = (repo?'':option('','请选择仓库','')) + repos.map(r=>option(r.id,r.name,repo)).join('');
    const choices = repo ? agents(repo) : [];
    get('agent').innerHTML = choices.length ? choices.map(a=>option(a.id,a.name,agent)).join('') : option('',repo?'本机':'请先选仓库','');
    get('agent').disabled = !choices.length;
    get('reload').disabled = !repo;
  }

  function message(text='', error=false) {
    const status = get('status');
    status.classList.toggle('error',error);
    status.textContent = text;
    status.scrollTop = 0;
  }

  function controls() {
    const changed = dirty(), outdated = stale();
    const copyButton = get('copy');
    copyButton.disabled = changed || outdated || !result?.count;
    copyButton.title = changed ? '先保存修改，再复制引导语' : '按当前技能状态生成本机手册并复制引导语';
    get('save').disabled = !result;
    get('save').classList.toggle('primary',changed);
    copyButton.classList.toggle('primary', !changed && tab!=='entries');
    get('preview').disabled = !result;
    get('preview').textContent = tab==='entries'?'核对索引':'核对预览';
    get('entries').hidden = agent!=='codex';
    get('entries').setAttribute('aria-pressed',tab==='entries');
    for (const name of ['domains','rules','issues']) {
      get(name).disabled = !result;
      get(name).setAttribute('aria-pressed',name===tab);
    }
    get('issues').textContent = !result || outdated ? '未收录与提醒' : `未收录 ${result.excluded.length} · 提醒 ${result.warnings.length}`;
    get('issues').classList.toggle('notice',!!result && !outdated && !!(result.excluded.length || result.warnings.length));
    get('summary').textContent = !result ? '' : outdated ? '预览待更新' :
      `${changed?'草稿 · ':''}收录 ${result.count} 个技能 · ${result.domains.filter(d=>d.file).length} 份专项手册`;
    body.classList.toggle('si-stale',outdated);
    if (tab==='entries') message(changed ? '规则尚未保存。撤下入口不会丢失修改。' : '原技能仍可直接调用。使用领域入口时，请保持 Skill Manager 运行。');
    else if (!result) message();
    else if (changed) message('有未保存的修改。可先核对预览，保存后再复制引导语。');
    else if (outdated) message('上次预览与当前规则不同，请先核对预览。');
    else if (!result.skills.length) message('当前仓库没有技能。请先添加技能或切换仓库。');
    else if (!result.count) message('没有可收录的技能，请检查未收录原因。');
    else message('复制时会更新本机手册。请把引导语粘贴到 Agent 对话中，再补充任务。');
  }

  function confirmChange(question, label, {details='',primary=false}={}) {
    get('question').textContent = question;
    get('discard').textContent = label;
    get('discard').classList.toggle('primary',primary);
    get('entry-plan').innerHTML = details;
    prompt.showModal();
    get('entry-plan').scrollTop = 0;
    return new Promise(resolve => {
      const finish = accepted => {
        prompt.close();
        get('entry-plan').replaceChildren();
        resolve(accepted);
      };
      get('keep').onclick = () => finish(false);
      get('discard').onclick = () => finish(true);
      prompt.oncancel = event => { event.preventDefault(); finish(false); };
    });
  }

  function selectScope(repoId,agentId) {
    repo = repoId;
    agent = agentId;
    domainId = skillId = domainQuery = skillQuery = '';
    entryList = undefined;
    tab = 'domains';
    scope();
  }

  function accept(data, op) {
    if (op==='get') selectScope(data.repoId,data.agentId);
    result = data;
    if (op!=='preview') {
      savedJSON = JSON.stringify(data.settings);
      draft = JSON.parse(savedJSON);
    }
    previewJSON = JSON.stringify(draft);
    skills.clear();
    searchTerms.clear();
    reasons.clear();
    for (const s of data.skills) {
      skills.set(s.id, s);
      searchTerms.set(s.id, [title(s),s.name,s.categoryPath,s.source,s.path,s.description].join(' '));
    }
    for (const {id,reason} of data.excluded) reasons.set(id,reason);
    if (op==='preview' && tab==='rules') {
      tab = reasons.has(skillId) ? 'issues' : 'domains';
      domainId = data.domains.find(d => d.skillIds.includes(skillId))?.id || '';
      domainQuery = '';
    } else if (op==='preview' && tab==='entries') {
      tab = 'domains';
      domainId = byId(domains(),entryDomainId)?.id || '';
      domainQuery = '';
    }
    render();
  }

  async function busy(status,task) {
    const previous = document.activeElement;
    const active = [...dialog.querySelectorAll('button:enabled,input:enabled,select:enabled,textarea:enabled')];
    pending = true;
    active.forEach(el=>el.disabled=true);
    get('status').focus({preventScroll:true});
    message(status);
    try {
      return await task();
    } finally {
      pending = false;
      active.forEach(el=>el.disabled=false);
      if (dialog.contains(previous) && previous.isConnected && !previous.disabled) previous.focus({preventScroll:true});
    }
  }

  async function run(op, newRepo=repo, newAgent=agent) {
    if (pending) return;
    const request = {op, repoId:newRepo, agentId:newAgent};
    if (op!=='get') Object.assign(request,{revision:result.revision, stamp:result.stamp});
    if (op==='preview' || op==='save') request.settings = draft;
    const status = {get:'正在读取技能…',preview:'正在更新预览…',save:'正在保存规则并生成手册…',copy:'正在核对技能并生成手册…'}[op];
    let data, error;
    try {
      await busy(status, async ()=>{
        data = await action('skillIndex',request);
        if (op==='copy') await copy(data.text);
      });
    } catch (e) {
      error = e;
    }
    if (data) {
      accept(data,op);
      if (tab==='entries') await loadEntries();
    } else if (op==='get' && newAgent==='codex' && !dirty()) {
      selectScope(newRepo,newAgent);
      result = draft = savedJSON = previewJSON = undefined;
      render();
    }
    if (error) {
      if (op==='copy' && data) {
        message('手册已生成，但复制失败。'+error.message,true);
        const field = document.createElement('textarea');
        field.readOnly = true;
        field.value = data.text;
        field.setAttribute('aria-label','请手动复制引导语');
        get('status').append(field);
        field.select();
        return;
      }
      message(error.message,true);
    } else if (op==='copy') message('已复制引导语。请粘贴到 Agent 对话中并补充任务。');
    else if (op==='save') message('规则已保存，索引已更新。');
    else if (data.changed) message('技能或文件已经变化。已按最新清单重建预览，请核对收录范围和未收录原因。');
    else if (op==='preview') message(dirty()?'已按草稿更新预览，修改尚未保存。':'已更新预览。');
  }

  async function changeScope(nextRepo, nextAgent) {
    get('repo').value = repo;
    get('agent').value = agent;
    if (dirty() && !await confirmChange('重新读取会放弃所有未保存的修改。是否继续？','放弃并读取')) return;
    await run('get',nextRepo,nextAgent);
  }

  function domains() {
    const all = result.domains.filter(d=>!isCustom(d.id));
    for (const d of draft.domains) {
      if (!byId(all,d.id)) all.push({...d,name:d.name|| (isCustom(d.id)?'未命名领域':'原分类不在当前范围 · '+former(d.id))});
    }
    return all;
  }

  function render() {
    controls();
    if (tab==='entries') {
      body.innerHTML = `<section class="si-rail">
        <input type="search" id="si-entry-search" value="${esc(entryQuery)}" placeholder="查找领域或入口" aria-label="查找领域或入口">
        <div id="si-list"></div>
        <button id="si-entry-refresh">${icon('refresh')}重新核查</button>
      </section><section class="si-pane" id="si-detail"></section>`;
      renderEntryList();
      get('list').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
      return;
    }
    if (!result) {
      body.innerHTML = `<div class="si-empty">${repo?'点击“重新读取”以获取索引。':repos.length?'请先选择仓库。每次只为所选仓库和 Agent 生成索引。':'尚无可用仓库。请先在主窗口添加仓库。'}
        ${agent==='codex'?'<p>仍可在“领域入口”中核查或撤下已发布的入口。</p>':''}</div>`;
      return;
    }
    if (tab==='issues') {
      body.innerHTML = `<section class="si-pane">${issues()}</section>`;
      return;
    }
    const books = tab==='domains';
    body.innerHTML = `<section class="si-rail">
      <input type="search" id="si-${books?'domain-search':'search'}" value="${esc(books?domainQuery:skillQuery)}"
        placeholder="${books?'查找领域':'查找技能、分类或用途'}" aria-label="${books?'查找领域':'查找技能'}">
      <div id="si-list"></div>
      ${books?`<button id="si-add-domain">${icon('plus')}新建领域</button>`:''}
    </section><section class="si-pane" id="si-detail"></section>`;
    renderList();
    renderDetail();
  }

  function renderList() {
    const list = get('list');
    if (tab==='domains') {
      const ids = new Map(result.domains.map(d=>[d.id,d.skillIds.length]));
      const items = domains().filter(d=>matches(d.name,domainQuery));
      list.innerHTML = `<button data-si-domain="" aria-pressed="${!domainId}">${icon('book')}总索引</button>
        <div class="si-branch">${items.map(d=>`<button data-si-domain="${esc(d.id)}" tabindex="${d.id===domainId?0:-1}" aria-pressed="${d.id===domainId}">
          <span>${esc(d.name)}</span><span class="si-count">${ids.get(d.id) || 0}</span></button>`).join('')}</div>
        ${!items.length?'<p>'+(domainQuery?'没有匹配的领域。':'尚无领域。')+'</p>':''}`;
    } else {
      const rules = new Set(draft.rules.map(r=>r.id));
      const items = [...skills.keys(), ...[...rules].filter(id=>!skills.has(id))].filter(id=>matches(searchTerms.get(id) || former(id),skillQuery));
      if (!items.includes(skillId)) skillId = items[0] || '';
      list.innerHTML = items.map(id=>{
        const s = skills.get(id);
        return `<button data-si-skill="${esc(id)}" title="${esc(s?.path || id)}" tabindex="${id===skillId?0:-1}" aria-pressed="${id===skillId}">
          <span>${esc(s?title(s):former(id))}<small>${esc(s ? [s.categoryPath,s.source].filter(Boolean).join(' · ') : '原技能不在当前范围')}</small></span>
          <span class="si-marks"><span class="si-reason">${reasons.has(id)?'未收录':''}</span>${rules.has(id)?icon('pin'):''}</span>
        </button>`;
      }).join('') || '<p>没有匹配的技能。</p>';
    }
  }

  function renderDetail() {
    const detail = get('detail');
    if (tab==='entries') detail.innerHTML = entryDetail();
    else detail.innerHTML = tab==='domains' ? manual() : editor();
    if (get('clear')) get('clear').disabled = !byId(draft.rules,skillId);
    detail.scrollTop = 0;
  }

  async function loadEntries() {
    try {
      entryList = await busy('正在核查领域入口…',()=>action('domainEntry',{op:'list',repoId:repo,agentId:agent}));
    } catch (error) {
      entryList = {error:error.message};
    }
    tab = 'entries';
    render();
  }

  function renderEntryList() {
    if (entryList.error) {
      get('detail').innerHTML = `<p class="error">无法核查入口。${esc(entryList.error)}</p>`;
      return;
    }
    const rows = new Map();
    for (const record of entryList.entries) {
      rows.set(record.domainId,{name:record.domainName,record});
    }
    if (result) {
      for (const d of domains()) if (!rows.has(d.id)) rows.set(d.id,{name:d.name});
    }
    const visible = [...rows].filter(([,d])=>matches([d.name,d.record?.name].join(' '),entryQuery));
    if (!visible.some(([id])=>id===entryDomainId)) entryDomainId = visible[0]?.[0] || '';
    get('list').innerHTML = visible.map(([id,{name,record}])=>`<button data-si-entry-domain="${esc(id)}"
      tabindex="${id===entryDomainId?0:-1}" aria-pressed="${id===entryDomainId}">
      <span>${esc(name)}</span><span class="si-marks ${record?.issue?'notice':''}">${esc(record?.status || '未发布')}</span>
    </button>`).join('');
    renderDetail();
  }

  function entryFields(info) {
    return `<dl class="si-entry-fields">
      <dt>入口名称</dt><dd>${esc(info.name)}</dd>
      <dt>适用条件</dt><dd>${esc(info.condition)}</dd>
      <dt>入口位置</dt><dd class="si-path">${esc(info.path)}</dd>
      <dt>专项手册</dt><dd class="si-path">${esc(info.manual)}</dd>
    </dl>`;
  }

  function entryDetail() {
    const record = entryList.entries.find(e=>e.domainId===entryDomainId);
    const domain = result && byId(domains(),entryDomainId);
    if (!record && !domain) {
      if (entryQuery) return '<p>没有匹配的领域或入口。</p>';
      return `<h3>暂无已发布的领域入口</h3><p>${esc(entryList.issue || (result?'请先在“领域与手册”中添加领域。':'请重新读取技能索引。'))}</p>`;
    }
    const title = `<div class="si-row"><h3>${esc(record?.domainName || domain.name)}</h3>
      <span id="si-entry-status" class="${record?.issue?'notice':'muted'}">${esc(record?.status || '未发布')}</span></div>`;
    if (record) {
      return `${title}${record.issue?`<p class="notice">${esc(record.issue)}</p>`:''}
        ${entryFields(record)}
        <div class="si-row"><button id="si-entry-preview">预览撤下</button></div>
        <p>如需重新发布，请先撤下原入口。</p>`;
    }
    const condition = byId(draft.domains,entryDomainId)?.condition.trim();
    let reason = '';
    if (!condition) reason = '请先填写并保存“领域适用条件”，让 Codex 知道何时查阅本领域。';
    else if (dirty() || stale()) reason = '请先点击“保存并生成”，更新专项手册。';
    else if (!byId(result.domains,entryDomainId)?.file) reason = '本领域还没有专项手册，请先在“技能规则”中加入可用技能。';
    else if (!result.path) reason = '请先点击“保存并生成”或“复制引导语”，生成本机手册。';
    else reason = entryList.issue;
    return `${title}
      <p>发布后，Codex 可按适用条件选择这个入口。Skill Manager 核查通过后，Codex 再从本领域的专项手册中选择技能。</p>
      <div class="si-row"><h4>领域适用条件</h4><button id="si-entry-edit" class="subtle">${icon('edit')}${condition?'编辑条件':'填写条件'}</button></div>
      ${condition?`<p class="si-description">${esc(condition)}</p>`:''}
      ${reason?`<p class="notice">${esc(reason)}</p>`:''}
      <div class="si-row"><button id="si-entry-preview" ${reason?'disabled':'class="primary"'}>预览发布</button></div>`;
  }

  async function previewEntry() {
    const record = entryList.entries.find(e=>e.domainId===entryDomainId);
    const request = {repoId:repo,agentId:agent,...(record ? {id:record.id} :
      {domainId:entryDomainId,revision:result.revision,stamp:result.stamp})};
    const verb = record?'撤下':'发布';
    const plan = await busy('正在核对入口…',()=>action('domainEntry',{...request,op:'preview'}));
    const details = entryFields(plan)+`<ul>${plan.effects.map(text=>`<li>${esc(text)}</li>`).join('')}</ul>`;
    message();
    if (!await confirmChange(verb+'「'+plan.domainName+'」的 Codex 入口？','确认'+verb,{details,primary:!record})) {
      controls();
      return;
    }
    entryList = await busy('正在'+verb+'入口…',()=>action('domainEntry',{
      ...request,op:record?'withdraw':'install',token:plan.token
    }));
    entryQuery = '';
    render();
    message('已'+verb+'「'+plan.domainName+'」的入口。'+(dirty()?'规则修改尚未保存。':'原技能仍可直接调用。'));
    get('list').querySelector('[aria-pressed=true]')?.focus();
  }

  function overview() {
    const active = result.domains.filter(d=>d.file);
    if (!active.length) return '<p>当前没有可用的专项手册。请查看未收录原因或切换仓库。</p>';
    return `<p>总索引只列领域和选择条件。Agent 根据任务查阅相关的专项手册，选定技能后再读取正文。</p>
      <div class="si-directory">${active.map(d=>`<button type="button" data-si-open="${esc(d.id)}">
        ${icon('book')}<span><strong>${esc(d.name)}</strong><small>${esc(d.hint)}</small></span>
        <span class="si-count">${d.skillIds.length} 个技能</span>${icon('back')}</button>`).join('')}</div>`;
  }

  function entries(domain) {
    const rules = new Map(result.settings.rules.map(r=>[r.id,r]));
    const row = (name,value)=>value?`<dt>${name}</dt><dd>${esc(value)}</dd>`:'';
    return domain.skillIds.map(id=>{
      const skill=skills.get(id), rule=rules.get(id);
      const details=[row('适用',rule?.when),row('不适用',rule?.avoid)];
      for(const link of rule?.links||[]){
        const target=skills.get(link.id);
        const name=target && !reasons.has(link.id)?title(target):'目标不可用，须先核实';
        details.push(row(types[link.type],name+' · '+link.condition));
      }
      return `<article class="si-entry"><div class="si-row">
          <h4>${esc(title(skill))}</h4><button class="subtle" data-si-edit="${esc(id)}">${icon('edit')}编辑规则</button>
        </div>
        <small>${esc([skill.name!==title(skill)&&skill.name,skill.categoryPath,skill.source].filter(Boolean).join(' · '))}</small>
        <p>${esc(skill.description||'未提供说明')}</p>
        ${details.some(Boolean)?'<dl>'+details.join('')+'</dl>':''}
        <details><summary>技能文件</summary><p class="si-path">${esc(skill.path)}/SKILL.md</p></details>
      </article>`;
    }).join('');
  }

  function manual() {
    const domain = byId(domains(),domainId);
    const entry = byId(draft.domains,domainId);
    const published = byId(result.domains,domainId);
    const text = domainId ? published?.text : result.overview;
    return `${domain?`<div class="si-domain">
      <div class="si-row">
        ${isCustom(domainId) ? `<label for="si-name">领域名称</label><input id="si-name" maxlength="60" value="${esc(entry.name)}" placeholder="输入领域名称">`
          : `<h3>${esc(domain.name)}</h3>`}
        ${isCustom(domainId) || !published ? '<button id="si-remove-domain" class="subtle error">移除领域</button>' : '<span class="muted">按原分类收录</span>'}
      </div>
      <label for="si-condition">领域适用条件</label>
      <textarea rows="2" id="si-condition" maxlength="500" placeholder="说明何时查阅本领域。留空时由索引概括范围。">${esc(entry?.condition)}</textarea>
      <p>在“技能规则”中可以把同一技能列入多个领域。</p>
    </div>`:''}
    <div class="si-row">
      <h3>${domain?'专项手册':'总索引'}</h3>
      ${text?'<button id="si-raw" class="subtle si-current" aria-controls="si-source" aria-expanded="false">查看原文</button>':''}
      ${!domain && result.path?`<button id="si-reveal" class="subtle">${icon('folder')}${native?'在访达中显示':'复制目录路径'}</button>`:''}
    </div>
    <p class="si-update">请点击“核对预览”查看修改后的手册。</p>
    ${text?`<div class="si-current">
      <div id="si-text">${domainId?entries(published):overview()}</div>
      <pre hidden id="si-source" tabindex="0">${esc(text)}</pre>
    </div>`:'<p class="si-current">本领域尚无可收录的技能，暂不生成专项手册。</p>'}
    ${!domain && result.path?`<details class="si-location"><summary>上次生成的手册位置</summary><p class="si-path">${esc(result.path)}</p></details>`:''}`;
  }

  function issues() {
    const {excluded,warnings} = result;
    if (stale()) return '<p>请点击“核对预览”，查看修改后的未收录原因和提醒。</p>';
    return `<h3>未收录的技能 · ${excluded.length}</h3>
      ${excluded.map(({id,reason})=>{
        const s = skills.get(id);
        return `<div class="si-issue"><div><strong>${esc(s?title(s):id)}</strong><small>${esc(s?.path)}</small>
          <p class="notice">${esc(reason)}</p></div><button data-si-edit="${esc(id)}">查看规则</button></div>`;
      }).join('') || '<p>没有未收录的技能。</p>'}
      <h3>提醒 · ${warnings.length}</h3>
      ${warnings.map(w=>`<p class="si-issue">${esc(w)}</p>`).join('') || '<p>没有需要核实的事项。</p>'}`;
  }

  function targets(rule, link, query='') {
    const taken = new Set(rule.links.filter(item=>item!==link).map(item=>item.id));
    let choices = option('','选择关联技能',link.id);
    if (link.id && !skills.has(link.id)) choices += option(link.id,'原技能不在当前范围 · '+former(link.id),link.id);
    for (const [id, skill] of skills) {
      if (id===rule.id || taken.has(id) || (id!==link.id && !matches(searchTerms.get(id),query))) continue;
      const name = [title(skill),skill.categoryPath,skill.source,skill.path || id].filter(Boolean).join(' · ');
      choices += option(id,name,link.id);
    }
    return choices;
  }

  function links(rule) {
    return rule.links.map((link,i)=>`<div class="si-link">
      <select data-si-type="${i}" aria-label="关系类型">${Object.entries(types).map(([k,v])=>option(k,v,link.type)).join('')}</select>
      <input type="search" data-si-filter="${i}" aria-label="查找关联技能" placeholder="筛选关联技能">
      <select data-si-target="${i}" aria-label="关联技能">${targets(rule,link)}</select>
      <button data-si-remove="${i}" class="subtle" aria-label="移除关系" title="移除关系">${icon('close')}</button>
      <textarea rows="2" data-si-condition="${i}" aria-label="关系条件" maxlength="500" placeholder="必填，说明何时替代、如何配合或必须满足的前置条件。">${esc(link.condition)}</textarea>
    </div>`).join('');
  }

  function editor() {
    if (!skillId) return '<p>没有匹配的技能，请检查仓库或调整搜索词。</p>';
    const skill = skills.get(skillId), existing = byId(draft.rules,skillId);
    const rule = existing || blankRule(skillId);
    const clear = '<button id="si-clear" class="subtle error">清除规则</button>';
    if (!skill) {
      const details = [
        rule.when && '适用条件　'+rule.when, rule.avoid && '不适用条件　'+rule.avoid,
        rule.exclude && '仅从本索引排除',
        ...rule.extraDomainIds.map(id=>'其他领域　'+(byId(domains(),id)?.name || former(id))),
        ...rule.links.map(link=>types[link.type]+'　'+(skills.has(link.id)?title(skills.get(link.id)):former(link.id))+'　'+link.condition)
      ];
      return `<h3>${esc(former(skillId))}</h3><p>原技能不在当前范围，选择规则仍保留，当前不会生效。</p>
        <pre>${esc(details.filter(Boolean).join('\n'))}</pre>${clear}`;
    }
    const choices = domains().filter(d=>d.id!==skill.domainId);
    for (const id of rule.extraDomainIds) {
      if (!byId(choices,id)) choices.push({id,name:id===skill.domainId?'已归入原领域':'原领域不在当前范围 · '+former(id)});
    }
    return `<div class="si-row"><h3>${esc(title(skill))}</h3>${clear}</div>
      <p>${esc([skill.name!==title(skill) && skill.name,skill.categoryPath,skill.source].filter(Boolean).join(' · '))}</p>
      <p class="si-path">${esc(skill.path)}</p>
      <p class="si-description">${esc(skill.description)}</p>
      ${reasons.has(skillId)?`<p class="notice si-current">未收录 · ${esc(reasons.get(skillId))}</p>`:''}
      <label class="si-check"><input id="si-exclude" type="checkbox" ${rule.exclude?'checked':''}>仅从本索引排除，不停用原技能</label>
      <div class="si-fields">
        <label>适用条件<textarea id="si-when" maxlength="500" rows="3" placeholder="哪些任务优先使用此技能？">${esc(rule.when)}</textarea></label>
        <label>不适用条件<textarea id="si-avoid" maxlength="500" rows="3" placeholder="哪些任务应排除此技能？">${esc(rule.avoid)}</textarea></label>
      </div>
      <div class="si-row"><h4>同时列入其他领域</h4><button id="si-add-domain" class="subtle">${icon('plus')}新建领域</button></div>
      <div class="si-extras">${choices.map(d=>`<label class="si-check"><input type="checkbox" data-si-extra="${esc(d.id)}"
        ${rule.extraDomainIds.includes(d.id)?'checked':''}>${esc(d.name)}</label>`).join('') || '<p>没有其他可选领域。</p>'}</div>
      <div class="si-row"><h4>技能关系</h4><button id="si-add-link">${icon('plus')}添加关系</button></div>
      <p>选择其他技能来替代或配合本技能。必需依赖不可用时，本技能也不会收录。</p>
      <div id="si-links">${links(rule)}</div>
      <p class="si-note">${icon('pin')} 保存后固定此规则，直到你修改或清除。技能仍须处于可用状态。</p>`;
  }

  function updateRule(update) {
    let rule = byId(draft.rules,skillId);
    if (!rule) {
      rule = blankRule(skillId);
      draft.rules.push(rule);
    }
    update(rule);
    if (!hasRule(rule)) draft.rules = draft.rules.filter(r=>r!==rule);
    controls();
    const mark = get('list').querySelector('[aria-pressed=true] .si-marks');
    if (mark) {
      mark.querySelector('.icon')?.remove();
      if (byId(draft.rules,skillId)) mark.insertAdjacentHTML('beforeend',icon('pin'));
    }
    get('clear').disabled = !byId(draft.rules,skillId);
    return rule;
  }

  function editField(field) {
    const {id,value,dataset} = field;
    if (id==='si-entry-search') {
      entryQuery = value;
      renderEntryList();
    } else if (id==='si-search') {
      skillQuery = value;
      const before = skillId;
      renderList();
      if (before!==skillId) renderDetail();
    } else if (id==='si-domain-search') {
      domainQuery = value;
      renderList();
    } else if (id==='si-name' || id==='si-condition') {
      let entry = byId(draft.domains,domainId);
      if (!entry) {
        entry = {id:domainId,condition:''};
        draft.domains.push(entry);
      }
      if (id==='si-name') {
        entry.name = value;
        renderList();
      } else {
        entry.condition = value;
        if (!value && !isCustom(domainId)) draft.domains = draft.domains.filter(d=>d!==entry);
      }
      controls();
    } else if (id==='si-when' || id==='si-avoid') {
      updateRule(rule=>rule[id.slice(3)]=value);
    } else if (dataset.siFilter!==undefined) {
      const rule = byId(draft.rules,skillId);
      field.nextElementSibling.innerHTML = targets(rule,rule.links[dataset.siFilter],value);
    } else if (dataset.siCondition!==undefined) {
      updateRule(rule=>rule.links[dataset.siCondition].condition=value);
    }
  }

  function changeField(field) {
    const {id,value,dataset} = field;
    if (id==='si-repo') return changeScope(value,defaultAgent(value));
    if (id==='si-agent') return changeScope(repo,value);
    if (id==='si-exclude') updateRule(rule=>rule.exclude=field.checked);
    if (dataset.siExtra!==undefined) {
      const extra = dataset.siExtra;
      updateRule(rule=>{
        if (field.checked) rule.extraDomainIds.push(extra);
        else rule.extraDomainIds = rule.extraDomainIds.filter(id=>id!==extra);
      });
    }
    if (dataset.siType!==undefined) updateRule(rule=>rule.links[dataset.siType].type=value);
    if (dataset.siTarget!==undefined) {
      const rule = updateRule(rule=>rule.links[dataset.siTarget].id=value);
      for (const select of get('links').querySelectorAll('[data-si-target]')) {
        select.innerHTML = targets(rule,rule.links[select.dataset.siTarget],select.previousElementSibling.value);
      }
    }
  }

  function checkDraft() {
    const missing = draft.domains.find(d=>isCustom(d.id) && !d.name.trim());
    if (missing) {
      tab = 'domains';
      domainId = missing.id;
      domainQuery = '';
      render();
      get('name').focus();
      message('请填写领域名称。',true);
      return false;
    }
    for (const rule of draft.rules) {
      const index = rule.links.findIndex(l=>!l.id || !l.condition.trim());
      if (index<0) continue;
      tab = 'rules';
      skillId = rule.id;
      skillQuery = '';
      render();
      const missing = rule.links[index].id ? 'condition' : 'target';
      body.querySelector(`[data-si-${missing}="${index}"]`).focus();
      message('请选择关联技能并填写关系条件。',true);
      return false;
    }
    return true;
  }

  async function click(button) {
    const {id,dataset} = button;
    if (pending || prompt.open || prompt.contains(button)) return;
    if (id==='si-close') return close();
    if (id==='si-reload') return changeScope(repo,agent);
    if (id==='si-save' || id==='si-preview') {
      if (checkDraft()) await run(id.slice(3));
      return;
    }
    if (id==='si-copy') return run('copy');
    if (id==='si-entries' || id==='si-entry-refresh') {
      if (tab!=='entries') {
        entryDomainId = domainId;
        entryQuery = '';
      }
      await loadEntries();
      if (id==='si-entry-refresh') get('entry-refresh').focus();
      return;
    }
    if (id==='si-entry-preview') return previewEntry();
    if (id==='si-entry-edit') {
      tab = 'domains';
      domainId = entryDomainId;
      domainQuery = '';
      render();
      get('list').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
      get('condition').focus();
      return;
    }
    if (id==='si-raw') {
      const raw=get('source').hidden;
      get('source').hidden=!raw;
      get('text').hidden=raw;
      button.setAttribute('aria-expanded',raw);
      button.textContent=raw?'返回预览':'查看原文';
      return;
    }
    if (dataset.siOpen) {
      domainId=dataset.siOpen;
      domainQuery='';
      render();
      get('list').querySelector('[aria-pressed=true]')?.focus();
      return;
    }
    if (id==='si-reveal') {
      await reveal(result.path.slice(0,result.path.lastIndexOf('/')));
      return message(native?'已在访达中显示手册目录。':'已复制手册目录路径。');
    }
    if (['si-domains','si-rules','si-issues'].includes(id)) {
      tab = id.slice(3);
      render();
      get('list')?.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    } else if (dataset.siEdit!==undefined) {
      tab = 'rules';
      skillId = dataset.siEdit;
      skillQuery = '';
      render();
      get('list').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    } else if (dataset.siSkill!==undefined || dataset.siDomain!==undefined || dataset.siEntryDomain!==undefined) {
      if (dataset.siSkill!==undefined) skillId = dataset.siSkill;
      else if (dataset.siEntryDomain!==undefined) entryDomainId = dataset.siEntryDomain;
      else domainId = dataset.siDomain;
      const current = get('list').querySelector('[aria-pressed=true]');
      if (current) {
        current.setAttribute('aria-pressed',false);
        current.tabIndex = -1;
      }
      button.setAttribute('aria-pressed',true);
      button.tabIndex = 0;
      renderDetail();
    } else if (id==='si-add-domain') {
      domainId = 'custom-'+crypto.randomUUID();
      draft.domains.push({id:domainId,name:'',condition:''});
      if (tab==='rules' && skillId && skills.has(skillId)) updateRule(rule=>rule.extraDomainIds.push(domainId));
      tab = 'domains';
      domainQuery = '';
      render();
      get('list').querySelector('[aria-pressed=true]').scrollIntoView({block:'nearest'});
      get('name').focus();
    } else if (id==='si-remove-domain') {
      if (!await confirmChange('移除这个领域和对应的技能关联？原技能及分类保持不变。','移除')) return;
      draft.domains = draft.domains.filter(d=>d.id!==domainId);
      for (const rule of draft.rules) rule.extraDomainIds = rule.extraDomainIds.filter(id=>id!==domainId);
      draft.rules = draft.rules.filter(hasRule);
      domainId = '';
      render();
    } else if (id==='si-clear') {
      if (!await confirmChange('清除本技能的条件、额外领域、关系和排除设置？保存后生效。','清除规则')) return;
      draft.rules = draft.rules.filter(r=>r.id!==skillId);
      render();
    } else if (id==='si-add-link' || dataset.siRemove!==undefined) {
      const adding = id==='si-add-link';
      const rule = updateRule(rule=>{
        if (adding) rule.links.push({type:'alternative',id:'',condition:''});
        else rule.links.splice(Number(dataset.siRemove),1);
      });
      get('links').innerHTML = links(rule);
      if (adding) get('links').lastElementChild.querySelector('select').focus();
      else get('add-link').focus();
    }
  }

  const previousClose = window.requestEditorClose;
  async function close() {
    if (pending || prompt.open) return false;
    if (dirty() && !await confirmChange('尚有未保存的修改。放弃修改并关闭技能索引？','放弃修改')) return false;
    if (previousClose) window.requestEditorClose = previousClose;
    else delete window.requestEditorClose;
    window.removeEventListener('beforeunload',beforeUnload);
    dialog.close();
    dialog.remove();
    return true;
  }
  function beforeUnload(event) {
    if (dirty() || pending) {
      event.preventDefault();
      event.returnValue = '';
    }
  }
  for (const type of ['click','change','input','keydown','keyup','submit','pointerdown','focusin','contextmenu']) {
    dialog.addEventListener(type,event=>event.stopPropagation());
  }
  dialog.addEventListener('submit',event=>event.preventDefault());
  dialog.addEventListener('cancel',event=>{
    if (event.target!==dialog) return;
    event.preventDefault();
    close();
  });
  dialog.addEventListener('keydown',event=>{
    if (event.isComposing || event.keyCode===229 || prompt.open || pending) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase()==='s' && result) {
      event.preventDefault();
      get('save').click();
    }
    if (event.target.matches('#si-search,#si-domain-search,#si-entry-search') && ['Enter','ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const first = get('list').querySelector(tab==='domains'?'.si-branch button':'button');
      first?.focus();
      first?.click();
    }
    const current = event.target.closest('#si-list button');
    if (current && ['ArrowUp','ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const items = [...get('list').querySelectorAll('button')];
      const next = items[items.indexOf(current)+(event.key==='ArrowDown'?1:-1)];
      next?.focus();
      next?.click();
    }
  });
  dialog.addEventListener('click',event=>{
    const button = event.target.closest('button');
    if (button) click(button).catch(error=>message(error.message,true));
  });
  dialog.addEventListener('input',event=>editField(event.target));
  dialog.addEventListener('change',event=>changeField(event.target));

  scope();
  render();
  document.body.append(dialog);
  dialog.showModal();
  window.addEventListener('beforeunload',beforeUnload);
  window.requestEditorClose = async () => (await close()) && (previousClose ? await previousClose() : true);
  if (repo) return run('get');
}
