import Database from 'better-sqlite3'
import {join} from 'node:path'
import {mkdirSync,existsSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {inspect,scrub} from './verify.ts'
import {ledger,home,now,valid} from './ledger.ts'
import {execute,busy,atomic,snapshotInputs} from './recipe.ts'
const q=ledger(home)
const cache=join(home,'runner','frozen')
mkdirSync('D:/fpe-data/runner',{recursive:true})
const gate=new Database('D:/fpe-data/runner/host.lock.sqlite',{timeout:0})
gate.exec('BEGIN EXCLUSIVE')
const args=process.argv.slice(2)
for(const k of args){
 if(k!=='arb3'&&k!=='dcp')throw Error('unsupported')
 const id=randomUUID().replaceAll('-','').slice(0,16)
 snapshotInputs(k,cache);q.submit(id,k);console.log(id,k)
}
for(const old of q.db.prepare("select * from queue where state in ('starting','running','cancelling','collecting')").all() as any[]){
 if(valid(old)&&old.nonce&&existsSync(join(home,'jobs',old.id,'result.json'))&&!inspect(join(home,'jobs',old.id),{...old,state:'succeeded'}).findings.some(f=>f.key==='integrity')){
 q.db.prepare("update queue set state='succeeded',stage='recovered',beat=? where id=?").run(now(),old.id);continue
 }
 q.db.prepare("update queue set state='unknown',reason='worker interrupted, check process identity' where id=?").run(old.id)
}
let shutdown=false
process.on('SIGINT',()=>{shutdown=true})
process.on('SIGTERM',()=>{shutdown=true})
while(!shutdown){
 const row=q.claim()
 if(!row){await sleep(1000);continue}
 const {id,nonce,kind}=row
 const dir=join(home,'jobs',id)
 const change=(state:string,stage='',reason='')=>{
 q.db.transaction(()=>{
 q.db.prepare('update queue set state=?,stage=?,beat=?,reason=? where id=? and nonce=?').run(state,stage,now(),reason,id,nonce)
 q.db.prepare('insert into journal(id,at,state,stage) values(?,?,?,?)').run(id,now(),state,stage)
 })()
 console.log(now(),id,state,stage,reason)
 }
 const deadline=Date.now()+(kind==='arb3'?15:180)*60000
 const cancelled=()=>!!q.get(id)?.cancel||Date.now()>deadline
 const beat=setInterval(()=>q.db.prepare('update queue set beat=? where id=?').run(now(),id),5000)
 try{
 if(busy()){change('blocked','external');await sleep(5000);continue}
 if(existsSync(dir))throw Error('existing execution folder')
 mkdirSync(dir,{recursive:true})
 atomic(join(dir,'owner.json'),{id,nonce,pid:process.pid,started:now(),birth:Date.now()-process.uptime()*1000})
 const steps=await execute(dir,kind,s=>change('running',s),cancelled,cache)
 change('collecting','hashing')
 atomic(join(dir,'result.json'),{id,kind,nonce,steps,completed:now()})
 if(inspect(dir,{...row,state:'succeeded'}).findings.some(f=>f.key==='integrity'))throw Error('receipt incomplete')
 change('succeeded','collected')
 }catch(e:any){
 change(q.get(id)?.cancel?'cancelled':'failed',q.get(id).stage,Date.now()>deadline?'budget exceeded':scrub(e.message))
 }finally{clearInterval(beat)}
}
gate.close();q.db.close()
