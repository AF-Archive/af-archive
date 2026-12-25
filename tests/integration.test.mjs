import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createContext,runInContext} from 'node:vm'
import worker from '../src/worker.mjs'

const db=new DatabaseSync(':memory:')
db.exec(`CREATE TABLE media(id TEXT PRIMARY KEY, filename TEXT, r2_key TEXT, category TEXT,
  tags TEXT, description TEXT, title TEXT, creator TEXT, uploaded_at INTEGER, approved INTEGER, thumb_key TEXT)`)
const objects=new Map()
const env={
  SITE_TITLE:'Demo',ADMIN_PASSWORD:'test-admin',UPLOAD_PASSWORD:'test-uploader',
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
  const el=()=>({innerHTML:'',value:'',insertAdjacentHTML(){},addEventListener(){},showModal(){this.open=true},
    pause(){},classList:{remove(){},toggle(){}},showPopover(){}})
  const document={querySelector:s=>elements[s]??=el(),addEventListener(){}}
  const ctx=createContext({document,location:{pathname:'/'},fetch:get,localStorage:{getItem(){},setItem(){}},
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
