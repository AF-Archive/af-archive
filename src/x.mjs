// @TheAFArchive. No media downloads. Only identifiers and moderation state persist.
const id=s=>typeof s==='string' && /^\d{1,19}$/.test(s)
const sql=(env,q,...args)=>env.DB.prepare(q).bind(...args)
const enc=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
const pairs=o=>Object.keys(o).sort().map(k=>enc(k)+'='+enc(o[k])).join('&')
async function requestX(env,path,query={},body){
  const url='https://api.x.com/2/'+path, method=body?'POST':'GET'
  const authorization='Bearer '+env.X_ACCESS_TOKEN
  const res=await fetch(url+(pairs(query)?'?'+pairs(query):''),{method,headers:{authorization,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(12000)})
  if(!res.ok)throw Error('X HTTP '+res.status)
  return res.json()
}
const callback='https://afarchive.com/auth/x/callback'
const bytes=s=>new TextEncoder().encode(s)
const digest=s=>crypto.subtle.digest('SHA-256',bytes(s))
const pack=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
const nonce=()=>pack(crypto.getRandomValues(new Uint8Array(32)))
const cookie='__Host-af_x'
const ready=e=>e.X_CLIENT_ID&&e.X_CLIENT_SECRET&&['review','live'].includes(e.X_MODE)
async function vault(e,save){
  const key=await crypto.subtle.importKey('raw',await digest('af-x-v1:'+e.X_CLIENT_SECRET),'AES-GCM',false,['encrypt','decrypt'])
  if(save){
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,bytes(JSON.stringify(save)))
    return set(e,'tokens',btoa(String.fromCharCode(...iv,...new Uint8Array(ct))))
  }
  const raw=await get(e,'tokens')
  if(!raw)return null
  const b=Uint8Array.from(atob(raw),c=>c.charCodeAt(0))
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:b.slice(0,12)},key,b.slice(12))))
}
async function exchange(e,values){
  const response=await fetch('https://api.x.com/2/oauth2/token',{method:'POST',redirect:'error',
    headers:{Authorization:'Basic '+btoa(e.X_CLIENT_ID+':'+e.X_CLIENT_SECRET),'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams(values),signal:AbortSignal.timeout(12000)})
  if(!response.ok)throw Error('X HTTP '+response.status)
  const r=await response.json()
  const refresh=r.refresh_token||values.refresh_token
  if(!r.access_token||!refresh||!(r.expires_in>0))throw Error('Missing X tokens')
  return {access:r.access_token,refresh,expires:Date.now()+1000*r.expires_in}
}
async function startAuth(e){
  if(!ready(e))return new Response('Configure both X secrets and review mode first.',{status:409})
  const state=nonce(),verifier=nonce()
  await set(e,'flow',JSON.stringify({state,expires:Date.now()+600000,challenge:pack(await digest(verifier))}))
  const params=new URLSearchParams({response_type:'code',client_id:e.X_CLIENT_ID,redirect_uri:callback,
    scope:'tweet.read users.read tweet.write offline.access',state,code_challenge:pack(await digest(verifier)),code_challenge_method:'S256'})
  return Response.json({authorize:'https://x.com/i/oauth2/authorize?'+params},{headers:{
    'Set-Cookie':cookie+'='+verifier+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600','Cache-Control':'no-store'}})
}
async function finishAuth(req,e){
  const p=new URL(req.url).searchParams
  const verifier=(req.headers.get('cookie')||'').split('; ').find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1)
  const fail=new Response('Connection failed. Use Connect X in the admin dashboard and authorize @TheAFArchive.',{status:400})
  if(req.method!=='GET'||!ready(e)||!verifier||!p.get('code'))return fail
  try{
    const raw=await get(e,'flow'),flow=JSON.parse(raw)
    if(!flow||flow.expires<Date.now()||flow.state!==p.get('state')||flow.challenge!==pack(await digest(verifier)))return fail
    if(!await sql(e,"DELETE FROM x_state WHERE k='flow' AND v=? RETURNING k",raw).first())return fail
    const tokens=await exchange(e,{grant_type:'authorization_code',code:p.get('code'),redirect_uri:callback,code_verifier:verifier})
    await reserve(e,10)
    const {data}=await requestX({X_ACCESS_TOKEN:tokens.access},'users/me')
    if(!id(data?.id)||data.username?.toLowerCase()!=='theafarchive')return fail
    await set(e,'me',data.id)
    await set(e,'identity',String(new Uint8Array(await digest(tokens.access))))
    if(!await get(e,'start'))await set(e,'start',new Date().toISOString().slice(0,19)+'Z')
    await vault(e,tokens)
    return new Response(null,{status:303,headers:{Location:'/admin#x-connected','Set-Cookie':cookie+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0','Referrer-Policy':'no-referrer'}})
  }catch{return fail}
}
async function setup(env){
  for(const q of [
    'CREATE TABLE IF NOT EXISTS x_state(k TEXT PRIMARY KEY,v TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS x_duplicates(mention TEXT PRIMARY KEY,uid TEXT,source TEXT,created INTEGER,sent TEXT DEFAULT "waiting")',
    'CREATE TABLE IF NOT EXISTS x_stop(uid TEXT PRIMARY KEY)',
    'CREATE TABLE IF NOT EXISTS x_queue(source TEXT PRIMARY KEY,mention TEXT UNIQUE,uid TEXT,ticket TEXT UNIQUE,status TEXT DEFAULT "pending",item TEXT,sent TEXT DEFAULT "waiting",created INTEGER)'
  ])await env.DB.prepare(q.replaceAll('"',"'")).run()
}
const get=async(e,k)=>(await sql(e,'SELECT v FROM x_state WHERE k=?',k).first())?.v
const set=(e,k,v)=>sql(e,'INSERT OR REPLACE INTO x_state VALUES(?,?)',k,String(v)).run()
const month=()=>new Date().toISOString().slice(0,7)
async function reserve(e,n){
  const row=await sql(e,`INSERT INTO x_state VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=v+excluded.v
    WHERE v+excluded.v<=20000 RETURNING v`,month(),String(n)).first()
  if(!row)throw Error('Monthly X allowance reached')
}
// Reserve the last $4 for discovery, independent of the X billing-cycle cap.
const repliesOpen=async e=>e.X_MODE==='live'&&Number(await get(e,month())||0)<=15800
async function outcome(e,value){
  const reason=value||'not eligible'
  await set(e,'result2',reason)
  if(!['embedded','queued','opt-out','self'].includes(reason))
    await sql(e,'INSERT INTO x_state VALUES(?,1) ON CONFLICT(k) DO UPDATE SET v=v+1','skip:'+month()+':'+reason).run()
}
function classify(kind,comment,caption){
  function hint(s,original){
    const raw=String(s||'').replace(/https?:\/\/\S+|@\w+/gi,' ')
    const tag=raw.match(/#(?:af|fan)?(edit|meme|clip)s?\b/i)?.[1]
    const label=original&&raw.trim().match(/^(?:(?:my|our|a|an)\s+)?(?:(?:first|new|latest|fan|af|video)\s+)*(edit|meme|clip)\b(?!\s+(?:this|the|that|out)\b)(?!:)/i)?.[1]
    const word=tag||label||(!original&&raw.match(/\b(edit|meme|clip)s?\b/i)?.[1])
    if(!word)return ''
    if(/^meme$/i.test(word))return 'Memes'
    if(kind==='video')return /^edit$/i.test(word)?'Edits':'Clips'
    return ''
  }
  return hint(comment,false)||hint(caption,true)||({video:'Clips',photo:'Photos',animated_gif:'GIFs'})[kind]
}
// Only a distinct request may get a receipt. Never revive a removed item.
async function duplicate(e,source,mention,uid){
  if(e.X_MODE==='live')await sql(e,`INSERT OR IGNORE INTO x_duplicates(mention,uid,source,created)
    SELECT ?,?,q.source,? FROM x_queue q JOIN media m ON m.id=q.item
    WHERE q.source=? AND q.status='approved' AND m.approved=1 AND q.mention<>?
    AND NOT EXISTS(SELECT 1 FROM x_queue WHERE mention=?)
    AND NOT (q.uid=? AND q.sent='waiting')
    AND NOT EXISTS(SELECT 1 FROM x_duplicates WHERE source=q.source AND uid=? AND created>?)
    AND NOT EXISTS(SELECT 1 FROM x_stop WHERE uid=?)`,mention,uid,Date.now(),source,mention,mention,uid,uid,Date.now()-86400000,uid).run()
  return 'duplicate'
}
const duplicatesSQL=`SELECT d.mention,q.ticket FROM x_duplicates d JOIN x_queue q ON q.source=d.source
  JOIN media m ON m.id=q.item WHERE d.sent='waiting' AND d.created>? AND m.approved=1
  AND q.status='approved' AND d.uid NOT IN(SELECT uid FROM x_stop) ORDER BY d.created`
async function ingest(e,t,me,api){
  if(!id(t.id)||!id(t.author_id)||t.author_id===me)return 'self'
  const uid=t.author_id
  const text=t.text.replace(/^(?:@[A-Za-z0-9_]{1,15}\s+)+/,'').replace(/@TheAFArchive\b/gi,'').replace(/https:\/\/t\.co\/\w+/g,'').trim()
  if(/\b(stop|unsubscribe|opt[ -]?out)\b/i.test(text)){
    await sql(e,'INSERT OR IGNORE INTO x_stop VALUES(?)',uid).run()
    return 'opt-out'
  }
  if(!/@TheAFArchive\b/i.test(t.text)||/^(hi|hello|hey)[.! ]*$/i.test(text)||/\b(do not|don['’]t|never)\s+(archive|submit|reply|post)\b/i.test(text))return 'conversation'
  const refs=t.referenced_tweets||t.referenced_posts||[]
  if(refs.some(r=>r.type==='retweeted'))return 'repost'
  const source=t.attachments?.media_keys?.length?t.id:(refs.find(r=>r.type==='quoted')||refs.find(r=>r.type==='replied_to'))?.id
  if(!id(source))return 'no source'
  if(await sql(e,'SELECT 1 FROM x_queue WHERE source=? OR mention=?',source,t.id).first())return duplicate(e,source,t.id,uid)
  if(await sql(e,'SELECT 1 FROM x_duplicates WHERE mention=?',t.id).first())return 'duplicate'
  return inspectPost(e,source,api,{uid,mention:t.id,text})
}
async function inspectPost(e,source,api,submission){
  await reserve(e,35)
  let r
  try{r=await api(e,'tweets/'+source,{expansions:'attachments.media_keys,author_id','user.fields':'protected,username','media.fields':'type,duration_ms,preview_image_url,url','tweet.fields':'possibly_sensitive,author_id,attachments'})}catch(err){
    if(err.message==='X HTTP 404')return 'unavailable'
    throw err
  }
  if(r.data?.id!==source)return 'unavailable'
  if(r.data.possibly_sensitive)return 'sensitive'
  const author=r.includes?.users?.find(u=>u.id===r.data.author_id)
  if(author?.protected!==false)return 'private or unknown'
  const keys=r.data.attachments?.media_keys||[]
  const media=keys.map(k=>r.includes?.media?.find(m=>m.media_key===k))
  if(!media.length||media.some(m=>!['video','photo','animated_gif'].includes(m?.type)))return 'missing media'
  if(media.some(m=>m.type==='video'&&!(m.duration_ms>0&&m.duration_ms<=600000)))return 'duration'
  const main=media.find(m=>m.type==='video')||media.find(m=>m.type==='animated_gif')||media[0]
  const kind=main.type
  const category=classify(kind,submission?.text,r.data.text)
  const publish=e.X_MODE==='live'
  const statements=[]
  if(submission)statements.push(sql(e,'INSERT OR IGNORE INTO x_queue(source,mention,uid,ticket,created,sent) VALUES(?,?,?,?,?,?)',source,submission.mention,submission.uid,crypto.randomUUID(),Date.now(),e.X_MODE==='live'?'waiting':'off'))
  if(publish){
    // A reused X media set is the same submission even if the post ID changes.
    const asset='asset:'+JSON.stringify([...keys].sort())
    const original=await get(e,asset)
    if(original&&original!==source&&submission)return duplicate(e,original,submission.mention,submission.uid)
    const key='x-'+source
    const creator=/^[a-z0-9_]{1,15}$/.test(author.username||'')?'@'+author.username:'X'
    const clean=String(r.data.text||'').replace(/https?:\/\/\S+|(?:^|\s)[#@]\S+|[\u202a-\u202e\u2066-\u2069]/gi,' ').replace(/\s+/g,' ').trim()
    const label={Photos:media.length>1?'Photo collection':'Photo',Clips:'Clip',Edits:'Edit',Memes:'Meme',GIFs:'GIF'}[category]
    const generated=clean.length<4||!/[\p{L}\p{N}]/u.test(clean)
    const title=generated?label+' from '+creator:Array.from(clean).slice(0,85).join('')+(Array.from(clean).length>85?'…':'')
    const safe=u=>/^https:\/\/pbs\.twimg\.com\/[a-zA-Z0-9_.\/-]+$/.test(u||'')?u:''
    const photos=kind==='photo'?media.map(m=>safe(m.url)).filter(Boolean):[]
    const meta=JSON.stringify({kind,photos,poster:photos[0]||safe(main.preview_image_url),seconds:kind==='video'?Math.ceil(main.duration_ms/1000):0,generated})
    statements.push(sql(e,"INSERT INTO media(id,filename,r2_key,category,tags,description,title,creator,uploaded_at,approved) SELECT ?,?,?,?,'X','',?,?,?,1 FROM x_queue WHERE source=? AND status='pending'",key,meta,key+'.x',category,title,creator,Date.now(),source))
    statements.push(sql(e,"UPDATE x_queue SET status='approved',item=? WHERE source=? AND status='pending'",key,source))
    statements.push(sql(e,"INSERT OR IGNORE INTO x_state(k,v) SELECT ?,source FROM x_queue WHERE source=? AND status='approved'",asset,source))
  }
  if(statements.length)await e.DB.batch(statements)
  return publish?'embedded':'queued'
}
export async function xTick(e,api=requestX){
  if(!['live','review'].includes(e.X_MODE)||!e.DB||e.PREVIEW_DB||!e.MEDIA||(api===requestX&&!ready(e)))return
  await setup(e)
  const now=Date.now()
  if(!await sql(e,`INSERT INTO x_state VALUES('lock',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v
    WHERE CAST(v AS INTEGER)<? RETURNING v`,String(now+260000),now).first())return
  try{
    if(api===requestX){
      let tokens=await vault(e)
      if(!tokens)return
      if(tokens.expires<Date.now()+120000){
        tokens=await exchange(e,{grant_type:'refresh_token',refresh_token:tokens.refresh})
        await vault(e,tokens)
        await set(e,'identity',String(new Uint8Array(await digest(tokens.access))))
      }
      e={...e,X_ACCESS_TOKEN:tokens.access}
    }
    const fingerprint=String(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(e.X_ACCESS_TOKEN))))
    let me=await get(e,'me')
    if(!id(me)||await get(e,'identity')!==fingerprint){
      await reserve(e,10)
      const {data}=await api(e,'users/me')
      if(data?.username?.toLowerCase()!=='theafarchive'||!id(data.id))throw Error('Wrong X account')
      me=data.id
      await set(e,'me',me);await set(e,'identity',fingerprint)
    }
    if(e.X_MODE==='live'){
      const backlog=await e.DB.prepare("SELECT source FROM x_queue WHERE status='pending' AND sent IN ('sent','waiting','check') AND NOT EXISTS(SELECT 1 FROM x_state WHERE k='checked:'||source) ORDER BY created LIMIT 5").all()
      for(const {source} of backlog.results){
        if(!id(source))continue
        const result=await inspectPost(e,source,api)
        await outcome(e,result)
        if(result!=='embedded')await set(e,'checked:'+source,result||'unavailable')
      }
      await set(e,'embedStart','yes')
    }
    let start=await get(e,'start')
    if(!start){await set(e,'start',new Date(now).toISOString().slice(0,19)+'Z');return}
    const since=await get(e,'since2'),page=await get(e,'page2')
    const params={'tweet.fields':'author_id,attachments,created_at,referenced_tweets',expansions:'referenced_tweets.id',max_results:'10',
      ...(since?{since_id:since}:{start_time:start}),...(page?{pagination_token:page}:{})}
    await reserve(e,150)
    let r
    try{r=await api(e,'users/'+me+'/mentions',params)}
    catch(err){
      if(err.message!=='X HTTP 400')throw err
      delete params['tweet.fields'];params['post.fields']='author_id,attachments,created_at';params.expansions='referenced_posts'
      r=await api(e,'users/'+me+'/mentions',params)
    }
    if(!Number.isInteger(r.meta?.result_count))throw Error('Incomplete mention response')
    const rows=r.data||[]
    await sql(e,'UPDATE x_state SET v=v-? WHERE k=?',150-rows.length*15,month()).run()
    if(!page&&rows.length)await set(e,'newest',rows[0].id)
    for(const t of rows)await outcome(e,await ingest(e,t,me,api))
    if(rows.length>=10&&r.meta.next_token){await set(e,'page2',r.meta.next_token);await set(e,'error','');await set(e,'last',new Date().toISOString());return}
    const newest=await get(e,'newest')
    if(id(newest))await set(e,'since2',newest)
    await set(e,'page2','')
    if(e.X_MODE==='live'){
      const pending=await sql(e,`SELECT q.*,m.category FROM x_queue q JOIN media m ON m.id=q.item AND m.approved=1 WHERE sent='waiting' AND status='approved'
        AND uid NOT IN(SELECT uid FROM x_stop) AND created>? ORDER BY created LIMIT 5`,now-86400000).all()
      for(const entry of pending.results){
        if(!await repliesOpen(e))break
        await reserve(e,200)
        if(!await sql(e,"UPDATE x_queue SET sent='check' WHERE source=? AND sent='waiting' AND status!='rejected' RETURNING source",entry.source).first())continue
        const result=await api(e,'tweets',{},{
          text:(entry.category==='Clips'?'Watch this clip on AF Archive: ':'View on AF Archive: ')+'https://afarchive.com/submission/'+entry.ticket,
          reply:{in_reply_to_tweet_id:entry.mention}
        })
        if(id(result.data?.id))await sql(e,"UPDATE x_queue SET sent='sent' WHERE source=?",entry.source).run()
      }
      if(pending.results.length<5&&await repliesOpen(e)){
        const repeats=await sql(e,duplicatesSQL+' LIMIT ?',now-86400000,5-pending.results.length).all()
        for(const row of repeats.results){
          if(!await repliesOpen(e))break
          await reserve(e,200)
          if(!await sql(e,"UPDATE x_duplicates SET sent='check' WHERE mention=? AND sent='waiting' RETURNING mention",row.mention).first())continue
          const result=await api(e,'tweets',{},{
            text:'Already archived! https://afarchive.com/submission/'+row.ticket,
            reply:{in_reply_to_tweet_id:row.mention}
          })
          if(id(result.data?.id))await sql(e,"UPDATE x_duplicates SET sent='sent' WHERE mention=?",row.mention).run()
        }
      }
    }
    await set(e,'last',new Date().toISOString())
    await set(e,'error','')
  }catch(err){
    await set(e,'error',/^(X HTTP \d{3}|Monthly X allowance reached|Wrong X account)$/.test(err.message)?err.message:'X sync interrupted')
    throw Error('X sync interrupted')
  }finally{await set(e,'lock','0')}
}

export async function xRoute(req,e,auth){
  const path=new URL(req.url).pathname
  const missing=()=>new Response('Not found',{status:404})
  if(path==='/auth/x/callback')return finishAuth(req,e)
  if(path.startsWith('/submission/')){
    const ticket=path.slice(12)
    if(!/^[0-9a-f-]{36}$/.test(ticket)||!['GET','HEAD'].includes(req.method))return missing()
    if(!await e.DB.prepare("SELECT name FROM sqlite_master WHERE name='x_queue'").first())return missing()
    const row=await sql(e,'SELECT q.status,m.id FROM x_queue q LEFT JOIN media m ON q.item=m.id AND m.approved=1 WHERE ticket=?',ticket).first()
    if(!row)return missing()
    const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex','Content-Type':'text/html;charset=utf-8'}
    if(row.status==='approved'&&row.id)return new Response(null,{status:302,headers:{...headers,Location:'/item/'+encodeURIComponent(row.id)}})
    const msg=row.status==='pending'?'Submitted for review</h1><p>Come back to this link after approval to view the media.':'Media unavailable</h1><p>This submission is not public.'
    return new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>AF Archive</title><body style="background:#100d0e;color:white;font:18px system-ui;text-align:center;padding:18vh 6vw"><a style="color:#ff625c" href="/">AF ARCHIVE</a><h1>'+msg+'</p><small>To stop automated replies, reply STOP to @TheAFArchive on X.</small>',{headers})
  }
  if(req.method!=='POST'||req.headers.get('Origin')!==new URL(req.url).origin)return missing()
  const b=await req.json().catch(()=>null)
  const denied=await auth(req,e,b?.password,e.ADMIN_PASSWORD)
  if(denied)return denied
  await setup(e)
  if(b.action==='connect')return startAuth(e)
  if(b.action==='approve'||b.action==='reject'){
    const accept=b.action==='approve'
    const item=accept?String(b.item||'').trim().replace(/^https:\/\/afarchive\.com\/item\//,''):null
    if(accept&&!await sql(e,'SELECT id FROM media WHERE id=? AND approved=1',item).first())return new Response('Choose a published archive item.',{status:400})
    if(!await sql(e,"UPDATE x_queue SET status=?,item=? WHERE ticket=? AND status='pending' RETURNING ticket",accept?'approved':'rejected',item,b.ticket).first())return new Response('Already reviewed.',{status:409})
  }
  const {n}=await e.DB.prepare("SELECT COUNT(*) n FROM media WHERE approved=1 AND r2_key=id||'.x'").first()
  const skips=(await sql(e,"SELECT substr(k,14) reason,CAST(v AS INTEGER) n FROM x_state WHERE k LIKE ? ORDER BY n DESC",'skip:'+month()+':%').all()).results
  const {results}=await e.DB.prepare("SELECT source,ticket,sent,(SELECT v FROM x_state WHERE k='checked:'||source) reason FROM x_queue WHERE status='pending' ORDER BY created LIMIT 100").all()
  const {waiting}=await sql(e,"SELECT COUNT(*) waiting FROM x_queue q JOIN media m ON m.id=q.item AND m.approved=1 WHERE sent='waiting' AND status='approved' AND uid NOT IN(SELECT uid FROM x_stop) AND created>?",Date.now()-86400000).first()
  const repeats=await sql(e,'SELECT COUNT(*) n FROM ('+duplicatesSQL+')',Date.now()-86400000).first()
  return Response.json({results,waiting:waiting+repeats.n,catchingUp:Boolean(await get(e,'page2')),imports:n,skips,replies:await repliesOpen(e),connected:Boolean(await get(e,'tokens')),mode:e.X_MODE||'off',last:await get(e,'last'),error:await get(e,'error'),reserved:Number(await get(e,month())||0)/1000})
}

export function xPanel(){
  return `<button id="xLoad">X submissions</button><button id="xConnect">Connect X</button><div id="xBox" aria-live="polite"></div>
<script>
async function xReview(action='list',ticket='',item='',notice){
  const box=document.getElementById('xBox'), password=document.getElementById('pw').value
  const say=message=>{(notice||box).textContent=message}
  if(!password)return say('Enter your admin password first.')
  if(action==='approve'&&!item.trim())return say('Choose a published item first.')
  let data
  try{
    const res=await fetch('/api/x-review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password,action,ticket,item})})
    if(res.status===400)return say('No published item found. Check the link or publish the file first.')
    if(res.status===409)return say(action==='connect'?'Configure X secrets first.':'Already reviewed. Refresh X submissions.')
    if(!res.ok)throw Error()
    data=await res.json()
  }catch{return say('Could not confirm the change. Check your password and reload X submissions.')}
  if(data.authorize){location.assign(data.authorize);return}
  box.textContent='@TheAFArchive · '+(data.connected?'connected':'disconnected')+' · '+data.mode
  const stat=document.createElement('div')
  stat.style.cssText='margin:12px 0;padding:16px;background:#171717;border:1px solid #444;border-radius:8px;line-height:1.7;white-space:pre-line'
  stat.textContent=['Last successful sync · '+(data.last?new Date(data.last).toLocaleString():'none'),
    'Monthly estimate · $'+data.reserved.toFixed(3)+' of $20 · $'+Math.max(0,20-data.reserved).toFixed(3)+' remaining (UTC)',
    'Published X imports · '+(data.imports||0)+' · Automatic replies · '+(data.replies&&data.connected?'On':data.reserved>15.8?'Paused to prioritize imports':'Off'),
    (data.catchingUp?'Catching up on older mentions · ':'')+'Replies waiting · '+(data.waiting||0),
    'Skipped this month since tracking began · '+((data.skips||[]).map(x=>x.reason+' ('+x.n+')').join(' · ')||'none'),
    data.error||''].join('\\n')
  box.append(stat)
  if(action==='approve'||action==='reject'){
    const done=document.createElement('p')
    done.textContent=action==='approve'?'Approved. The submission link now opens the published item. ':'Submission rejected.'
    if(action==='approve'){
      const receipt=document.createElement('a')
      receipt.href='/submission/'+ticket;receipt.target='_blank';receipt.rel='noopener';receipt.textContent='Open linked item ↗'
      done.append(receipt)
    }
    box.append(done)
  }
  if(!data.results.length)box.append(' No pending X submissions. Eligible X media appear automatically in Published media.')
  let recent
  for(const row of data.results){
    const el=tag=>document.createElement(tag)
    const div=el('div'),a=el('a'),upload=el('a'),help=el('p'),input=el('input'),picker=el('select'),note=el('p'),link=el('button'),reject=el('button'),preview=el('a')
    div.className='item'
    a.href='https://x.com/i/status/'+row.source;upload.href='/upload'
    for(const anchor of [a,upload,preview]){anchor.target='_blank';anchor.rel='noopener noreferrer';anchor.style.color='#ff625c'}
    a.textContent='View original post ↗';upload.textContent='Upload an authorized file ↗'
    help.append(row.reason?'Skipped · '+row.reason+'. ': 'Awaiting recheck. ',upload,' and publish it first, or choose existing media below.')
    input.placeholder='Search titles or paste an archive item link'
    input.setAttribute('aria-label',input.placeholder)
    input.style.cssText=picker.style.cssText='box-sizing:border-box;display:block;width:100%;max-width:520px;padding:10px;margin:8px 0;background:#161616;color:white;border:1px solid #666'
    picker.setAttribute('aria-label','Published media')
    preview.textContent='Preview item ↗'
    link.textContent='Approve and link';reject.textContent='Reject'
    note.setAttribute('role','status')
    const state={waiting:'waiting for the next check',sent:'sent',off:'off during testing',check:'unconfirmed'}
    div.append(a,' · Reply: '+(state[row.sent]||row.sent),help,input,picker,preview,note,link,reject)
    box.append(div)
    let revision=0,timer
    function select(){
      link.disabled=!picker.value;link.style.opacity=picker.value?'1':'.5'
      preview.style.display=picker.value?'inline':'none'
      preview.href='/item/'+encodeURIComponent(picker.value)
      note.textContent=picker.value?'':'Choose a published item to enable approval.'
    }
    async function search(){
      const version=++revision,term=input.value.trim()
      picker.replaceChildren(new Option('Loading…',''));select()
      try{
        const id=term.split('/item/').pop().split('?')[0].split('#')[0]
        const direct=term.includes('/item/')||/^[a-f0-9-]{36}$/i.test(term)
        const load=async q=>{
          const res=await fetch('/api/catalog?'+new URLSearchParams({limit:100,q}))
          if(!res.ok)throw Error()
          return res.json()
        }
        const {items}=await (term&&!direct?load(term):(recent??=load('')))
        if(version!==revision)return
        picker.replaceChildren(new Option('Select published media…',''))
        for(const m of items)picker.add(new Option((m.title||'Untitled')+' · '+m.category+' · '+m.id,m.id))
        if(direct&&id){
          if(!items.some(m=>m.id===id)){
            const check=await fetch('/item/'+encodeURIComponent(id),{method:'HEAD'})
            if(version!==revision)return
            if(!check.ok){select();note.textContent='No published item found. Check the link or publish the file first.';return}
            picker.add(new Option('Published item '+id,id))
          }
          picker.value=id
        }
        select()
        if(!items.length&&!direct)note.textContent='No matches. Publish the file first or try another title.'
      }catch{if(version===revision){picker.replaceChildren();select();note.textContent='Could not load media. Try searching again.'}}
    }
    input.oninput=()=>{revision++;clearTimeout(timer);picker.replaceChildren();select();timer=setTimeout(search,300)}
    picker.onchange=select
    for(const button of [link,reject])button.onclick=async()=>{
      const accept=button===link
      if(accept&&!picker.value)return select()
      if(!confirm(accept?'Link this submission to '+picker.selectedOptions[0].text+'?':'Reject this submission?'))return
      link.disabled=reject.disabled=picker.disabled=input.disabled=true
      note.textContent='Saving…'
      try{await xReview(accept?'approve':'reject',row.ticket,picker.value,note)}
      finally{reject.disabled=picker.disabled=input.disabled=false;link.disabled=!picker.value}
    }
    search()
  }
}
if(location.hash==='#x-connected')document.getElementById('xBox').textContent='@TheAFArchive connected.'
document.getElementById('xConnect').onclick=()=>xReview('connect')
document.getElementById('xLoad').onclick=()=>xReview()
</script>`
}
