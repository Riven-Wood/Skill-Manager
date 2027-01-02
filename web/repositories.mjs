const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=name=>`<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const agentsFor=(state,ids)=>state.agents.filter(a=>ids.includes(a.repoId)).map(a=>a.name).join('、');
const count=(state,id)=>state.skills.filter(s=>s.repoId===id).length;
const groupOf=(state,id)=>state.unifiedRepoIds?.includes(id)?state.unifiedRepoIds:[id];
const memberNames=(state,ids)=>state.repos.filter(r=>ids.includes(r.id)).map(r=>r.name).join('、');

export function firstConnection(state){
  const found=state.profiles.filter(p=>p.sourceDirs.length);
  const destinations=found.map(p=>{
    const locations=p.sourceDirs.map(dir=>'~/'+dir.split('/').slice(-2).join('/')).join(' · ');
    return `<button data-connect="${esc(p.id)}" aria-haspopup="dialog">
      ${icon('folder')}<span><strong>${esc(p.name)}</strong><small>${esc(locations)}</small></span>
      <span>核对目录</span>${icon('step-next')}
    </button>`;
  }).join('');
  return `<section class="first-connect" aria-labelledby="first-heading">
    <div class="connect-heading">${icon('repo')}<h2 id="first-heading">接入已有技能</h2></div>
    <p>${found.length?'找到了以下技能目录。请选择要管理的 Agent，再核对目录和仓库。':'选择使用的 Agent，指定存放技能的目录。'}</p>
    ${destinations?`<div class="connect-sources">${destinations}</div>`:''}
    <div class="actions">
      <button data-do="add-agent" class="${found.length?'subtle':'primary'}" aria-haspopup="dialog">${icon('plus')}${found.length?'选择其他 Agent':'选择 Agent'}</button>
      <button data-settings="agents" class="subtle">管理仓库与 Agent</button>
    </div>
    <div class="connect-impact">
      <p>确认接入后，应用会备份原目录，把可管理的技能移入仓库，并在原位置建立链接。</p>
      <p>${state.preferences.autoClassify?'自动分类已开启。接入可执行任务的 Codex 后，分类会使用当前账号的模型额度。':'自动分类已暂停，可以手动整理技能。'}
      <button class="subtle" data-settings="jobs">分类设置</button></p>
    </div>
  </section>`;
}

export function repoPicker(state,current) {
  const ids=state.unifiedRepoIds||[],all=current==='unified';
  const label=all?'统一管理':state.repos.find(r=>r.id===current)?.name;
  const agents=agentsFor(state,all?ids:[current]);
  const summary=all?ids.length+' 个仓库':agents?'关联 '+agents:'尚未关联 Agent';
  const row=(id,name,description)=>`<button type="button" data-browse="${esc(id)}" title="${esc(name+' · '+description)}" aria-current="${current===id}">
    ${icon(id==='unified'?'grid':'repo')}<span><strong>${esc(name)}</strong><small>${esc(description)}</small></span>
    ${current===id?'<span class="repo-tick" aria-label="当前">✓</span>':''}</button>`;
  return `<div class="repository-context">
    <button class="repo-switch subtle" data-do="repo-picker" aria-expanded="false" aria-controls="repo-list" title="${esc(label+' · '+summary)}">
      ${icon(all?'grid':'repo')}<span><strong>${esc(label)}</strong><small>${esc(summary)}</small></span><i aria-hidden="true"></i>
    </button>
    <nav id="repo-list" hidden aria-label="仓库选择">
      <p>浏览仓库</p>
      <div class="repo-scroll">
      ${ids.length?row('unified','统一管理',memberNames(state,ids)):''}
      ${state.repos.map(r=>`<div class="repo-list-item">${row(r.id,r.name,(agentsFor(state,[r.id])||'未关联 Agent')+(ids.includes(r.id)?' · 已统一':'')+' · '+count(state,r.id)+' 项')}${renameButton(r,true)}</div>`).join('')}
      </div>
      <div class="repo-actions">
        <button data-do="unify">${icon('grid')}仓库管理方式</button>
        <button data-do="add-agent">${icon('plus')}接入 Agent</button>
        <button data-do="new-repo">${icon('folder')}新建仓库</button>
      </div>
    </nav>
  </div>`;
}

function renameButton(repo,compact=false){
  return `<button type="button" class="repo-rename subtle" data-rename-repo="${esc(repo.id)}" title="重命名仓库" aria-label="重命名仓库「${esc(repo.name)}」">${icon('edit')}${compact?'':'重命名'}</button>`;
}

// Each diagram uses the same two Agent symbols. Only their connections and storage change.
function modeDiagram(mode){
  const agent=x=>`<g transform="translate(${x} 11)"><rect x="-10" y="-8" width="20" height="16" rx="6" fill="var(--bg)"/><path d="M-3 -1v2m6-2v2M0-8v-2"/></g>`;
  const folder=x=>`<g transform="translate(${x} 42)"><path d="M-12-6q0-3 3-3h5l3 3h10q3 0 3 3v8q0 3-3 3h-18q-3 0-3-3Z" fill="currentColor" fill-opacity=".13"/><path d="M-11-3h22"/></g>`;
  const existing=mode==='existing';
  return `<svg class="mode-diagram" aria-hidden="true" viewBox="0 0 112 54" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" fill="none">
    ${agent(25)}${agent(87)}
    <path d="${existing?'M25 19v4q0 4 4 4h54q4 0 4-4v-4M56 27v6':'M25 19v14M87 19v14'}" stroke-opacity=".7"/>
    ${existing?folder(56):folder(25)+folder(87)}
    ${mode==='group'?'<path d="M42 39h28l-4-4m4 10H42l4 4" stroke-width="2"/>':''}
  </svg>`;
}

function modes(options,selected,current){
  return options.map(([value,name,help])=>`<label class="mode-option">
    <input type="radio" name="mode" value="${value}" ${selected===value?'checked':''}>
    ${modeDiagram(value)}
    <span class="mode-title">${name}${current===value?'<span class="mode-badge">当前</span>':''}</span>
    <span class="mode-help">${help}</span>
  </label>`).join('');
}

export function associationChoices(state,initial){
  const ids=state.unifiedRepoIds||[],current=ids.length?'group':'separate';
  const single=state.repos.length===1;
  const options=[
    ['separate','独立管理','每个 Agent 只用所属仓库的技能。修改不影响其他仓库。'],
    ['group','统一管理','所选仓库的 Agent 共享技能。文件留在原仓库，修改对各方生效。']
  ];
  const rows=state.repos.map(r=>{
    const tag=single?'div':'label';
    return `<${tag} class="scope-row">
      ${single?'':`<input type="checkbox" name="member" value="${esc(r.id)}" ${ids.includes(r.id)?'checked':''}>`}
      <span class="scope-folder">${icon('repo')}</span>
      <span class="scope-identity"><strong>${esc(r.name)}</strong><small>${esc(agentsFor(state,[r.id])||'尚未关联 Agent')}</small></span>
      <small>${count(state,r.id)} 个技能</small>${single?renameButton(r):''}
    </${tag}>`;
  }).join('');
  return `<div id="group-mode" class="mode-options" role="radiogroup" aria-label="仓库管理方式">${modes(options,initial||current,current)}</div>
    <div class="scope-heading"><strong id="scope-label">${single?'当前仓库':'仓库列表'}</strong>
    ${single?'':`<span id="scope-count"></span>`}</div>
    <div class="scope-rows">${rows}</div>
    <p id="group-impact" role="status"></p>`;
}

export function associationImpact(state,chosen){
  const old=state.unifiedRepoIds||[];
  if(chosen.length<2)return chosen.length?'再勾选一个仓库，即可共享技能。':'请勾选至少两个仓库。未勾选的仓库保持独立。';
  const departing=old.filter(id=>!chosen.includes(id));
  const names=new Map();
  for(const s of state.skills){
    if(!chosen.includes(s.repoId)||['disabled','missing'].includes(s.codexStatus))continue;
    const key=s.name.toLowerCase();
    if(!names.has(key))names.set(key,new Set());
    names.get(key).add(s.repoId);
  }
  const duplicates=[...names.values()].filter(ids=>ids.size>1).length;
  const agents=state.agents.filter(a=>chosen.includes(a.repoId)).map(a=>a.name);
  const use=agents.length===0?'接入 Agent 后即可共享技能。':
    agents.length===1?`${agents[0]} 可使用所选仓库的技能。`:`${agents.join('、')} 将共享技能。`;
  return [use,'删除后各方都无法再用该技能。插件不共享。',
    departing.length?memberNames(state,departing)+' 将恢复独立管理。':'',
    duplicates?`有 ${duplicates} 组同名技能，各版本分别保留。`:''].join('');
}

export function repoSettings(state){
  const ids=state.unifiedRepoIds||[];
  return `<div class="section-heading"><h2>仓库</h2><button data-do="new-repo">${icon('plus')}新建仓库</button></div>
    <div class="settings-group repo-settings">
      <div class="setting-row sharing-mode"><div><h3>${ids.length?'统一管理 · '+ids.length+' 个仓库':'按仓库独立管理'}</h3>
        <p>${ids.length?esc(memberNames(state,ids))+' 共享技能，其他仓库保持独立。':'各仓库分别管理技能，仓库之间不共享。'}</p></div>
        <button data-do="unify">管理方式</button></div>
      ${state.repos.map(r=>`<div class="setting-row"><div><h3>${esc(r.name)} ${ids.includes(r.id)?'<span class="repo-tag">已统一</span>':''}</h3>
        <p>${count(state,r.id)} 个技能 · ${esc(agentsFor(state,[r.id])||'未关联 Agent')}</p></div>
        <div class="repo-tools">${renameButton(r)}<button type="button" class="subtle" data-reveal="${esc(r.path)}">打开文件夹 ${icon('external')}</button></div></div>`).join('')}
    </div>`;
}

export function connectionOptions(state,profile,initial){
  const first=!state.agents.length&&state.repos.length===1&&!state.skills.length;
  const existing=state.repos.map(r=>`<option value="${esc(r.id)}">${esc(r.name)}${state.unifiedRepoIds?.includes(r.id)?' · 统一管理':''}</option>`).join('');
  const options=[
    ['separate','独立管理','新建专属仓库，单独使用。'],
    ['existing','使用已有仓库','将技能直接加入所选仓库。'],
    ['group','统一管理','新建仓库，跨仓库共享技能。']
  ];
  return `<div id="repo-mode" class="mode-options" role="radiogroup" aria-label="技能管理方式">
      ${modes(options,initial||(first?'existing':'separate'))}
    </div>
    <div id="new-storage"><label for="storage-name">新仓库名称</label><input id="storage-name" name="independentRepoName" value="${esc(profile?.name||'')}" placeholder="默认使用 Agent 名称"></div>
    <div id="existing-storage"><label for="storage-select">选择仓库</label><select id="storage-select" name="repoId">${existing}</select></div>`;
}
export function bindingImpact(state,id) {
  const ids=groupOf(state,id), agents=agentsFor(state,ids);
  return (ids.length>1?'统一管理范围包括'+memberNames(state,ids)+'。':'')+
    (agents?'将与 '+agents+' 共享仓库技能。':'该仓库尚未接入 Agent。');
}
