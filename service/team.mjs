import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {newPlan, prepareUnit, collectUnit, applyPlan, checkGrant} from './team-work.mjs';

export function teamManager({root,groups,tasks,bridge,alive}) {
  const running=new Map();
  const applying=new Set();
  const own=(state,id)=>state.sessions.find(s=>s.sessionId===id);
  function summary(state,id) {
    const session=own(state,id);
    const plan=session?.plan;
    if(!plan)return {state:'EMPTY'};
    return {id:plan.id,goal:plan.goal,state:plan.state,reason:plan.reason,applied:plan.applied,
      repairable:plan.state==='BLOCKED'&&plan.reviewRejected&&!plan.firstReview?
        plan.units.filter(u=>u.write.length&&!plan.units.some(v=>v.role!=='reviewer'&&v.after.includes(u.name))).map(u=>u.name):[],
      jobs:plan.units.map(unit=>{
        const task=state.tasks.find(t=>t.taskId===unit.taskId);
        return {name:unit.name,groupId:unit.groupId,role:unit.role,after:unit.after,
          state:task?.state||'PENDING',resetAt:task?.resetAt,taskId:unit.taskId,summary:unit.summary};
      })};
  }
  async function update(id,planId,fn) {
    return tasks.teamTransaction(state=>{
      const session=own(state,id);
      if(!session?.grant||session.plan?.id!==planId)throw new Error('Plan changed');
      return fn(session.plan,state,session);
    });
  }
  async function block(id,planId,reason) {
    await update(id,planId,plan=>{
      if(['ACTIVE','APPLYING','REVIEWED'].includes(plan.state)) {
        plan.state='BLOCKED';
        plan.reason=reason;
      }
    });
  }
  async function advance(id) {
    const state=await tasks.get();
    const session=own(state,id);
    const plan=session?.plan;
    if(plan?.state!=='ACTIVE')return;
    try {
      await alive(id);
      const jobs=plan.units.map(unit=>({unit,task:state.tasks.find(t=>t.taskId===unit.taskId)}));
      for(const {unit,task} of jobs) {
        if(!task||task.state==='DONE')continue;
        if(['READY','DISPATCHING','UNCERTAIN','CANCELED','FAILED'].includes(task.state))throw new Error('Check task '+unit.name+' before continuing.');
        if(task.state!=='RUNNING')continue;
        const result=await bridge(id).call('get_agent_result',{sessionId:task.childId});
        if(!result.replyReady) {
          if(result.session?.status==='needs_approval') {
            await update(id,plan.id,p=>{p.reason='Worker needs owner approval: '+unit.name;});
          } else if(plan.reason==='Worker needs owner approval: '+unit.name) {
            await update(id,plan.id,p=>{delete p.reason;});
          }
          if(result.session?.exitCode!=null||['stopped','exited'].includes(result.session?.status))
            throw new Error('Worker exited: '+unit.name);
          continue;
        }
        const text=String(result.text||'').trim();
        if(!/^TEAM_PASS(?:\s+|[.:—-]\s*)\S/u.test(text)||result.truncated||['length','content_filter','error'].includes(result.finishReason)) {
          await update(id,plan.id,(p,s)=>{
            s.tasks.find(t=>t.taskId===unit.taskId).state='FAILED';
            if(unit.role==='reviewer'&&/^TEAM_BLOCKED\b[\s:.-]+\S/u.test(text)&&!result.truncated&&
              !['length','content_filter','error'].includes(result.finishReason))p.reviewRejected=true;
            p.units.find(u=>u.taskId===unit.taskId).summary=text.slice(0,1200);
          });
          throw new Error('Worker did not confirm success: '+unit.name);
        }
        const outputs=await collectUnit(root,plan,unit,task);
        await update(id,plan.id,(p,s)=>{
          const current=s.tasks.find(t=>t.taskId===unit.taskId);
          if(p.state!=='ACTIVE'||current.state!=='RUNNING')throw new Error('Task changed');
          current.state='DONE';
          if(p.reason==='Worker needs owner approval: '+unit.name)delete p.reason;
          delete current.prompt;
          Object.assign(p.units.find(u=>u.taskId===unit.taskId),{outputs,summary:text.slice(0,1200)});
          if(unit.name==='review')p.state='REVIEWED';
        });
        task.state='DONE';
        unit.summary=text.slice(0,1200);
      }
      const busy=new Set(jobs.filter(j=>j.task&&j.task.state!=='DONE').map(j=>j.unit.groupId));
      const completed=new Set(jobs.filter(j=>j.task?.state==='DONE').map(j=>j.unit.name));
      const launches=[];
      for(const {task,unit} of jobs) {
        if(busy.size>=session.grant.limit)break;
        if(task||busy.has(unit.groupId)||!unit.after.every(name=>completed.has(name)))continue;
        await checkGrant(groups,session,unit.groupId);
        const prepared=await prepareUnit(root,plan,unit);
        await update(id,plan.id,(p,s)=>{
          if(p.state!=='ACTIVE'||s.tasks.some(t=>t.taskId===unit.taskId))throw new Error('Duplicate job');
          s.tasks.push({...prepared,sessionId:id,groupId:unit.groupId,taskId:unit.taskId,
            revision:1,state:'READY',childId:null,teamId:p.id});
        });
        busy.add(unit.groupId);
        launches.push(unit);
      }
      const outcomes=await Promise.allSettled(launches.map(unit=>
        tasks.model(id,'task.dispatch',{taskId:unit.taskId,revision:1},bridge(id),plan.id)));
      if(outcomes.some(row=>row.status==='rejected'))throw new Error('Launch unconfirmed. Inspect existing tasks before retrying.');
    } catch(error) {
      await block(id,plan.id,error.code?'Worker file or session unavailable':error.message.slice(0,200));
    }
  }
  function tick(id) {
    if(!running.has(id))running.set(id,advance(id).finally(()=>running.delete(id)));
    return running.get(id);
  }
  async function call(id,name,args) {
    const state=await tasks.get();
    const session=own(state,id);
    if(!session?.grant)throw new Error('Window has no delegated groups.');
    if(name==='team_plan') {
      if(session.plan&&!['APPLIED','CANCELED'].includes(session.plan.state))return summary(state,id);
      const plan=await newPlan(groups,session,args,root);
      await tasks.teamTransaction(async s=>{
        const current=own(s,id);
        if(current.plan?.id!==session.plan?.id)throw new Error('Concurrent plan');
        if(current.plan) {
          const previous=current.plan;
          const history=s.tasks.filter(t=>t.teamId===previous.id&&t.sessionId===id);
          const archive=join(root,'teams',previous.id,'completed.json');
          await writeFile(archive,JSON.stringify({plan:previous,tasks:history}),{flag:'wx',mode:0o600}).catch(e=>{if(e.code!=='EEXIST')throw e;});
          s.tasks=s.tasks.filter(t=>!history.includes(t));
        }
        if(s.tasks.length+plan.units.length>128)throw new Error('Task capacity reached');
        current.plan=plan;
      });
      void tick(id).catch(()=>{});
    } else if(name==='team_status') {
      if(args.wait===true&&session.plan?.state==='ACTIVE') {
        const before=JSON.stringify(summary(state,id));
        const until=Date.now()+14000;
        while(Date.now()<until) {
          await new Promise(resolve=>setTimeout(resolve,1000));
          if(before!==JSON.stringify(summary(await tasks.get(),id)))break;
        }
      }
    } else if(name==='team_repair') {
      const current=summary(state,id);
      if(!current.repairable?.includes(args.job)||current.id!==args.id)throw new Error('No targeted repair available');
      await update(id,args.id,async(p,s,owner)=>{
        if(p.state!=='BLOCKED'||p.firstReview||!p.reviewRejected||s.tasks.length>126)throw new Error('Already repaired or unavailable');
        const unit=p.units.find(u=>u.name===args.job),review=p.units.find(u=>u.role==='reviewer');
        await checkGrant(groups,owner,unit.groupId);
        await checkGrant(groups,owner,review.groupId);
        p.firstReview=structuredClone([unit,review]);
        const note=review.summary.slice(0,600);
        for(const target of [unit,review]){
          target.taskId='team-'+randomUUID()+'-'+target.name;
          target.repair=note;
          delete target.outputs;
          delete target.summary;
        }
        p.reviewRejected=false;
        delete p.reason;
        p.state='ACTIVE';
      });
      void tick(id).catch(()=>{});
    } else if(name==='team_apply') {
      const plan=session.plan;
      if(plan?.id!==args.id||plan.state!=='REVIEWED'||applying.has(session.cwd))throw new Error('Review required');
      applying.add(session.cwd);
      try {
        await update(id,plan.id,p=>{
          if(p.state!=='REVIEWED')throw new Error('Not ready');
          p.state='APPLYING';
        });
        const applied=await applyPlan(root,session,plan);
        await update(id,plan.id,p=>{p.state='APPLIED';p.applied=applied;});
      } catch(error) {
        await block(id,plan.id,error.code?'File operation failed, inspect staging':error.message);
      } finally {applying.delete(session.cwd);}
    } else if(name==='team_cancel') {
      await update(id,args.id,p=>{
        if(!['ACTIVE','BLOCKED','REVIEWED','CANCELING'].includes(p.state))throw new Error('Cannot cancel');
        p.state='CANCELING';
      });
      if(running.has(id))await running.get(id);
      const children=(await tasks.get()).tasks.filter(t=>t.teamId===args.id&&t.sessionId===id&&!['DONE','FAILED','CANCELED'].includes(t.state));
      const results=await Promise.allSettled(children.map(t=>tasks.model(id,'task.cancel',{taskId:t.taskId,revision:1},bridge(id),args.id)));
      await update(id,args.id,p=>{
        p.state=results.every(r=>r.status==='fulfilled')?'CANCELED':'BLOCKED';
        if(p.state==='BLOCKED')p.reason='Stop not confirmed. Inspect running sessions.';
      });
    } else throw new Error('Unknown team operation');
    return summary(await tasks.get(),id);
  }
  return {call,tick};
}
