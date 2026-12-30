import {randomUUID} from 'node:crypto';

function field(value,label,max,optional=false){
  if(optional&&value===undefined)return '';
  if(typeof value!=='string'||(!optional&&!value.trim())||!value.isWellFormed()||value.includes('\0')||value.length>max)
    throw Error(label+'须为有效文本，最多 '+max+' 个字符'+(optional?'':'，不能为空'));
  return value;
}

// Only copy task inputs. Evaluation state and scores are never imported from a template or a client.
function inputs(item,allowUnnamed=false){
  return {
    name:field(item?.name,'任务名称',80,allowUnnamed).trim(),
    task:field(item?.task,'验证任务',16000),
    material:field(item?.material,'文字材料',16000,true),
    rubric:field(item?.rubric,'评分规则',4000),
    standard:field(item?.standard,'通过标准',4000,true)
  };
}

export function validationCases(request){
  const items=request.cases===undefined?[request]:request.cases;
  if(!Array.isArray(items)||!items.length||items.length>20)throw Error('请选择 1 至 20 项验证任务');
  return items.map(item=>inputs(item,items.length===1));
}

export function templateAction(manager,{op,repoId,template,id,updatedAt}){
  manager.repo(repoId);
  const {db}=manager;
  if(op==='templates'){
    return db.prepare('SELECT id,data,updatedAt FROM review_templates WHERE repo=? ORDER BY updatedAt DESC,rowid DESC')
      .all(repoId).map(({id,data,updatedAt})=>({id,...JSON.parse(data),updatedAt}));
  }
  const editing=op==='saveTemplate';
  if(editing)({id,updatedAt}=template??{});
  const value=editing?inputs(template):null;
  if(editing&&id===undefined){
    const result={id:randomUUID(),...value,updatedAt:Date.now()};
    db.prepare('INSERT INTO review_templates(id,repo,data,updatedAt) VALUES(?,?,?,?)')
      .run(result.id,repoId,JSON.stringify(value),result.updatedAt);
    return result;
  }
  if(typeof id!=='string'||!Number.isSafeInteger(updatedAt))throw Error('请重新选择任务模板');
  const next=Math.max(Date.now(),updatedAt+1);
  const result=editing
    ?db.prepare('UPDATE review_templates SET data=?,updatedAt=? WHERE repo=? AND id=? AND updatedAt=?')
      .run(JSON.stringify(value),next,repoId,id,updatedAt)
    :db.prepare('DELETE FROM review_templates WHERE repo=? AND id=? AND updatedAt=?').run(repoId,id,updatedAt);
  if(!result.changes)throw Error('任务模板已变化或不属于此仓库，请重新选择');
  return editing?{id,...value,updatedAt:next}:true;
}
