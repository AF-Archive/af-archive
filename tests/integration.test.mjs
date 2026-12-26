import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createContext,runInContext} from 'node:vm'
import worker from '../src/worker.mjs'

const db=new DatabaseSync(':memory:')
db.exec(readFileSync('tests/local.sql','utf8'))
db.exec(readFileSync('migrations/001-community.sql','utf8'))
const objects=new Map()
const env={
  SITE_TITLE:'Demo',ALLOW_LEGACY_UPLOAD:'yes',ADMIN_PASSWORD:'test-admin',UPLOAD_PASSWORD:'test-uploader',
  DB:{prepare(sql){
    const stmt=db.prepare(sql)
    let args=[]
    return {bind(...values){args=values;return this},first:()=>stmt.get(...args),
      all:()=>({results:stmt.all(...args)}),run:()=>stmt.run(...args)}
  }},
  MEDIA:{
    put:async(k,v)=>objects.set(k,new Uint8Array(await new Response(v).arrayBuffer())),
    get(k){const body=objects.get(k);return body&&{size:body.length,body}},
    createMultipartUpload(){return {uploadId:'part/a+b'}},
    resumeMultipartUpload(key,id){
      assert.equal(id,'part/a+b')
      return {uploadPart(n){return {etag:'tag'+n}},
        complete(parts){assert.deepEqual(parts,[{etag:'tag1',partNumber:1}]);objects.set(key,new Uint8Array(6))}}
    }
  }
}
function get(path,options={}){
  return worker.fetch(new Request('https://example.test'+path,options),env,{})
}
const post=(path,data)=>get('/api/'+path,{method:'POST',body:data instanceof FormData?data:JSON.stringify(data)})
function form(password=''){
  const data=new FormData()
  data.set('file',new Blob(['sample']),'private-name.mp4')
  data.set('thumb',new Blob(['thumbnail']),'thumb.jpg')
  data.set('category','Clips')
  data.set('title','New clip')
  data.set('password',password)
  return data
}
test('guest batch item stays private until review, with authenticated no-store preview',async()=>{
  const {id,approved}=await (await post('upload',form())).json()
  assert.equal(approved,0)
  const path='/media/'+id+'.mp4'
  assert.equal((await get(path)).status,404)
  assert.equal((await get('/media/'+id+'-thumb.jpg')).status,404)
  assert.equal((await get('/item/'+id)).status,404)
  const review=await post('pending',{password:env.ADMIN_PASSWORD})
  const cookie=review.headers.get('Set-Cookie').split(';')[0]
  assert.equal((await review.json())[0].filename,id+'.mp4')
  const preview=await get(path,{headers:{Cookie:cookie}})
  assert.equal(preview.status,200)
  assert.equal(preview.headers.get('Cache-Control'),'private, no-store')
  db.exec('UPDATE review_sessions SET expires_at=0')
  assert.equal((await get(path,{headers:{Cookie:cookie}})).status,404)
  assert.equal((await post('approve',{id,password:env.ADMIN_PASSWORD,action:'approve'})).status,200)
  assert.equal((await get(path)).status,200)
  assert.equal((await get('/item/'+id)).status,200)
})
test('trusted uploads publish directly, invalid codes fail, admin privileges stay separate',async()=>{
  assert.equal((await post('upload',form('DEMO'))).status,401)
  const {id,approved}=await (await post('upload',form(env.UPLOAD_PASSWORD))).json()
  assert.equal(approved,1)
  assert.equal((await post('edit',{id,password:env.UPLOAD_PASSWORD})).status,401)
  for(const field of ['title','category']){
    const data=form()
    data.delete(field)
    assert.equal((await post('upload',data)).status,400)
  }
})
test('multipart approval comes from the recorded start, never the browser',async()=>{
  const data=form()
  data.delete('file')
  data.set('filename','sample.mp4')
  data.set('size','6')
  const start=await (await post('multipart/start',data)).json()
  const query=new URLSearchParams({key:start.key,uploadId:start.uploadId,partNumber:1})
  const part=await get('/api/multipart/part?'+query,{method:'PUT',body:'sample',headers:{'Content-Length':'6'}})
  const payload=new FormData()
  payload.set('data',JSON.stringify({...start,parts:[await part.json()],isTrusted:true}))
  const result=await (await post('multipart/complete',payload)).json()
  assert.equal(result.approved,0)
  assert.equal((await get('/media/'+start.key)).status,404)
})

