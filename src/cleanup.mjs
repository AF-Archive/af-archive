// Only consider keys recorded by the media delete trigger. Never sweep R2.
export async function cleanup(env,origin,keys) {
  let remaining=0
  for(const key of new Set(keys.filter(Boolean))){
    try {
      const queued=await env.DB.prepare('SELECT 1 FROM archive_cleanup WHERE object_key=?').bind(key).first()
      if(!queued)continue
      const referenced=await env.DB.prepare('SELECT 1 FROM media WHERE r2_key=? OR thumb_key=? LIMIT 1').bind(key,key).first()
      if(!referenced){
        await env.MEDIA.delete(key)
        await caches.default.delete(origin+'/media/'+key)
      }
      await env.DB.prepare('DELETE FROM archive_cleanup WHERE object_key=?').bind(key).run()
    }catch{
      // Keep the ticket for a later admin retry. R2 deletion is idempotent.
      remaining++
    }
  }
  return remaining
}

export async function removeItem(env,origin,id,approved) {
  // Only one administrator can claim an item from a given review state.
  const row=await env.DB.prepare(
    'DELETE FROM media WHERE id=? AND approved=? RETURNING r2_key,thumb_key'
  ).bind(id,approved).first()
  if(!row)return new Response('Item changed or already removed. Refresh the list.',{status:409})
  const pending=await cleanup(env,origin,[row.r2_key,row.thumb_key])
  return Response.json({ok:true,cleanupPending:pending})
}
