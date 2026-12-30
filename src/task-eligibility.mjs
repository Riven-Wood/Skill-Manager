// A catalog only describes the repositories currently shared with Codex.
export function taskIssue(manager,skill) {
  if(!skill)return '技能已移除或在回收站中';
  if(skill.readOnly)return '只读技能不能参与受管任务';
  const repo=manager.repo(skill.repoId);
  if(repo.scanError||skill.scanError)return '扫描异常，请先重新扫描';
  switch(skill.codexStatus) {
    case 'disabled':return 'Codex 已停用';
    case 'missing':return 'Codex 未识别';
    case 'enabled':return '';
  }
  const {catalog}=manager.state;
  if(skill.codexStatus||catalog&&manager.sharedRepoIds(catalog.repoId).includes(repo.id))return 'Codex 启用状态待确认，请重新扫描';
  return '';
}
