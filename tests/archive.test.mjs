import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Script } from 'node:vm'
import worker from '../src/worker.mjs'

// A disposable model of the fields used by the Worker, never a production migration.
function fixture(){
  const db=new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE media(id TEXT PRIMARY KEY,filename TEXT,r2_key TEXT,category TEXT,
    tags TEXT, description TEXT,title TEXT,creator TEXT,uploaded_at INTEGER,
    approved INTEGER,thumb_key TEXT)`)
db.exec(readFileSync('migrations/001-community.sql','utf8'))
  const insert=db.prepare('INSERT INTO media VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for(let i=0;i<328;i++)insert.run('id'+i,'original.mp4','file'+i+'.mp4','Clips',
    'sample','', 'Clip '+i,'Test author',Math.floor(i/2),i===327?0:1,'thumb'+i+'.jpg')
  const env={
    SITE_TITLE:'Test archive',
    DB:{prepare(sql){
      const stmt=db.prepare(sql)
      let values=[]
      return {bind(...args){values=args;return this},first(){return stmt.get(...values)},
        all(){return {results:stmt.all(...values)}}}
    }},
    MEDIA:{get(key,{range}={}){
      if(key!=='file0.mp4')return null
      const bytes=new Uint8Array([0,1,2,3,4,5])
      return {body:range?bytes.slice(range.offset,range.offset+range.length):bytes,
        size:bytes.length,httpEtag:'"demo"'}
    }}
  }
  return (path,headers)=>worker.fetch(new Request('https://example.test'+path,{headers}),env,{})
}
for(const route of ['/','/admin','/upload','/item/id0'])test('render and parse '+route,async()=>{
  const response=await fixture()(route)
  assert.equal(response.status,200)
  const scripts=[...(await response.text()).matchAll(/<script>([\s\S]*?)<\/script>/g)]
  assert.ok(scripts.length)
  for(const [,code] of scripts)new Script(code)
})
test('existing links use original media and preview keys',async()=>{
  const get=fixture()
  const html=await (await get('/item/id0')).text()
  assert.match(html,/\/media\/file0\.mp4/)
  assert.match(html,/\/media\/thumb0\.jpg/)
  assert.equal((await get('/item/id327')).status,404)
  assert.equal((await get('/item/missing')).status,404)
})
test('legacy feed returns the newest 300 approved rows',async()=>{
  const rows=await (await fixture()('/api/list')).json()
  assert.equal(rows.length,300)
  assert.equal(rows[0].id,'id326')
})
test('video seeking reads a byte range from the existing object key',async()=>{
  const r=await fixture()('/media/file0.mp4',{Range:'bytes=1-3'})
  assert.equal(r.status,206)
  assert.equal(r.headers.get('Content-Range'),'bytes 1-3/6')
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[1,2,3])
})
test('new catalog pages through all approved records, including tied timestamps',async()=>{
  const get=fixture()
  let offset=0,ids=[]
  do {
    const page=await (await get('/api/catalog?offset='+offset)).json()
    assert.ok(page.items.length<=48)
    ids.push(...page.items.map(x=>x.id))
    offset=page.nextOffset
  }while(offset!==null&&ids.length<400)
  assert.equal(ids.length,327)
  assert.equal(new Set(ids).size,327)
  assert.ok(ids.includes('id0')&&!ids.includes('id327'))
})
test('search finds older clips and preserves links without returning original filenames',async()=>{
  const get=fixture()
  const {items}=await (await get('/api/catalog?q=cLiP+0&category=Clips')).json()
  assert.equal(items.length,1)
  assert.equal(items[0].media,'/media/file0.mp4')
  assert.equal(items[0].url,'/item/id0')
  assert.equal(items[0].thumbnail,'/media/thumb0.jpg')
  assert.ok(!('filename' in items[0]))
  assert.deepEqual((await (await get('/api/catalog?category=Photos')).json()).items,[])
})
test('catalog caps page size and rejects invalid offsets',async()=>{
  const get=fixture()
  for(const query of ['limit=101','offset=-1','limit=2.5'])
    assert.equal((await get('/api/catalog?'+query)).status,400)
})
