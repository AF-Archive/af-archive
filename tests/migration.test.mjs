import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {catalog} from '../src/catalog.mjs'
import worker from '../src/worker.mjs'

const migration=readFileSync('migrations/001-community.sql','utf8')
const schema=readFileSync('tests/local.sql','utf8')
function populate(){
  const db=new DatabaseSync(':memory:')
  db.exec(schema)
  const create=db.prepare('INSERT INTO media(id,filename,r2_key,category,tags,description,title,creator,uploaded_at,approved,thumb_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  for(let n=0;n<3000;n++){
    const id='original-'+n
    create.run(id,'legacy '+n+'.mp4',id+'.mp4','Clips','fixture',null,'Test '+n,'Guest',Math.floor(n/5),n%10?1:0,n%4?id+'-thumb.jpg':null)
  }
  return db
}
function adapter(db){
  return {DB:{prepare(sql){
    const stmt=db.prepare(sql)
    let args=[]
    return {bind(...values){args=values;return this},first:()=>stmt.get(...args),
      all:()=>({results:stmt.all(...args)})}
  }}}
}
test('rehearse twice on 3,000 populated legacy rows, preserving metadata and visibility',async()=>{
  const db=populate()
  const select=db.prepare('SELECT * FROM media ORDER BY id')
  const before=select.all()
  db.exec(migration)
  db.exec(migration)
  assert.deepEqual(select.all(),before)
  assert.equal(db.prepare('SELECT count(*) AS n FROM archive_cleanup').get().n,0)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  const env=adapter(db)
  const expected=new Set(before.filter(row=>row.approved).map(row=>row.id))
  let offset=0
  do{
    const url=new URL('https://example.test/api/catalog?limit=100&offset='+offset)
    const page=await (await catalog(url,env)).json()
    for(const item of page.items){
      assert.ok(expected.delete(item.id))
      assert.equal(item.url,'/item/'+item.id)
      assert.equal(item.media,'/media/'+item.id+'.mp4')
    }
    offset=page.nextOffset
  }while(offset!==null)
  assert.equal(expected.size,0)
  for(const n of [0,1,4,2999]){
    const r=await worker.fetch(new Request('https://example.test/item/original-'+n),env,{})
    assert.equal(r.status,n?200:404)
  }
  db.close()
})
test('a rehearsal rollback preserves the original database and clears all additions',()=>{
  const db=populate()
  const snapshot=()=>db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()
  const before=snapshot()
  db.exec('BEGIN')
  db.exec(migration)
  db.exec('ROLLBACK')
  assert.deepEqual(snapshot(),before)
  assert.equal(db.prepare('SELECT count(*) AS n FROM media').get().n,3000)
  db.close()
})