function client(){
  const elements={}
  const el=()=>({innerHTML:'',querySelector:()=>({}),value:'',insertAdjacentHTML(){},addEventListener(){},showModal(){this.open=true},
    pause(){},classList:{remove(){},toggle(){}},showPopover(){}})
  const document={querySelector:s=>elements[s]??=el(),addEventListener(){}}
  const ctx=createContext({document,crypto,location:{pathname:'/'},fetch:get,localStorage:{getItem(){},setItem(){}},
    clearTimeout,setTimeout:()=>0,URL,URLSearchParams,FormData,generateThumb:async()=>null})
  const run=s=>runInContext(s,ctx)
  const js=readFileSync('public/gallery.js','utf8')
  run(js.replace('\nloadCatalog()\n','\n'))
  return {run,ctx}
}
test('gallery transport uploads to Worker then reads its actual catalog response',async()=>{
  const {run,ctx}=client()
  ctx.row={file:new File(['sample'],'my-clip.mp4'),category:{value:'Clips'},title:{value:'Night sample'},author:{value:'Test'},tags:{value:'test-tag'}}
  const result=await run('transfer(row,"test-uploader",()=>{})')
  await run('loadCatalog()')
  assert.ok(run('items.some(x=>x.title==="Night sample"&&x.tags==="test-tag")'))
  assert.ok(run('main.innerHTML').includes(result.id+'.mp4'))
  assert.ok(!run('main.innerHTML').includes('private-name'))
})
test('playback skips photos, stops at the end, respects drafts and autoplay preference',()=>{
  const {run}=client()
  run(`items=['mp4','jpg','mp4'].map((ext,i)=>mapItem({id:i,media:'/media/'+i+'.'+ext,title:'Test',category:'Clips'},i));queue=items;show(items[0])`)
  run("$('#message').value='draft';$('dialog video').onended()")
  assert.equal(run('playing.i'),0)
  run("$('#message').value='';state.auto=false;$('dialog video').onended()")
  assert.equal(run('playing.i'),0)
  run("state.auto=true;$('dialog video').onended()")
  assert.equal(run('playing.i'),2)
  run("$('dialog video').onended()")
  assert.equal(run('playing.i'),2)
})

const social=(action,body)=>get('/api/community/'+action,{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
})
async function sample(){
  const {id}=await (await post('upload',form(env.UPLOAD_PASSWORD))).json()
  return {id,token:crypto.randomUUID()}
}
test('hearts are idempotent and current totals reach the gallery',async()=>{
  const first=await sample()
  for(let i=0;i<2;i++){
    const result=await social('heart',{...first,active:true})
    assert.equal((await result.json()).likes,1)
  }
  const second={...first,token:crypto.randomUUID()}
  assert.equal((await (await social('heart',{...second,active:true})).json()).likes,2)
  const row=(await (await get('/api/catalog')).json()).items.find(x=>x.id===first.id)
  assert.equal(row.likes,2)
  assert.equal(row.recent,2)
  assert.equal((await (await social('heart',{...second,active:false})).json()).likes,1)
})
test('comments appear immediately with per-item anonymous authors and restricted deletion',async()=>{
  const a=await sample(),b={...a,token:crypto.randomUUID()}
  const [comment]=await (await social('comment',{...a,text:'Question'})).json()
  assert.equal(comment.mine,true)
  const rows=await (await social('comment',{...b,parent:comment.id,text:'Reply'})).json()
  assert.equal(rows[0].mine,false)
  assert.equal(rows[1].parent,comment.id)
  assert.notEqual(rows[0].author,rows[1].author)
  assert.ok(!JSON.stringify(rows).includes(a.token))
  assert.ok(!('author_key' in rows[0]))
  assert.equal((await (await social('remove',{...b,comment:comment.id})).json()).length,2)
  assert.equal((await (await social('remove',{...a,comment:comment.id})).json()).length,1)
  assert.equal((await social('comment',{...a,text:' '.repeat(40)})).status,400)
  assert.equal((await social('moderate',{task:'removeComment',id:rows[1].id,password:env.ADMIN_PASSWORD})).status,200)
  assert.deepEqual(await (await social('thread',b)).json(),[])
})
test('pending media cannot receive votes or comments',async()=>{
  const {id}=await (await post('upload',form())).json()
  for(const action of ['heart','comment','thread']){
    assert.equal((await social(action,{id,token:crypto.randomUUID(),active:true,text:'test'})).status,404)
  }
})
test('link suggestions require review, reject unsafe protocols and support removal',async()=>{
  const entry={title:'Reference',url:'https://example.org/',notes:'A source'}
  const catalog=async()=> (await get('/api/community/links')).json()
  assert.equal((await social('submit',{...entry,url:'javascript:void(0)'})).status,400)
  assert.equal((await social('submit',entry)).status,200)
  assert.deepEqual(await catalog(),[])
  const admin=body=>social('moderate',{password:env.ADMIN_PASSWORD,...body})
  const {sources}=await (await admin({task:'list'})).json()
  const id=sources[0].id
  assert.equal((await admin({id,task:'approveSource',password:env.UPLOAD_PASSWORD})).status,401)
  await admin({id,task:'approveSource'})
  assert.deepEqual(await catalog(),[{id,...entry}])
  await admin({id,task:'removeSource'})
  assert.deepEqual(await catalog(),[])
})

