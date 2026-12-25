const fail=(status=400)=>new Response('Request rejected',{status})
const json=data=>Response.json(data,{headers:{'Cache-Control':'private, no-store'}})
const string=(v,n)=>typeof v==='string'&&v.trim().length<=n?v.trim():''
async function identity(id,token) {
  if(typeof token!=='string'||!/^[-a-f0-9]{36}$/.test(token))return null
  const bytes=new TextEncoder().encode(id+'|'+token)
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join('.')
}
export async function community(request,env,authorize) {
  const {pathname,origin}=new URL(request.url)
  const db=env.DB
  const all=async(sql,...values)=>(await db.prepare(sql).bind(...values).all()).results
  const run=(sql,...values)=>db.prepare(sql).bind(...values).run()
  const first=(sql,...values)=>db.prepare(sql).bind(...values).first()
  if(pathname==='/api/community/links'&&request.method==='GET'){
    return json(await all('SELECT id,title,url,notes FROM sources WHERE approved=1 ORDER BY created_at DESC'))
  }
  if(request.method!=='POST'||request.headers.get('Content-Type')?.split(';')[0]!=='application/json')return fail(415)
  const from=request.headers.get('Origin')
  if(from&&from!==origin)return fail(403)
  if(Number(request.headers.get('Content-Length'))>10000)return fail(413)
  const data=await request.json().catch(()=>null)
  if(!data||typeof data!=='object')return fail()
  const id=string(data.id,100)
  const action=pathname.slice('/api/community/'.length)
  if(action==='moderate'){
    const denied=await authorize('admin',data.password)
    if(denied)return denied
    if(data.task==='removeComment')await run('DELETE FROM comments WHERE id=?',id)
    else if(data.task==='approveSource')await run('UPDATE sources SET approved=1 WHERE id=?',id)
    else if(data.task==='removeSource')await run('DELETE FROM sources WHERE id=?',id)
    else if(data.task!=='list')return fail()
    return json({
      comments:await all('SELECT c.id,c.body,m.title FROM comments c JOIN media m ON m.id=c.media_id ORDER BY c.created_at DESC LIMIT 100'),
      sources:await all('SELECT * FROM sources ORDER BY approved,created_at DESC LIMIT 100')
    })
  }
  if(!['thread','heart','comment','remove','submit'].includes(action))return fail(404)
  if(action!=='thread'){
    const denied=await authorize(action)
    if(denied)return denied
  }
  if(action==='submit'){
    const title=string(data.title,120)
    let url
    try{url=new URL(string(data.url,2000))}catch{return fail()}
    if(!title||!['http:','https:'].includes(url.protocol)||url.username||url.password)return fail()
    await run('INSERT OR IGNORE INTO sources(id,title,url,notes,created_at) VALUES(?,?,?,?,?)',
      crypto.randomUUID(),title,url.href,string(data.notes,300),Date.now())
    return json({ok:true})
  }
  const key=await identity(id,data.token)
  if(!key)return fail()
  if(!await first('SELECT id FROM media WHERE id=? AND approved=1',id))return fail(404)
  if(action==='heart'){
    if(typeof data.active!=='boolean')return fail()
    if(data.active)await run('INSERT OR IGNORE INTO hearts VALUES(?,?,?)',id,key,Date.now())
    else await run('DELETE FROM hearts WHERE media_id=? AND voter=?',id,key)
    return json(await first('SELECT COUNT(*) AS likes, COALESCE(MAX(voter=?),0) AS mine FROM hearts WHERE media_id=?',key,id))
  }
  if(action==='comment'){
    const body=string(data.text,600)
    const parent=string(data.parent,60)||null
    if(!body)return fail()
    if(parent&&!await first('SELECT id FROM comments WHERE media_id=? AND id=?',id,parent))return fail()
    await run('INSERT INTO comments VALUES(?,?,?,?,?,?)',crypto.randomUUID(),id,key,parent,body,Date.now())
  }
  if(action==='remove'){
    await run('DELETE FROM comments WHERE id=? AND media_id=? AND author_key=?',string(data.comment,60),id,key)
  }
  const rows=await all('SELECT id,body AS text,parent,author_key FROM comments WHERE media_id=? ORDER BY created_at,rowid',id)
  const authors=new Map()
  return json(rows.map(({author_key,...c})=>{
    if(!authors.has(author_key))authors.set(author_key,authors.size+1)
    return {...c,mine:author_key===key,author:'Anonymous '+authors.get(author_key)}
  }))
}
