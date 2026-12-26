const json=value=>Response.json(value,{headers:{'Cache-Control':'private, no-store'}})

async function digest(code){
  const data=new TextEncoder().encode(code)
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',data))
  return Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')
}

export async function manageKeys(request,env,checkPassword){
  if(request.headers.get('Content-Type')?.split(';')[0]!=='application/json')return new Response('JSON required',{status:415})
  const data=await request.json().catch(()=>null)
  const denied=await checkPassword(request,env,data?.password,env.ADMIN_PASSWORD)
  if(denied)return denied
  let code
  const db=env.DB
  if(data.action==='create'){
    const label=typeof data.label==='string'?data.label.trim():''
    if(!label||label.length>60)return new Response('Label required',{status:400})
    code='af_'+crypto.randomUUID()+crypto.randomUUID()
    await db.prepare('INSERT INTO contributor_keys(id,label,digest,created_at) VALUES(?,?,?,?)')
      .bind(crypto.randomUUID(),label,await digest(code),Date.now()).run()
  }else if(data.action==='revoke'){
    await db.prepare('UPDATE contributor_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL')
      .bind(Date.now(),String(data.id)).run()
  }else if(data.action!=='list'){
    return new Response('Unknown action',{status:400})
  }
  const {results}=await db.prepare('SELECT id,label,created_at,revoked_at FROM contributor_keys ORDER BY created_at DESC').all()
  return json({code,keys:results})
}

export async function uploader(request,env,password,checkPassword){
  if(!password)return {trusted:false}
  // A legacy owner code is opt-in. Individual codes have no admin permissions.
  const legacy=env.ALLOW_LEGACY_UPLOAD==='yes'&&env.UPLOAD_PASSWORD!==env.ADMIN_PASSWORD&&env.UPLOAD_PASSWORD
  const key=typeof password==='string'&&password.startsWith('af_')&&password.length===75
    ?await env.DB.prepare('SELECT id FROM contributor_keys WHERE digest=? AND revoked_at IS NULL')
      .bind(await digest(password)).first()
    :null
  const denied=await checkPassword(request,env,password,key?password:legacy||null)
  return {denied,trusted:!denied,contributor:key?.id}
}
