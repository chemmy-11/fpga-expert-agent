import type Database from 'better-sqlite3'
import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import {readFileSync,existsSync,statSync} from 'node:fs'
import {join} from 'node:path'
import type {liveService} from './live.ts'
import {tasks} from './tasks.ts'
import {edits} from './changes.ts'
import {skillHash} from './kb.ts'
import {amd} from './amd.ts'
import {draft,editInput,upload,amdQuery,id} from '../../../packages/contracts/src/index.ts'
import {digest,sha} from '../../../packages/runner/src/recipe.ts'
import {inspect,scrub} from '../../../packages/runner/src/verify.ts'
import {WorkspaceError} from './workspace.ts'
import {now} from './mock.ts'

import {review} from '../../../packages/contracts/src/index.ts'
import {confirm} from '../../../packages/contracts/src/index.ts'
export function operations(server:FastifyInstance,db:Database.Database,live:ReturnType<typeof liveService>,dir:string){
 const t=tasks(db,live.ws,dir,live.create),e=edits(db,live.ws,dir),kb=live.kb
 const int=setInterval(()=>{try{t.dispatch()}catch{server.log.error('Task reconciliation failed')}},2000)
 int.unref()
 server.addHook('onClose',async()=>{clearInterval(int);t.close()})
 server.register(async s=>{
 s.addHook('onRequest',async(req,rep)=>{
 if(req.method==='POST'&&(req.headers['x-fpe-action']!=='user'||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return rep.code(403).send({error:{message:'请在本机界面操作'}})
 rep.header('cache-control','no-store')
 })
 const get=(path:string,fn:(key:string,q:any)=>unknown)=>s.get('/api/v1/'+path,async req=>({data:await fn(id.parse((req.params as any).id??'local'),req.query)}))
 const post=<T extends z.ZodType>(path:string,schema:T,fn:(body:z.output<T>,key:string)=>unknown,bodyLimit=65536)=>s.post('/api/v1/'+path,{bodyLimit},async req=>{
 const key=id.parse((req.params as any).id??'local')
 const k=id.parse(req.headers['idempotency-key'])
 const body=schema.parse(req.body)
 const hash=sha(JSON.stringify(body)),route=path+'/'+key
 const seen=db.prepare("SELECT body_sha,response_json FROM requests WHERE actor='local' AND route=? AND request_key=?").get(route,k) as any
 if(seen){if(seen.body_sha!==hash||!seen.response_json)throw new WorkspaceError('重试冲突',409);return JSON.parse(seen.response_json)}
 const data=await fn(body,key) as any
 const result={data}
 if(!path.startsWith('docs/')&&path!=='changes/propose')db.prepare("INSERT INTO requests VALUES('local',?,?,?,'done',?,?)").run(route,k,hash,JSON.stringify(result),now())
 return result
 })
 get('tasks/:id',p=>t.list(p))
 post('tasks',draft,b=>t.add(b))
 post('tasks/:id/revise',draft,(b,key)=>t.add(b,key))
 get('tasks/:id/plan',key=>t.plan(key))
 post('tasks/:id/start',z.strictObject({digest:id}),(b,key)=>t.start(key,b.digest))
 post('tasks/:id/accept',review,(b,key)=>t.accept(key,b))
 post('runs/:id/export',z.strictObject({}),(b,k)=>t.exportRun(k))
 get('runner',()=>t.queue.db.prepare('SELECT id,kind,state,stage,beat,reason,created,cancel FROM queue ORDER BY rowid DESC LIMIT 50').all())
 get('runner/:id/log',(k,q)=>t.log(k,z.string().optional().parse(q.name)))
 get('runner/:id/evidence',k=>{
 const r=t.queue.get(k)
 if(r?.state!=='succeeded')throw new WorkspaceError('作业尚无完整收据')
 return inspect(join(dir,'jobs',k),r)
 })
 post('runner/:id/cancel',z.strictObject({}),(b,k)=>{t.queue.cancel(k);return {id:k}})
 get('artifacts/:id',k=>{
 const a=db.prepare('select * from artifacts where id=?').get(k) as any
 if(!a||!/\.(log|rpt|json)$|^diagnosis$/i.test(a.kind))throw new WorkspaceError('仅可预览文本证据')
 const p=join(dir,'store','sha256',a.sha)
 if(!existsSync(p)||digest(p)!==a.sha)throw new WorkspaceError('证据已变化')
 return {text:scrub(readFileSync(p,'utf8').slice(0,128000)),sha:a.sha,size:statSync(p).size}
 })
 post('changes/propose',editInput,b=>e.propose(b),2100000)
 post('changes/:id/apply',confirm,(b,key)=>e.apply(key,b.digest,b.allow))
 get('changes/:id',key=>e.list(key))
 get('knowledge/:id',(p,q)=>q.q?kb.search(p,z.string().min(1).max(100).parse(q.q)):kb.list(p))
 post('knowledge/upload',upload,b=>kb.ingest(b),16500000)
 post('knowledge/:id/remove',z.strictObject({projectId:id}),(b,k)=>kb.remove(b.projectId,k))
 post('knowledge/:id/rebuild',z.strictObject({projectId:id}),(b,k)=>kb.rebuild(b.projectId,k))
 post('docs/search',amdQuery,async b=>{
 const result=await amd(b)
 const key=sha(JSON.stringify(b))
 const saved=db.prepare("select payload_json from events where topic='amd.cached' and entity_id=? order by seq desc limit 1").pluck().get(key)
 if(result.cards.length)db.prepare("INSERT INTO events(workspace_id,topic,entity_id,payload_json,created_at) VALUES('demo','amd.cached',?,?,?)").run(key,JSON.stringify(result.cards),now())
 else if(saved)return {...result,cards:JSON.parse(String(saved)),archived:true}
 return result
 })
 get('skills',()=>{
 const lock=JSON.parse(readFileSync(new URL('../../../skills/lock.json',import.meta.url),'utf8'))
 return {tag:lock.tag,commit:lock.commit,digest:skillHash(),entries:lock.entries.map((v:any)=>({name:v.name,mode:v.mode,from:v.before?.version,to:v.after?.version,changed:v.changed.length}))}
 })
 })
}
