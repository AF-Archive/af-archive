import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {buildProduction} from '../scripts/production.mjs'

const code=buildProduction()
const {default:app}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
const db=new DatabaseSync(':memory:')
db.exec(readFileSync('tests/local.sql','utf8'))
db.exec("INSERT INTO media(id,filename,r2_key,category,uploaded_at,approved,title) VALUES ('old','file.mp4','old.mp4','Clips',123,1,'Existing'),('held','file.mp4','held.mp4','Clips',124,0,'Pending')")
db.exec(readFileSync('migrations/001-community.sql','utf8'))
const env={ADMIN_PASSWORD:'admin-sample',UPLOAD_PASSWORD:'upload-sample',DB:{prepare(sql){
  const stmt=db.prepare(sql)
  let args=[]
  return {bind(...values){args=values;return this},first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),run:()=>stmt.run(...args)}
}},MEDIA:{get:async(key,opt)=>{
  assert.equal(key,'old.mp4')
  assert.deepEqual(opt.range,{offset:1,length:2})
  return {size:4,body:'bc',httpEtag:'"sample"'}
},put:async()=>{}}}
const call=(path,init={},extra={})=>app.fetch(new Request(new URL(path,'https://afarchive.com'),init),{...env,...extra},{})
test('production serves the gallery and all assets without preview credentials',async()=>{
  for(const path of ['/','/upload','/index.html'])assert.match(await (await call(path)).text(),/gallery.js/)
  assert.doesNotMatch(await (await call('/admin')).text(),/PRIVATE PREVIEW/)
  for(const name of ['gallery.js','gallery.css','moderate.js','mobile.jpg','desktop.jpg']){
    const r=await call('/'+name)
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),readFileSync('public/'+name))
  }
  for(const overrides of [{DB:null},{MEDIA:null},{PREVIEW_DB:{}},{PREVIEW_MEDIA:{}}])assert.equal((await call('/',{},overrides)).status,404)
  assert.equal((await call('https://af-archive-preview.example.workers.dev')).status,404)
  assert.equal((await call('/api/edit',{method:'POST',headers:{Origin:'https://example.org'}})).status,403)
})
test('production preserves existing listings, direct links and byte ranges, hiding held files',async()=>{
  assert.deepEqual((await (await call('/api/list')).json()).map(r=>r.id),['old'])
  const catalog=await (await call('/api/catalog')).json()
  assert.deepEqual(catalog.items.map(i=>i.url),['/item/old'])
  assert.equal((await call('/item/old')).status,200)
  const range=await call('/media/old.mp4',{headers:{Range:'bytes=1-2'}})
  assert.equal(range.status,206)
  assert.equal(range.headers.get('Content-Range'),'bytes 1-2/4')
  assert.equal(await range.text(),'bc')
  for(const path of ['/item/held','/media/held.mp4','/media/unlisted.jpg'])assert.equal((await call(path)).status,404)
})
test('existing upload credentials publish and guest submissions stay pending',async()=>{
  for(const [password,expected] of [['',0],[env.UPLOAD_PASSWORD,1]]){
    const body=new FormData()
    body.set('password',password)
    body.set('category','Clips')
    body.set('title','Fixture')
    body.set('file',new Blob(['abcd']),'sample.mp4')
    const result=await call('/api/upload',{method:'POST',body})
    assert.equal((await result.json()).approved,expected)
  }
  assert.equal((await call('/api/pending',{method:'POST',body:JSON.stringify({password:env.UPLOAD_PASSWORD})})).status,401)
})