test('keys are shown once, upload-only, individually revocable and checked on completion',async()=>{
  const manage=body=>get('/api/contributors',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({password:env.ADMIN_PASSWORD,...body})})
  const {code,keys}=await (await manage({action:'create',label:'Test'})).json()
  assert.ok(code.startsWith('af_'))
  assert.ok(!JSON.stringify(keys).includes(code))
  assert.ok(!JSON.stringify(await (await manage({action:'list'})).json()).includes(code))
  assert.equal((await (await post('upload',form(code))).json()).approved,1)
  assert.equal((await manage({action:'list',password:code})).status,401)
  assert.equal((await post('pending',{password:code})).status,401)
  const data=form(code)
  data.delete('file')
  data.set('filename','sample.mp4')
  data.set('size','6')
  const start=await (await post('multipart/start',data)).json()
  const query=new URLSearchParams({key:start.key,uploadId:start.uploadId,partNumber:1})
  const part=await get('/api/multipart/part?'+query,{method:'PUT',body:'sample',headers:{'Content-Length':'6'}})
  const payload=new FormData()
  payload.set('data',JSON.stringify({...start,parts:[await part.json()]}))
  const other=await (await manage({action:'create',label:'Second'})).json()
  await manage({action:'revoke',id:keys[0].id})
  assert.equal((await (await post('multipart/complete',payload)).json()).approved,0)
  assert.equal((await post('upload',form(code))).status,401)
  assert.equal((await (await post('upload',form(other.code))).json()).approved,1)
})
test('legacy upload credential can be disabled independently',async()=>{
  env.ALLOW_LEGACY_UPLOAD='no'
  try{assert.equal((await post('upload',form(env.UPLOAD_PASSWORD))).status,401)}
  finally{env.ALLOW_LEGACY_UPLOAD='yes'}
})

const admin=(route,data)=>post(route,{...data,password:env.ADMIN_PASSWORD})
const review=(id,action)=>admin('approve',{id,action})
globalThis.caches={default:{delete:async()=>true}}
env.MEDIA.delete=async key=>objects.delete(key)

test('stale reject cannot remove published media or its thumbnail',async()=>{
  const {id}=await (await post('upload',form())).json()
  assert.equal((await review(id,'approve')).status,200)
  assert.equal((await review(id,'reject')).status,409)
  assert.equal((await review(id,'approve')).status,409)
  assert.ok(objects.has(id+'.mp4')&&objects.has(id+'-thumb.jpg'))
  assert.equal((await get('/item/'+id)).status,200)
})
test('stale approval cannot resurrect a rejected item',async()=>{
  const {id}=await (await post('upload',form())).json()
  assert.equal((await admin('delete',{id})).status,409)
  assert.equal((await review(id,'reject')).status,200)
  assert.equal((await review(id,'approve')).status,409)
  assert.ok(!objects.has(id+'.mp4')&&!objects.has(id+'-thumb.jpg'))
  assert.equal((await get('/item/'+id)).status,404)
})
test('deletion preserves keys referenced by another record',async()=>{
  const a=await sample(), b=await sample()
  db.prepare('UPDATE media SET thumb_key=? WHERE id=?').run(a.id+'-thumb.jpg',b.id)
  assert.equal((await admin('delete',a)).status,200)
  assert.ok(objects.has(a.id+'-thumb.jpg'))
  assert.equal((await admin('delete',b)).status,200)
  assert.ok(!objects.has(a.id+'-thumb.jpg'))
})
test('failed storage removal is private immediately and independently retryable',async()=>{
  const {id}=await sample(),del=env.MEDIA.delete
  env.MEDIA.delete=async()=>{throw Error('simulated outage')}
  try{
    const result=await admin('delete',{id})
    assert.equal((await result.json()).cleanupPending,2)
    assert.equal((await get('/media/'+id+'.mp4')).status,404)
  }finally{env.MEDIA.delete=del}
  assert.equal((await admin('cleanup',{})).status,200)
  assert.ok(!objects.has(id+'.mp4')&&!objects.has(id+'-thumb.jpg'))
  assert.equal((await (await admin('cleanup',{})).json()).remaining,0)
})

test('the owner upload password cannot be the admin password',async()=>{
  const previous=env.UPLOAD_PASSWORD
  env.UPLOAD_PASSWORD=env.ADMIN_PASSWORD
  try{assert.equal((await post('upload',form(env.ADMIN_PASSWORD))).status,401)}
  finally{env.UPLOAD_PASSWORD=previous}
})

test('library counters handle one creator across multiple media types',()=>{
  const {run}=client()
  run(`items=['mp4','jpg'].map((ext,i)=>mapItem({id:i,media:'/media/'+i+'.'+ext,title:'Test',creator:'Preview Studio',category:'Clips'},i));paint()`)
  assert.equal(run("$('.stats').innerHTML"),'<span>2 FILES</span><span>1 VIDEO</span><span>1 CREATOR</span>')
  run('items.shift();paint()')
  assert.equal(run("$('.stats').innerHTML"),'<span>1 FILE</span><span>0 VIDEOS</span><span>1 CREATOR</span>')
})
