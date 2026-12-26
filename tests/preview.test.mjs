import test from 'node:test'
import assert from 'node:assert/strict'
import {buildPreview} from '../scripts/preview.mjs'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'

const code=buildPreview()
const {default:preview}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
const origin='https://af-archive-preview.test.workers.dev'
let headers={}
const config={
  PREVIEW_PASSWORD:'private-demo',ADMIN_PASSWORD:'admin-demo',RATE_SECRET:'test',
  PREVIEW_DB:{prepare(){return {first(){return {ready:1}}}}},
  PREVIEW_MEDIA:{head:key=>key==='preview-only.txt'}
}
function request(path='/',overrides={},opts={}){
  return preview.fetch(new Request(new URL(path,origin),{headers,...opts}),{...config,...overrides},{})
}

function login(password,source=origin){
  return request('/admin',{},{method:'POST',headers:{Origin:source},body:new URLSearchParams({preview:password})})
}
const session=await login(config.PREVIEW_PASSWORD)
headers={Cookie:session.headers.get('Set-Cookie').split(';')[0]}
test('preview sign-in uses a private cookie and never opens browser authentication',async()=>{
  assert.equal(session.status,303)
  assert.equal(session.headers.get('Location'),'/admin')
  assert.match(session.headers.get('Set-Cookie'),/Secure; HttpOnly; SameSite=Strict/)
  assert.ok(!headers.Cookie.includes(config.PREVIEW_PASSWORD))
  assert.equal((await login(config.ADMIN_PASSWORD)).status,403)
  assert.equal((await login(config.PREVIEW_PASSWORD,'https://example.org')).status,404)
  assert.equal((await login(config.PREVIEW_PASSWORD,'null')).status,404)
  const form=await request('/admin',{},{headers:{}})
  assert.equal(form.headers.get('Referrer-Policy'),'same-origin')
  assert.match(await form.text(),/Preview password/)
  const admin=await request('/admin')
  assert.equal(admin.headers.get('Referrer-Policy'),'same-origin')
  assert.match(await admin.text(),/PRIVATE PREVIEW/)
  assert.equal((await request('/',{PREVIEW_PASSWORD:'changed'})).status,401)
  assert.equal((await request('/',{},{headers:{Cookie:headers.Cookie+'0'}})).status,401)
})
test('preview rejects live hosts, production bindings, absent secrets and missing markers',async()=>{
  for(const host of ['https://afarchive.com','https://www.afarchive.com','https://af-archive.test.workers.dev','https://af-archive-preview.test.workers.dev.example.org']){
    assert.equal((await request(host)).status,404)
  }
  for(const overrides of [{DB:{}},{MEDIA:{}},{PREVIEW_PASSWORD:''},{PREVIEW_PASSWORD:'admin-demo'},
    {ADMIN_PASSWORD:''},{RATE_SECRET:''},{PREVIEW_DB:{}},{PREVIEW_MEDIA:{head:()=>null}}]){
    assert.equal((await request('/',overrides)).status,404)
  }
  assert.equal((await request('/api/upload',{},{method:'POST'})).status,404)
})
test('no preview HTML, API, scripts or art is served without authentication',async()=>{
  for(const path of ['/','/api/catalog','/admin','/gallery.js','/desktop.jpg','/media/example.mp4']){
    const r=await request(path,{},{headers:{}})
    assert.equal(r.status,401)
    assert.equal(r.headers.has('WWW-Authenticate'),false)
    assert.equal(r.headers.get('Cache-Control'),'no-store')
  }
})
test('preview carries the same static files and serves the catalog from isolated bindings',async()=>{
  for(const name of ['desktop.jpg','mobile.jpg','gallery.js','moderate.js','gallery.css']){
    const r=await request('/'+name)
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),readFileSync('public/'+name))
  }
  const home=await request()
  assert.match(await home.text(),/src="\/gallery.js"/)
  assert.match(home.headers.get('Cache-Control'),/no-store/)
  const db=new DatabaseSync(':memory:')
  db.exec(readFileSync('tests/local.sql','utf8'))
  db.exec(readFileSync('migrations/001-community.sql','utf8'))
  db.exec('CREATE TABLE preview_only(ready INTEGER PRIMARY KEY);INSERT INTO preview_only VALUES(1)')
  const PREVIEW_DB={prepare(sql){
    const stmt=db.prepare(sql)
    return {first:()=>stmt.get(),bind(...args){return {all:()=>({results:stmt.all(...args)})}}}
  }}
  const catalog=await request('/api/catalog',{PREVIEW_DB})
  assert.deepEqual(await catalog.json(),{items:[],nextOffset:null})
  db.close()
})

test('preview login does not grant publishing and a separate upload secret does',async()=>{
  const db=new DatabaseSync(':memory:')
  db.exec(readFileSync('tests/local.sql','utf8'))
  db.exec(readFileSync('migrations/001-community.sql','utf8'))
  db.exec('CREATE TABLE preview_only(ready INTEGER PRIMARY KEY);INSERT INTO preview_only VALUES(1)')
  const PREVIEW_DB={prepare(sql){
    const stmt=db.prepare(sql)
    let args=[]
    return {bind(...values){args=values;return this},first:()=>stmt.get(...args),
      all:()=>({results:stmt.all(...args)}),run:()=>stmt.run(...args)}
  }}
  const PREVIEW_MEDIA={...config.PREVIEW_MEDIA,put:async()=>{}}
  const upload=(password,UPLOAD_PASSWORD)=>{
    const body=new FormData()
    body.set('file',new Blob(['sample']),'sample.mp4')
    body.set('category','Clips')
    body.set('title','Test clip')
    body.set('password',password)
    return request('/api/upload',{PREVIEW_DB,PREVIEW_MEDIA,UPLOAD_PASSWORD},
      {method:'POST',headers:{...headers,Origin:origin},body})
  }
  try{
    assert.equal((await upload(config.PREVIEW_PASSWORD)).status,401)
    assert.equal((await upload(config.ADMIN_PASSWORD,'owner-test')).status,401)
    assert.equal((await (await upload('','owner-test')).json()).approved,0)
    assert.equal((await (await upload('owner-test','owner-test')).json()).approved,1)
  }finally{db.close()}
})
