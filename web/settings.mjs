import {repoSettings} from './repositories.mjs';

export function createSettings({state,repoId,trashContent,settingsTab,settingsOwner,returnPage,icon,title,esc,empty,changeBanner,classificationStatus,backgroundAgent,scanButton,referenceGroups}){
function preferenceRow(name,label,description,values){
  const current=String(state.preferences[name]);
  const options=values.map(([value,text])=>`<option value="${value}" ${current===value?'selected':''}>${text}</option>`).join('');
  return `<div class="setting-row">
    <div><h3><label for="pref-${name}">${label}</label></h3><p id="help-${name}">${description}</p></div>
    <select id="pref-${name}" data-pref="${name}" aria-label="${label}" aria-describedby="help-${name}">${options}</select>
  </div>`;
}
function settingRow(label,description,control){return `<div class="setting-row"><div><h3>${label}</h3><p>${description}</p></div>${control}</div>`}
function agentList(){const profiles=state.profiles;return `${repoSettings(state)}<div class="section-heading"><h2>已接入的 Agent</h2><button data-do="custom-agent">${icon('plus')}自定义 Agent</button></div><div class="settings-group">${state.agents.map(a=>{const runner=state.background?.agents?.find(x=>x.id===a.id&&x.repoId===a.repoId),issues=(state.referenceIssues||[]).filter(r=>a.sourceDirs.some(d=>r.path.startsWith(d+'/')));return `<div class="agent-row"><div><h3>${esc(a.name)}</h3><p>使用 ${esc(state.repos.find(r=>r.id===a.repoId)?.name)} <span class="${issues.length?'notice':'healthy'}">· ${issues.length?`${issues.length} 处引用异常`:'引用正常'}</span></p><p class="muted">${runner?.available?'支持在独立后台会话中自动分类、审查和验证。':esc(runner?.reason||'已共享技能，暂不支持独立后台会话。')}</p><details><summary>用户技能目录</summary>${a.sourceDirs.map(d=>`<p class="mono">${esc(d)}</p>`).join('')}</details></div><div class="actions"><button data-binding="${a.id}">更换仓库</button><button data-detach="${esc(a.id)}" aria-haspopup="dialog">停止管理</button></div></div>`}).join('')||empty('尚未接入 Agent','选择下方检测到的 Agent，导入实际安装的用户技能。')}</div><details class="other-agents" open><summary>可接入的 Agent</summary><div class="agent-grid">${profiles.filter(p=>!state.agents.some(a=>a.id===p.id)).map(p=>`<div class="agent-option"><strong>${esc(p.name)}</strong><span class="muted">${p.sourceDirs.length?'已找到用户技能目录':'可指定用户技能目录'}</span><button data-connect="${p.id}">接入</button></div>`).join('')||'<p class="muted">预设 Agent 均已接入</p>'}</div></details>`}
function jobsList(){
 const status=classificationStatus(),agent=backgroundAgent(),enabled=state.preferences.autoClassify;
 const jobs=state.jobs.filter(j=>j.repoId===settingsOwner()).reverse();
 const skillsById=new Map(state.skills.map(s=>[s.id,s]));
 const labels={pending:!enabled?'已暂停':agent.available?'待分类':'后台不可用',running:'分类中',done:'已完成',cancelled:'已取消',failed:'分类失败'};
 const failed=jobs.some(j=>j.status==='failed');
 const canRetry=enabled&&agent.available&&(failed||jobs.some(j=>j.status==='pending')&&!jobs.some(j=>j.status==='running'));
 const error=state.background?.error;
 return `<div class="task-summary">
   <div><h2>${esc(status.text)}</h2><p>${esc(status.detail)}</p>
     ${error?`<p class="error">${esc(error)}</p>`:''}
   </div>
   ${!agent.available?'<button data-settings="agents">管理 Agent</button>':''}
   ${canRetry?`<button data-do="retry">${failed?'重试失败任务':'立即分类'}</button>`:''}
 </div>
 <div class="settings-group">
   ${preferenceRow('autoDiscover','自动发现新技能','监听已接入的用户技能目录。关闭后仍可手动扫描。',[['true','开启'],['false','关闭']])}
   ${preferenceRow('autoClassify','自动分类','调用 Codex 按用途分类，会使用当前账号额度。保留文件位置、手动分类和自定义名称。',[['true','开启'],['false','暂停']])}
 </div>
 <div class="section-heading"><h2>分类任务</h2>${scanButton('扫描技能')}</div>
 <div class="settings-group">${jobs.map(j=>`<div class="job-row">
   <div><strong>${esc(title(skillsById.get(j.skillId)||{name:'未知技能'}))}</strong>
   ${j.status==='failed'&&j.error?`<p class="notice">${esc(j.error)}</p>`:''}</div>
   <span class="chip">${labels[j.status]||esc(j.status)}</span>
 </div>`).join('')||empty('暂无分类任务','新发现的技能会出现在这里。')}</div>`;
}

function appearance(){
  return `<h2>窗口显示</h2><div class="settings-group">
    ${preferenceRow('theme','主题','同时应用于技能库和快捷面板。',[['system','跟随系统'],['light','浅色'],['dark','深色']])}
    ${preferenceRow('textSize','文字大小','调整名称、用途说明和操作按钮的字号。',[['small','小'],['default','默认'],['large','大']])}
    ${preferenceRow('density','列表密度','调整技能列表的行间距。',[['compact','紧凑'],['comfortable','宽松']])}
  </div>
  <h2>快捷面板</h2><div class="settings-group">
    ${preferenceRow('shortcut','全局快捷键','在其他应用中打开或收起技能面板。',[['default','⌃⌥Space'],['alternate','⌘⇧Space']])}
    ${preferenceRow('menuBar','菜单栏入口','隐藏后仍可用全局快捷键或程序坞打开应用。',[['true','显示'],['false','隐藏']])}
  </div>
  <h2>常用键盘操作</h2><dl class="key-guide">
    <div><dt>打开主窗口或快捷面板</dt><dd><kbd>⌘ 1</kbd> <kbd>⌘ 2</kbd></dd></div>
    <div><dt>在当前列表中搜索</dt><dd><kbd>⌘ F</kbd></dd></div>
    <div><dt>在搜索结果中选择技能</dt><dd><kbd>↑</kbd> <kbd>↓</kbd></dd></div>
    <div><dt>在技能库查看详情，在快捷面板复制调用</dt><dd><kbd>回车</kbd></dd></div>
    <div><dt>收起详情、清空搜索或返回上一页</dt><dd><kbd>Esc</kbd></dd></div>
    <div><dt>打开设置</dt><dd><kbd>⌘ ,</kbd></dd></div>
    <div><dt>关闭当前窗口</dt><dd><kbd>⌘ W</kbd></dd></div>
    <div><dt>最小化主窗口</dt><dd><kbd>⌘ M</kbd></dd></div>
  </dl>`;
}
function history(){
 const list=issues=>`<div class="settings-group">${issues.map(i=>`<div class="issue"><strong class="mono">${esc(i.path)}</strong><p>${esc(i.error)}</p></div>`).join('')}</div>`;
 const groups=referenceGroups();
 return `<div class="settings-group">
   ${settingRow('迁移与编辑备份','备份保留导入前目录及正文编辑前的版本。',`<button data-reveal="${esc(state.root+'/backups')}">打开备份文件夹</button>`)}
   ${settingRow('诊断信息','包含本机路径、接入状态和异常；复制后可自行检查。','<button data-do="diagnostics">复制诊断</button>')}
 </div>
 ${state.importIssues?.length?`<div class="section-heading"><h2>导入异常</h2>${scanButton('重新扫描')}</div>${list(state.importIssues)}`:''}
 ${state.repos.filter(r=>groups.has(r.id)).map(r=>`<div class="section-heading"><h2>${esc(r.name)} · 共享异常</h2>
   <button data-do="repair-preview" data-owner="${r.id}">查看共享位置并修复</button></div>${list(groups.get(r.id))}`).join('')}
 <h2>最近整理</h2><div class="settings-group">${state.organizations.filter(o=>o.repoId===settingsOwner()).map(o=>`<div class="job-row"><div>${esc(o.label)}<small>${new Date(o.time).toLocaleString('zh-CN')}</small></div>${o.undone?'<span class="muted">已撤销</span>':`<button data-undo="${o.id}">撤销</button>`}</div>`).join('')||'<p class="group-empty">暂无整理记录</p>'}</div><h2>操作记录</h2><div class="settings-group">${state.events.slice(0,30).map(e=>`<div class="event-row">${esc(e.message)}<small>${new Date(e.time).toLocaleString('zh-CN')}</small></div>`).join('')||'<p class="group-empty">暂无操作</p>'}</div>`}
const settingsSections={
  agents:{label:'Agent 与仓库',icon:'repo',content:agentList},
  jobs:{label:'发现与分类',icon:'grid',content:jobsList,showOwner:true},
  appearance:{label:'外观与快捷操作',icon:'settings',content:appearance},
  history:{label:'历史与恢复',icon:'recent',content:history,showOwner:true},
  trash:{label:'回收站',icon:'trash',content:trashContent}
};
function settings(){
  const section=settingsSections[settingsTab];
  let owner='';
  if(section.showOwner){
    owner=repoId==='unified'
      ?`<label class="admin-selector">查看仓库<select id="settings-owner">${state.repos.filter(r=>state.unifiedRepoIds.includes(r.id)).map(r=>`<option value="${r.id}" ${r.id===settingsOwner()?'selected':''}>${esc(r.name)}</option>`).join('')}</select></label>`
      :`<small>${esc(state.repos.find(r=>r.id===repoId)?.name)}</small>`;
  }
  return `<div class="settings-shell">
    <aside class="settings-sidebar">
      <button class="subtle settings-back" data-page="skills" aria-keyshortcuts="Escape">${icon('back')}返回${returnPage==='workflows'?'工作流':returnPage==='review'?'技能审查':'技能库'}<kbd aria-hidden="true">Esc</kbd></button>
      <div class="settings-caption"><h1>设置</h1><span class="healthy" role="status"></span></div>
      <nav class="settings-tabs" aria-label="设置分组">
        ${Object.entries(settingsSections).map(([id,item])=>`<button data-settings="${id}" aria-current="${settingsTab===id}">${icon(item.icon)}${item.label}</button>`).join('')}
        <button data-do="review-history">${icon('review')}审查记录</button>
      </nav>
    </aside>
    ${settingsTab==='trash'?trashContent():`<main class="content settings-content"  aria-labelledby="settings-title">
      <div class="settings-panel">
        <header class="settings-heading"><h2 id="settings-title">${section.label}</h2>${owner}</header>
        ${section.showOwner?changeBanner():''}
        ${section.content()}
      </div>
    </main>`}
  </div>`;
}
return {sections:settingsSections,settings,jobsList};
}
