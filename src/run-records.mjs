export const currentStep=run=>{
  const first=run.steps.findIndex(s=>s.status==='pending'||s.status==='active');
  return first<0?run.steps.length:first;
};

function hasRuns(db){
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workflow_runs'").get();
}

export function summary(run){
  const {id,title,workflowId,workflowName,repoId,mode,revision,createdAt,updatedAt}=run;
  const total=run.steps.length,current=currentStep(run);
  return {id,title,workflowId,workflowName,repoId,mode,revision,createdAt,updatedAt,
    completed:current===total,total,current,path:run.space.path};
}

export function listRuns(manager,repoId){
  const {db,state}=manager;
  if(!hasRuns(db))return [];
  const active=new Set(state.workflows?.filter(w=>w.repoId===repoId).map(w=>w.id));
  const rows=db.prepare('SELECT summary FROM workflow_runs WHERE repo=? ORDER BY updated DESC, rowid DESC').iterate(repoId);
  return Array.from(rows,row=>{
    const item=JSON.parse(row.summary);
    return {...item,removed:!active.has(item.workflowId)};
  });
}

export function loadRun(manager,id,repoId){
  const {db}=manager;
  const row=hasRuns(db)&&db.prepare('SELECT data FROM workflow_runs WHERE id=?').get(id);
  const run=row&&JSON.parse(row.data);
  if(!run||run.id!==id||(repoId!==undefined&&run.repoId!==repoId))
    throw Error('执行记录不存在或已切换仓库，请重新打开记录。');
  return run;
}

export function needsRunInventory(manager,request){
  const {op,id,workflowId}=request;
  if(op==='list'||op==='guide')return false;
  const codex=manager.state.agents.find(a=>a.id==='codex');
  if(!codex)return false;
  let repoId=request.repoId,mode;
  if(op==='create'){
    mode=manager.state.workflows?.find(w=>w.id===workflowId&&w.repoId===repoId)?.mode;
  }else{
    if(typeof id!=='string'||!hasRuns(manager.db))return false;
    const row=manager.db.prepare('SELECT summary FROM workflow_runs WHERE id=?').get(id);
    if(!row)return false;
    ({repoId,mode}=JSON.parse(row.summary));
  }
  return mode!=='deep'&&manager.sharedRepoIds(codex.repoId).includes(repoId);
}

export function commitRun(manager,run,change){
  const previous=run.revision;
  if(manager.db.prepare("SELECT json_extract(json,'$.lastTx') AS id FROM state WHERE id=1").get()?.id!==manager.state.lastTx)
    throw Error('仓库已更新，请重新打开执行记录。');
  manager.tx(()=>{
    change();
    run.updatedAt=Date.now();
    run.revision=previous+1;
  },()=>{
    const {db}=manager;
    if(!previous){
      db.exec('CREATE TABLE IF NOT EXISTS workflow_runs (id TEXT PRIMARY KEY,repo TEXT NOT NULL,revision INTEGER NOT NULL,updated INTEGER NOT NULL,summary TEXT NOT NULL,data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS workflow_runs_by_repo ON workflow_runs(repo,updated DESC)');
      db.prepare('INSERT INTO workflow_runs VALUES (?,?,?,?,?,?)').run(run.id,run.repoId,run.revision,run.updatedAt,
        JSON.stringify(summary(run)),JSON.stringify(run));
      return;
    }
    const saved=db.prepare('UPDATE workflow_runs SET revision=?,updated=?,summary=?,data=? WHERE id=? AND repo=? AND revision=?')
      .run(run.revision,run.updatedAt,JSON.stringify(summary(run)),JSON.stringify(run),run.id,run.repoId,previous);
    if(!saved.changes)throw Error('另一窗口已修改执行记录，请重新核对。');
  });
}
