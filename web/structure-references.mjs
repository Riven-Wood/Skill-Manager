export function referenceHtml(report,esc) {
  const {targets,hits,omitted,skills,files,phase}=report;
  const names=new Map(targets.map(t=>[t.id,t.name]));
  const groups=[['path','指向原路径或共享入口'],['name','同名文字，需核对用途'],['dynamic','路径无法解析，需手动核对']];
  const paths=hits.filter(h=>h.kind==='path').length;
  return `<section class="structure-help" style="overflow-wrap:anywhere;user-select:text;-webkit-user-select:text">
    <h3>引用检查 · ${paths} 处路径引用</h3>
    <p>已检查各仓库 ${skills} 个受管技能中的 ${files} 个文本文件，包括正文、提示词和附件。外部文件及运行时生成的路径无法全面检查。</p>
    <p>${targets.some(t=>t.suiteName)?'套件成员会更换目录，保留共享入口。':''}${targets.some(t=>!t.suiteName)?(phase==='applied'?'已替换的原技能已移入回收站。':'被替换的原技能将移入回收站。'):''}指向原位置的引用可能失效。应用不会自动改写其他文件。</p>
    ${targets.map(t=>`<details open>
      <summary>${esc(t.name)} → ${esc(t.suiteName?'套件 · '+t.suiteName:t.outputs.join('、'))}</summary>
      <div class="mono">原路径　${esc(t.path)}</div>
      ${t.entries.map(r=>`<div class="mono">共享入口 · ${esc(r.agentId)}　${esc(r.path)}</div>`).join('')||'<small>未记录共享入口</small>'}
    </details>`).join('')}
    ${groups.map(([kind,title])=>{
      const items=hits.filter(h=>h.kind===kind);
      return items.length?`<details ${kind==='path'?'open':''}>
        <summary>${title} · ${items.length} 处</summary>
        ${items.map(hit=>`<div class="review-sample">
          <strong>${esc(hit.ids.map(id=>names.get(id)).join('、'))}</strong>
          <div class="mono">${esc(hit.file)} · 第 ${hit.line} 行</div>
          <p class="review-text">${esc(hit.snippet)}</p>
        </div>`).join('')}
      </details>`:'';
    }).join('')}
    ${omitted.length?`<details><summary>未能检查 · ${omitted.length} 项</summary>
      ${omitted.map(o=>`<p>${esc(o.file)} · ${esc(o.reason)}</p>`).join('')}</details>`:''}
  </section>`;
}
