import {remainingEvaluationCalls} from './review-eval.mjs';

export function beginCall(review,task,model){
  if(!review.callRecords){
    review.callRecords=[];
    review.partialLog=true;
  }
  const type=review.mode==='structure'?(review.groups?'draft':'catalog'):task.type;
  const index=type==='draft'?review.progress.done-1:review.batchEnds?review.progress.done:task.caseIndex;
  review.callRecords.push({type,caseIndex:index,at:Date.now(),model,status:'running'});
}

export function endCall(review,status,result,error){
  const record=review.callRecords?.at(-1);
  if(record?.status!=='running')return;
  record.status=status;
  if(typeof result?.session==='string')record.session=result.session.slice(0,256);
  if(typeof result?.model==='string')record.model=result.model.slice(0,256);
  if(error)record.error=String(error.message||error).slice(0,500);
}

export function callReport(review){
  const records=review.callRecords??[];
  const count=review.cases?.length??1;
  const structure=review.mode==='structure',deep=review.mode==='deep';
  const initial=deep?[1+7*count,1+10*count]:[review.batchEnds?.length??1];
  let planned=1,remaining=review.phase==='review'?1:0;
  if(structure||review.batchEnds){
    planned=review.progress?.total??null;
    if(planned)remaining=planned-review.progress.done;
  }else if(deep){
    planned=review.experiment?initial[review.experiment.groups.includes('edited')?1:0]:null;
    remaining=review.experiment?remainingEvaluationCalls(review):null;
  }
  if(review.phase==='cancelled')remaining=0;
  return {initial,planned,remaining,actual:records.length,partial:!!review.partialLog||!review.callRecords,
    completed:records.filter(r=>r.status==='done').length,records,skipped:review.skipped??[]};
}
