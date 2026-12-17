import {roles} from './team-work.mjs';

const manual=['task_list','task_dispatch','task_status','task_cancel','task_observe','task_result'];
const object=(properties={},required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const text={type:'string'};
const paths={type:'array',items:text,maxItems:40};
const job=object({
  name:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,30}$'},groupId:text,role:{type:'string',enum:roles},
  instruction:{...text,maxLength:1200},read:paths,write:{...paths,maxItems:20},after:{type:'array',items:text}
});
const team=[
  {name:'team_plan',description:'Split one owner request into parallel jobs on this window’s delegated groups. Use task_list first. Specify relative file paths, include all needed inputs. One writer per file. Analyst and tester are read-only. List prerequisites first by name in after. An independent reviewer runs on reviewGroup after all jobs. Call team_status with wait=true until reviewed.',inputSchema:object({goal:{...text,maxLength:1800},jobs:{type:'array',items:job,minItems:1,maxItems:12},reviewGroup:text})},
  {name:'team_status',description:'Inspect plan and results. wait=true waits for progress. Do not duplicate launches.',inputSchema:object({wait:{type:'boolean'}},[])},
  {name:'team_repair',description:'Only after a review rejection. Pick the one responsible job from repairable. Reuse its staged output, original scope and assigned group, then review the whole result again. One correction per plan.',inputSchema:object({id:text,job:text})},
  {name:'team_apply',description:'Apply reviewed files to the approved project after checking reports and unchanged originals. Verify the applied result.',inputSchema:object({id:text})},
  {name:'team_cancel',description:'Stop pending and active jobs of this plan on cancellation.',inputSchema:object({id:text})}
];
export const tools=[...manual,...team.map(t=>t.name)];
export function definitions(enabled=false) {
  const tasks=manual.map(name=>({name,description:name==='task_dispatch'?'Dispatch an owner-approved manual task only.':name.replaceAll('_',' '),
    inputSchema:name==='task_list'?object():object({taskId:text,revision:{type:'integer'}})}));
  return enabled?[...tasks,...team]:tasks;
}
