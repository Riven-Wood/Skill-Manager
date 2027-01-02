import {bodyVersion} from './core.mjs';

export function editorDocument(manager,skillId,draftId) {
  const disk=manager.readSkillDocument(skillId,true);
  const drafts=manager.db.prepare('SELECT id,updatedAt,revision FROM drafts WHERE skillId=? ORDER BY updatedAt DESC,rowid DESC').all(skillId);
  const draft=draftId===null?drafts[0]?.id:draftId;
  const current=draft?manager.db.prepare('SELECT * FROM drafts WHERE skillId=? AND id=?').get(skillId,draft):null;
  if(draft&&!current)throw Error('该草稿已由另一窗口处理，请重新打开');
  return {...disk,drafts,draft:current};
}

function changed(){throw Error('另一窗口已更改或处理这份草稿，请另存为新草稿')}
function validate({id,revision}) {
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||!Number.isSafeInteger(revision)||revision<0)throw Error('草稿标识无效');
}
export function saveDraft(manager,data) {
  validate(data);
  const {skillId,id,original,version,body,revision}=data;
  manager.skill(skillId);
  if(typeof body!=='string'||typeof original!=='string'||Buffer.byteLength(original)>512000||bodyVersion(original)!==version)
    throw Error('原始正文版本无效');
  if(Buffer.byteLength(body)>512000)throw Error('草稿超过 500 KB，请先复制或缩短正文');
  const now=Date.now(),db=manager.db;
  const result=revision
    ? db.prepare('UPDATE drafts SET body=?,updatedAt=?,revision=revision+1 WHERE id=? AND skillId=? AND revision=? AND version=?')
      .run(body,now,id,skillId,revision,version)
    : db.prepare('INSERT OR IGNORE INTO drafts VALUES(?,?,?,?,?,1,?)').run(id,skillId,original,version,body,now);
  if(!result.changes)changed();
  return {id,revision:revision+1,updatedAt:now};
}
export function discardDraft(manager,skillId,ref) {
  validate(ref);
  const result=manager.db.prepare('DELETE FROM drafts WHERE id=? AND skillId=? AND revision=?').run(ref.id,skillId,ref.revision);
  if(!result.changes)changed();
}

export function adoptDisk(manager,skillId,version,ref) {
  if(typeof version!=='string'||!version)throw Error('请提供核对过的正文版本');
  const current=editorDocument(manager,skillId,'');
  if(current.version===version&&ref){
    discardDraft(manager,skillId,ref);
    current.drafts=current.drafts.filter(d=>d.id!==ref.id);
  }
  return current;
}
