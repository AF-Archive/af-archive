import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {xTick,xRoute,xPanel} from '../src/x.mjs'
import {buildProduction} from '../scripts/production.mjs'
function fixture(type='video'){
 const db=new DatabaseSync(':memory:')
 db.exec(readFileSync('tests/local.sql','utf8'))
 const e={X_MODE:'live',X_ACCESS_TOKEN:'dummy',MEDIA:{},DB:{batch(stmts){db.exec('BEGIN');try{stmts.forEach(s=>s.run());db.exec('COMMIT')}catch(err){db.exec('ROLLBACK');throw err}},prepare(q){
  const stmt=db.prepare(q);let args=[]
  return {bind(...a){args=a;return this},first:()=>stmt.get(...args),run:()=>stmt.run(...args),all:()=>({results:stmt.all(...args)})}
 }}}
 const rows=[{id:'100',author_id:'5',text:'@TheAFArchive',referenced_posts:[{type:'replied_to',id:'99'}]}]
 const posts=[]
 const api=async(e,path,query,body)=>{
  if(path==='users/me')return {data:{id:'1',username:'TheAFArchive'}}
  if(path==='users/1/mentions')return {data:rows,meta:{result_count:rows.length}}
  if(path==='tweets/99')return {data:{id:'99',author_id:'7',attachments:{media_keys:['key']}},includes:{
   users:[{id:'7',username:'author',protected:false}],media:[{type,preview_image_url:'https://pbs.twimg.com/a.jpg',duration_ms:600000,media_key:'key'}]}}
  if(path==='tweets'){posts.push(body);return {data:{id:'555'}}}
  throw Error(path)
 }
 const tick=()=>xTick(e,api)
 const route=(p,b,auth=()=>null)=>xRoute(new Request('https://afarchive.com/'+p,b?{method:'POST',headers:{origin:'https://afarchive.com'},body:JSON.stringify(b)}:{}),e,auth)
 return {e,db,rows,posts,api,tick,route}
}
test('review mode, opaque link, published media only, no stale redirect',async()=>{
 const {tick,db,posts,route,e}=fixture('photo');e.X_MODE='review'
 await tick();assert.equal(posts.length,0);await tick();await tick()
 assert.equal(posts.length,0)
 const {ticket}=db.prepare('SELECT ticket FROM x_queue').get()
 const status=()=>route('submission/'+ticket)
 assert.match(await (await status()).text(),/Submitted for review/)
 const link=()=>route('api/x-review',{ticket,action:'approve',item:'https://afarchive.com/item/abc'})
 db.exec("INSERT INTO media(id,filename,r2_key,category,uploaded_at,approved) VALUES ('abc','f','f','Clips',1,0)")
 assert.equal((await link()).status,400)
 db.exec('UPDATE media SET approved=1')
 assert.equal((await link()).status,200)
 assert.equal((await status()).headers.get('location'),'/item/abc')
 db.exec('UPDATE media SET approved=0')
 assert.equal((await status()).headers.get('location'),null)
 assert.equal((await route('api/x-review',{},()=>new Response('',{status:401}))).status,401)
})
test('STOP, review mode, no historic replies and rejected status',async()=>{
 const {tick,rows,posts,route,e,db}=fixture('photo')
 e.X_MODE='review'
 rows.push({id:'101',author_id:'5',text:'@TheAFArchive STOP'})
 await tick();await tick();assert.equal(posts.length,0)
 const {ticket}=db.prepare('SELECT ticket FROM x_queue').get()
 await route('api/x-review',{ticket,action:'reject'})
 assert.match(await (await route('submission/'+ticket)).text(),/unavailable/)
 const f=fixture();f.e.X_MODE='review';await f.tick();await f.tick();f.e.X_MODE='live';await f.tick();assert.equal(f.posts.length,0)
})
test('disabled, wrong identity and exhausted budget cannot post',async()=>{
 const {e,db,tick,posts}=fixture()
 await xTick({...e,X_MODE:'off'},()=>assert.fail())
 await assert.rejects(xTick(e,async()=>({data:{id:'5',username:'other'}})))
 await tick()
 db.prepare("UPDATE x_state SET v='19999' WHERE k=?").run(new Date().toISOString().slice(0,7))
 await assert.rejects(tick());assert.equal(posts.length,0)
})
test('skip private or long media, self and ordinary conversation',async()=>{
 for(const kind of ['private','long','self','chat']){
  const {e,tick,api,posts,rows,db}=fixture()
  await tick()
  if(kind==='self')rows[0].author_id='1'
  if(kind==='chat')rows[0].text='Hello @TheAFArchive'
  await xTick(e,async(...args)=>{
   const r=await api(...args)
   if(r.includes){if(kind==='private')r.includes.users[0].protected=true
   if(kind==='long')r.includes.media[0].duration_ms++}
   return r
  })
  assert.equal(posts.length,0);assert.equal(db.prepare('SELECT count(*) n FROM x_queue').get().n,0)
 }
})
test('uncertain send never retried and compiled scheduler defaults off',async()=>{
 const {tick,api,e,posts}=fixture()
 await tick()
 await assert.rejects(xTick(e,async(...args)=>{const r=await api(...args);if(args[1]==='tweets')throw Error('timeout');return r}))
 await tick();assert.equal(posts.length,1)
 const {default:app}=await import('data:text/javascript;base64,'+Buffer.from(buildProduction()).toString('base64'))
 await app.scheduled({},{})
 new Function(xPanel().split('<script>')[1].split('</script>')[0])
})
test('OAuth callback requires PKCE cookie and state, encrypts tokens, refreshes, prevents replay',async t=>{
 const {e,db,route}=fixture()
 Object.assign(e,{X_CLIENT_ID:'client',X_CLIENT_SECRET:'dummy-secret',X_MODE:'review'})
 const start=await route('api/x-review',{action:'connect'})
 const url=new URL((await start.json()).authorize)
 const cookie=start.headers.get('set-cookie').split(';')[0]
 const callback=state=>route('auth/x/callback?code=only-once&state='+state)
 const withCookie=state=>xRoute(new Request('https://afarchive.com/auth/x/callback?code=only-once&state='+state,{headers:{cookie}}),e)
 const state=url.searchParams.get('state')
 assert.equal((await callback(state)).status,400)
 assert.equal((await withCookie('wrong')).status,400)
 let calls=0
 t.mock.method(globalThis,'fetch',async(target,opt)=>{
  if(target.endsWith('/oauth2/token')){
   calls++
   if(calls===1)assert.equal(opt.body.get('code_verifier'),cookie.split('=')[1])
   else assert.equal(opt.body.get('refresh_token'),'test-refresh')
   return Response.json({access_token:'test-access'+calls,refresh_token:'test-refresh',expires_in:calls===1?1:7200})
  }
  if(target.endsWith('/users/me'))return Response.json({data:{id:'1',username:'TheAFArchive'}})
  assert.equal(opt.headers.authorization,'Bearer test-access2')
  return Response.json({meta:{result_count:0}})
 })
 assert.equal((await withCookie(state)).status,303)
 assert.equal((await withCookie(state)).status,400)
 assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM x_state').all()),/test-refresh|test-access/)
 await xTick(e)
 assert.equal(calls,2)
})
test('X reply includes author handles, cursor replay and final empty page',async()=>{
 const {e,tick,api,rows,db,posts}=fixture()
 e.X_MODE='review'
 await tick()
 rows[0].text='@VideoCreator @TheAFArchive'
 rows[0].referenced_tweets=rows[0].referenced_posts
 delete rows[0].referenced_posts
 db.exec("INSERT INTO x_state VALUES ('since','101'),('page','stale')")
 await xTick(e,async(...args)=>{
  const result=await api(...args)
  if(args[1].endsWith('/mentions')){
   assert.match(args[2]['tweet.fields'],/referenced_tweets/)
   assert.equal(args[2].pagination_token,undefined)
   result.meta.next_token='next'
  }
  return result
 })
 assert.equal(db.prepare('SELECT count(*) n FROM x_queue').get().n,1)
 rows.length=0
 await tick()
 assert.equal(db.prepare("SELECT v FROM x_state WHERE k='since2'").get().v,'100')
 assert.equal(posts.length,0)
})
test('invalid and empty links keep the same submission pending, approval survives reload',async()=>{
 const {tick,route,db,e}=fixture('photo');e.X_MODE='review'
 await tick();await tick()
 const list=async()=>(await (await route('api/x-review',{action:'list'})).json()).results
 const [{ticket}]=await list()
 const approve=item=>route('api/x-review',{ticket,action:'approve',item})
 for(const item of ['','  ','https://x.com/i/status/99','missing']){
  assert.equal((await approve(item)).status,400)
  assert.equal((await list())[0].ticket,ticket)
 }
 db.exec("INSERT INTO media(id,filename,r2_key,category,uploaded_at,approved) VALUES ('ready','f','f','Clips',1,1)")
 assert.equal((await approve('ready')).status,200)
 assert.equal((await list()).length,0)
 assert.equal((await approve('ready')).status,409)
 assert.equal((await route('submission/'+ticket)).headers.get('location'),'/item/ready')
})
test('admin picker blocks empty approval and keeps the request visible on failure',async()=>{
 class Element {
  children=[]
  value=''
  style={}
  setAttribute(){}
  append(...els){this.children.push(...els)}
  add(el){this.children.push(el)}
  replaceChildren(...els){this.children=els;this.value=''}
  get selectedOptions(){return this.children.filter(e=>e.value===this.value)}
 }
 const box=new Element(),document={createElement:()=>new Element(),getElementById:id=>id==='xBox'?box:id==='pw'?{value:'demo'}:new Element()}
 const requests=[]
 const fake=async(url,init)=>{
  if(url.startsWith('/api/catalog'))return Response.json({items:[{id:'ready',category:'Clips',title:'Example'}]})
  requests.push(JSON.parse(init.body))
  if(requests.length>1)return new Response('',{status:400})
  return Response.json({results:[{ticket:'t',source:'99',sent:'sent'}],reserved:0})
 }
 const review=new Function('document','fetch','Option','confirm','location',xPanel().split('<script>')[1].split('</script>')[0]+';return xReview')(document,fake,class{constructor(text,value){Object.assign(this,{text,value})}},()=>true,{})
 await review()
 await new Promise(resolve=>setImmediate(resolve))
 const card=box.children.at(-1),[picker,preview,note,approve]=card.children.slice(-5)
 assert.equal(approve.disabled,true)
 await approve.onclick()
 assert.equal(requests.length,1)
 picker.value='ready';picker.onchange()
 assert.equal(preview.href,'/item/ready')
 assert.equal(approve.disabled,false)
 await approve.onclick()
 assert.equal(requests[1].item,'ready')
 assert.match(note.textContent,/No published item/)
 assert.equal(box.children.at(-1),card)
 assert.equal(picker.value,'ready')
})
test('live X clips appear automatically in catalog, permalink and receipt, without R2',async()=>{
 const {tick,e,db,posts,route}=fixture()
 db.exec(readFileSync('migrations/001-community.sql','utf8'))
 await tick();await tick();await tick()
 const {ticket,item,status}=db.prepare('SELECT * FROM x_queue').get()
 assert.equal(status,'approved');assert.equal(item,'x-99')
 assert.equal(posts.length,1);assert.match(posts[0].text,/Watch this clip/)
 assert.equal((await route('submission/'+ticket)).headers.get('Location'),'/item/x-99')
 const {default:app}=await import('data:text/javascript;base64,'+Buffer.from(buildProduction()).toString('base64'))
 const get=path=>app.fetch(new Request('https://afarchive.com'+path),e,{})
 const {items}=await (await get('/api/catalog')).json()
 assert.equal(items.length,1);assert.equal(items[0].thumbnail,'https://pbs.twimg.com/a.jpg')
 const page=await (await get('/item/x-99')).text()
 assert.match(page,/platform\.twitter\.com\/embed\/Tweet\.html/);assert.match(page,/x.com\/i\/status\/99/);assert.doesNotMatch(page,/download>/)
 assert.match(await (await get('/')).text(),/function xPlayer/)
 db.exec('DELETE FROM media')
 await tick()
 assert.equal(db.prepare('SELECT count(*) n FROM media').get().n,0)
})
test('one-time switch rechecks pending sent video and never revives rejected posts',async()=>{
 const {tick,db,posts}=fixture()
 await tick()
 db.exec("DELETE FROM x_state WHERE k='embedStart'; INSERT INTO x_queue(source,mention,ticket,status,sent) VALUES ('99','100','old','pending','sent'),('88','101','reject','rejected','sent')")
 await tick()
 assert.equal((await db.prepare("SELECT status FROM x_queue WHERE ticket='old'").get()).status,'approved')
 assert.equal(posts.length,0)
})
test('comment plus tag on a video publishes once, clean reply and visible opt-out',async()=>{
 const {tick,db,posts,rows}=fixture()
 rows[0].text='@Creator This is awesome! @TheAFArchive'
 await tick();await tick();await tick()
 assert.equal(db.prepare('SELECT status FROM x_queue').get().status,'approved')
 assert.equal(posts.length,1)
 assert.match(posts[0].text,/\/submission\/[a-f0-9-]+$/)
 assert.match(String(await buildProduction()),/To stop automated replies/)
})
test('category priority, title hygiene, photo and GIF detection',async()=>{
 for(const [type,text,caption,category] of [
 ['video','','My first edit. Summer','Edits'],['video','','Edit: correction','Clips'],['video','','Edit this video','Clips'],['video','This edit is incredible','Summer #meme','Edits'],['video','clip','Summer #AFEdit','Clips'],
 ['video','','Summer #FanEdit','Edits'],['video','#meme','Summer','Memes'],
 ['photo','','Summer','Photos'],['photo','meme','Summer','Memes'],['animated_gif','','Summer','GIFs']]){
  const {e,tick,db,rows,api,posts}=fixture(type)
  rows[0].text+=' '+text
  await tick()
  await xTick(e,async(...a)=>{const r=await api(...a);if(r.includes)r.data.text=caption+' https://t.co/a';return r})
  const row=db.prepare('SELECT * FROM media').get()
  assert.equal(row.category,category);assert.equal(row.title,caption.split(' #')[0]);assert.equal(posts.length,1)
  await tick();assert.equal(posts.length,1)
 }
})
test('pending albums keep their receipt and render ordered photos with no duplicate reply',async()=>{
 const {e,tick,db,api,posts,route}=fixture('photo')
 db.exec(readFileSync('migrations/001-community.sql','utf8'))
 await tick()
 db.exec("INSERT INTO x_queue(source,mention,ticket,status,sent) VALUES ('99','100','12345678-1234-1234-1234-123456789012','pending','sent')")
 await xTick(e,async(...a)=>{
  const r=await api(...a)
  if(r.includes){
   r.data.attachments.media_keys=['a','b']
   r.includes.media=['b','a'].map(k=>({media_key:k,type:'photo',url:'https://pbs.twimg.com/media/'+k+'.jpg'}))
  }
  return r
 })
 assert.equal(posts.length,0)
 const {default:app}=await import('data:text/javascript;base64,'+Buffer.from(buildProduction()).toString('base64'))
 const get=path=>app.fetch(new Request('https://afarchive.com'+path),e,{})
 const {items}=await (await get('/api/catalog?source=x')).json()
 assert.equal(items[0].thumbnail,'https://pbs.twimg.com/media/a.jpg');assert.equal(items[0].x.photos.length,2)
 assert.match(await (await get('/item/x-99')).text(),/Photo 1 of 2/)
 assert.equal((await route('submission/12345678-1234-1234-1234-123456789012')).headers.get('location'),'/item/x-99')
})
test('reserve preserves discovery at $16 and records skipped reasons',async()=>{
 const {tick,db,posts,route}=fixture()
 await tick()
 db.prepare("UPDATE x_state SET v='16000' WHERE k=?").run(new Date().toISOString().slice(0,7))
 await tick();await tick()
 const result=await (await route('api/x-review',{action:'list'})).json()
 assert.equal(result.imports,1);assert.equal(posts.length,0);assert.equal(result.replies,false)
 assert.equal(result.skips[0].reason,'duplicate')
})
test('admin category correction changes fallback title, keeps id, rejects stale overwrite',async()=>{
 const {tick,db,e}=fixture()
 await tick();await tick()
 const {default:app}=await import('data:text/javascript;base64,'+Buffer.from(buildProduction()).toString('base64'))
 const edit=password=>app.fetch(new Request('https://afarchive.com/api/edit',{method:'POST',headers:{origin:'https://afarchive.com','content-type':'application/json'},body:JSON.stringify({password,id:'x-99',categoryOnly:true,previous:'Clips',category:'Edits'})}),{...e,ADMIN_PASSWORD:'test',RATE_SECRET:'demo'},{})
 assert.equal((await edit('bad')).status,401)
 assert.equal((await edit('test')).status,200)
 assert.equal((await edit('test')).status,409)
 assert.equal(db.prepare('SELECT title FROM media WHERE id=?').get('x-99').title,'Edit from @author')
})
test('catch-up clears an old budget warning and tracks pending replies',async()=>{
 const {e,tick,db,api,rows,route,posts}=fixture()
 await tick()
 db.exec("INSERT OR REPLACE INTO x_state VALUES('error','Monthly X allowance reached')")
 await xTick(e,async(...a)=>{
   if(a[1].endsWith('/mentions'))return {data:Array.from({length:10},(_,i)=>({...rows[0],id:String(200-i)})),meta:{result_count:10,next_token:'remaining'}}
   return api(...a)
 })
 const stats=await (await route('api/x-review',{action:'list'})).json()
 assert.equal(stats.error,'');assert.equal(stats.catchingUp,true);assert.equal(stats.waiting,1)
 rows.length=0
 await tick();await tick();assert.equal(posts.length,1)
})
test('live photo import honors a STOP before the receipt',async()=>{
 const {tick,posts,rows,db}=fixture('photo')
 rows.push({id:'101',author_id:'5',text:'@TheAFArchive STOP'})
 await tick();await tick()
 assert.equal(posts.length,0)
 assert.equal(db.prepare('SELECT category FROM media').get().category,'Photos')
})
test('a new tag gets the original receipt once, repeated polls and rapid tags do not spam',async()=>{
 const {tick,db,rows,posts}=fixture()
 await tick();await tick()
 rows[0].id='101';rows[0].author_id='6'
 await tick();await tick()
 rows[0].id='102';await tick()
 assert.equal(posts.length,2)
 assert.equal(posts[1].reply.in_reply_to_tweet_id,'101')
 assert.equal(posts[1].text,'Already archived! '+posts[0].text.split(' ').at(-1))
 assert.equal(db.prepare('SELECT COUNT(*) n FROM media').get().n,1)
 db.exec('DELETE FROM media')
 rows[0].id='103';rows[0].author_id='8';await tick()
 assert.equal(posts.length,2)
})
test('a second X post reusing the same media keys gets the original link',async()=>{
 const {tick,db,rows,posts,e,api}=fixture()
 await tick();await tick()
 rows[0].id='103';rows[0].referenced_posts[0].id='88'
 await xTick(e,async(env,path,...args)=>{
   if(path!=='tweets/88')return api(env,path,...args)
   const result=await api(env,'tweets/99',...args)
   result.data.id='88';return result
 })
 assert.equal(db.prepare('SELECT COUNT(*) n FROM media').get().n,1)
 assert.equal(posts.length,2);assert.match(posts[1].text,/Already archived/)
})
test('duplicate responses honor opt-out and the read reserve',async()=>{
 const {tick,db,rows,posts}=fixture()
 await tick();await tick()
 rows[0].id='101';rows.push({id:'102',author_id:'5',text:'@TheAFArchive STOP'})
 await tick();assert.equal(posts.length,1)
 rows[0].id='104';rows[0].author_id='7'
 db.prepare("UPDATE x_state SET v='16000' WHERE k=?").run(new Date().toISOString().slice(0,7))
 await tick();assert.equal(posts.length,1)
})
