import {readFileSync,existsSync,lstatSync} from 'node:fs'
import {join} from 'node:path'
import {digest,inputs,sha,type Recipe} from './recipe.ts'
export const scrub=(s:string)=>s.replace(/(?:oc_sk_|sk-|gh[pousr]_|github_pat_)[\w.-]+/gi,'[redacted]').replace(/((?:api[_-]?key|access[_-]?token|authorization|password|secret|token)\s*["']?\s*[:=]\s*)[^\r\n,]+/gi,'$1[redacted]').replace(/(?:[A-Za-z]:[/\\](?:Users|FPGA|fpe-data)[/\\])[^\s"']+/gi,'[local-path]')
export type Finding={key:string,verdict:'pass'|'fail'|'insufficient'|'pending_manual',reason:string,file:string,line:number}
function finding(key:string,result:boolean|undefined,reason:string,file:string,line=1):Finding{
 return {key,verdict:result===undefined?'insufficient':result?'pass':'fail',reason,file,line}
}
export function sim(s:string,negative:boolean){
 const key=negative?'negative_control':'simulation',file=negative?'neg_sim.log':'pos_sim.log'
 const rows=s.split(/\r?\n/)
 const at=(r:RegExp)=>rows.findIndex(l=>r.test(l))+1
 const bad=at(/^\s*(?:ERROR:|FATAL:|\[ERROR\])|timeout/i)
 if(bad)return finding(key,false,'编译、运行错误或超时',file,bad)
 const pass=at(/^ARB3_TB: PASS$/),fail=at(/^ARB3_TB: FAIL$/)
 const hit=at(/^\[FPE_ROUTE\] (?:B lane=[012] AW=\d+ B=\d+|R lane=[012] AR=\d+ R=\d+)$/)
 if(!at(/^\$finish called/)||!at(/^INFO: .*Exiting xsim/))return finding(key,undefined,'缺少完整的 xsim 收尾',file)
 if(negative){
 const nums=rows[hit-1]?.match(/\d+/g)?.map(Number)
 const ok=!!nums&&nums.length===3&&nums[1]<=nums[2]&&hit<fail&&!pass
 return finding(key,ok,ok?rows[hit-1]:'未观察到预定响应路由缺陷',file,hit||fail||1)
 }
 const stages=[1,2,3].map((i)=>at(new RegExp('^\\[T'+i+'\\].*S00='+(i===3?10:12)+' S01='+(i===3?10:12)+' S02='+(i===3?10:12)+'(?:\\s|$)')))
 const ok=stages[0]>0&&stages[0]<stages[1]&&stages[1]<stages[2]&&stages[2]<pass&&!fail&&!at(/\[FAIL\]/)&&!!at(/^==== ARB3_TB: 0 errors ====/)
 return finding(key,ok,ok?'T1/T2 各 12，T3 各 10，零错误':'计数、顺序或最终结果不符',file,stages[0]||1)
}
export function timing(s:string){
 const rows=s.split(/\r?\n/),file='rpt_impl_timing_summary.rpt'
 const idx=rows.findIndex(l=>/WNS\(ns\).*TNS\(ns\).*WHS\(ns\).*THS\(ns\).*WPWS\(ns\).*TPWS\(ns\)/.test(l))
 if(!/Design State\s*:\s*.*(?:postRoute|Routed)/i.test(s)||!/Design\s*:\s*aurora_mem_bridge\b/.test(s)||!/Device\s*:\s*xcku060-ffva1156/.test(s)||!/Vivado v\.?2023\.1\b/.test(s)||!s.includes('Design Timing Summary')||idx<0)return finding('timing',undefined,'设计、工具、阶段或表头不匹配',file)
 const v=rows[idx+2]?.trim().split(/\s+/).map(Number)
 if(!v||v.length!==12||!v.every(Number.isFinite)||[3,7,11].some(i=>v[i]<1))return finding('timing',undefined,'缺少有效端点或列',file,idx+3)
 return finding('timing',[0,4,8].every(i=>v[i]>=0&&v[i+1]===0&&v[i+2]===0),'WNS/WHS/WPWS (ns) '+[v[0],v[4],v[8]].join(' / '),file,idx+3)
}
export function inspect(dir:string,row:{id:string,kind:Recipe,nonce:string,state:string}){
 const evidence:Record<string,string>={}
 const findings:Finding[]=[]
 const take=(name:string,expected?:string)=>{
 const p=join(dir,name)
 if(!lstatSync(p).isFile())throw Error('missing '+name)
 const h=digest(p)
 if(expected&&expected!==h)throw Error('hash mismatch '+name)
 evidence[name]=h
 return p
 }
 const read=(name:string)=>readFileSync(take(name),'utf8')
 try{
 const result=JSON.parse(read('result.json')),manifest=JSON.parse(read('inputs.json'))
 const owner=JSON.parse(read('owner.json'))
 if(!row.nonce||owner.id!==row.id||owner.nonce!==row.nonce||!Number.isFinite(owner.birth)||Date.parse(owner.started)>Date.parse(result.completed))throw Error('invalid owner identity')
 if(row.state!=='succeeded'||result.id!==row.id||result.nonce!==row.nonce||row.kind!==result.kind||manifest.recipe!==row.kind||JSON.stringify(inputs(row.kind))!==JSON.stringify(manifest.files))throw Error('receipt')
 const names=row.kind==='arb3'?['pos_compile','pos_elab','pos_sim','neg_compile','neg_elab','neg_sim']:['create_project','build_synth_only','build_impl']
 if(result.steps.length!==names.length)throw Error('missing stage')
 for(const [idx,name] of names.entries()){
 const step=result.steps[idx]
 if(!Number.isFinite(Date.parse(step.time))||Date.parse(step.time)<Date.parse(owner.started)||Date.parse(step.time)>Date.parse(result.completed)||step.commandSha&&step.commandSha!==sha(step.command))throw Error('invalid stage identity '+name)
 if(step.code!==0||step.name!==name||!step.hash)throw Error('stage '+name)
 const log=readFileSync(take(name+'.log',step.hash),'utf8')
 if(/^\s*(?:ERROR:|\[ERROR\]|FATAL:)/im.test(log))throw Error('tool error '+name)
 }
 for(const rel of Object.keys(inputs(row.kind))){
 if(!manifest.mapping[rel])throw Error('missing input')
 take('w/'+rel,manifest.mapping[rel])
 }
 if(row.kind==='arb3'){
 if(!result.steps[3].command.includes('axi_arb_3to1_defect.v')||!result.steps[0].command.includes('rtl/axi_arb_3to1.v'))throw Error('DUT mismatch')
 findings.push(sim(read('pos_sim.log'),false),sim(read('neg_sim.log'),true))
 }else{
 const prefix='w/project_13/'
 const dcp=JSON.parse(read('checkpoint.json'))
 take(prefix+'scripts/pre_impl_debug.dcp',dcp.sha)
 findings.push(finding('synthesis',true,'DCP 已核验','checkpoint.json'))
 const rpt=(f:string)=>read(prefix+'out/'+f+'.rpt')
 findings.push(timing(rpt('rpt_impl_timing_summary')))
 for(const f of ['route','check','drc','cdc','rpt_impl_clocks','rpt_impl_util']){
 const s=rpt(f)
 if(s.trim().length<120||/^\s*(?:ERROR:|\[ERROR\])/im.test(s))throw Error('report '+f)
 findings.push({key:f,verdict:'pending_manual',reason:'核对完整范围、严重项和适用例外',file:prefix+'out/'+f+'.rpt',line:1})
 }
 for(const f of ['scripts/probes.ltx','out/aurora_mem_bridge.bit','scripts/post_route.dcp'])if(!lstatSync(take(prefix+f)).size)throw Error('empty '+f)
 findings.push(finding('artifacts',true,'同一执行目录 bit/LTX/DCP 已取证','result.json'))
 }
 }catch(e:any){findings.push(finding('integrity',false,scrub(e.message),'result.json'))}
 return {findings,evidence,review:sha(JSON.stringify({findings,evidence}))}
}
export function checkBoard(scope:any,actual:any,at=Date.now()){
 if(!scope||scope.revoked||!Number.isFinite(scope.expires)||scope.expires<=at||!scope.owner||!scope.machine||!scope.device||!scope.bit||!scope.action)return false
 return ['owner','machine','device','bit','ltx','action','target','limits'].every(k=>scope[k]===actual?.[k])&&['discover','program','ila_capture','stimulus'].includes(actual.action)
}
