// Read-only catalog for the new UI. Keep /api/list compatible with the current gallery.
export async function catalog(url,env){
  const params=url.searchParams
  const search=(params.get('q')||'').trim()
  const category=(params.get('category')||'').trim()
  const offset=Number(params.get('offset')||0)
  const limit=Number(params.get('limit')||48)
  if(search.length>160||category.length>80||!Number.isSafeInteger(offset)||offset<0||
     !Number.isInteger(limit)||limit<1||limit>100){
    return Response.json({error:'Invalid catalog parameters'},{status:400})
  }
  const clauses=['approved = 1']
  const args=[]
  if(params.get('source')==='x')clauses.push("r2_key=id||'.x'")
  if(category){clauses.push('category = ?');args.push(category)}
  if(search){
    clauses.push(`instr(lower(coalesce(title,'') || ' ' || coalesce(tags,'') || ' ' ||
      coalesce(creator,'') || ' ' || coalesce(description,'')),lower(?)) > 0`)
    args.push(search)
  }
  const {results}=await env.DB.prepare(`
    SELECT id, category, tags, description, title, creator, uploaded_at, filename, r2_key, thumb_key,
      (SELECT count(*) FROM hearts WHERE media_id=media.id) AS likes,
      (SELECT count(*) FROM comments WHERE media_id=media.id) AS replies,
      (SELECT count(*) FROM hearts WHERE media_id=media.id AND created_at>=?) AS recent
    FROM media WHERE ${clauses.join(' AND ')}
    ORDER BY uploaded_at DESC, id DESC LIMIT ? OFFSET ?
  `).bind(Date.now()-7*86400000,...args,limit+1,offset).all()
  const items=results.slice(0,limit).map(({filename,r2_key,thumb_key,...details})=>{
    const x=xInfo({...details,filename,r2_key})
    return {...details,x,url:'/item/'+encodeURIComponent(details.id),media:'/media/'+r2_key,
      thumbnail:x?.poster||(thumb_key?'/media/'+thumb_key:null)}
  })
  return Response.json({items,nextOffset:results.length>limit?offset+limit:null},
    {headers:{'Cache-Control':'no-store'}})
}

// Legacy embeds stored just a poster URL. New ones keep display metadata in the
// same external-only field, so ordinary uploads and their R2 keys never change.
export function xInfo(item){
  if(item.r2_key!==item.id+'.x'||!/^x-\d{1,19}$/.test(item.id))return null
  const safe=url=>typeof url==='string'&&/^https:\/\/pbs\.twimg\.com\/[a-zA-Z0-9_.\/-]+$/.test(url)
  let m={}
  if(item.filename?.startsWith('{'))try{m=JSON.parse(item.filename)}catch{}
  const legacy=item.title?.match(/^(?:Clip|Edit|Meme|Photo|GIF) from (?:@\w+|X) · (\d+):(\d\d)$/)
  const photos=Array.isArray(m.photos)?m.photos.filter(safe).slice(0,4):[]
  const seconds=legacy?Number(legacy[1])*60+Number(legacy[2]):Number(m.seconds)||0
  return {kind:['photo','animated_gif'].includes(m.kind)?m.kind:'video',photos,seconds,
    poster:safe(m.poster)?m.poster:safe(item.filename)?item.filename:null}
}
