// Build only. No credentials, network requests or deployment actions.
import {mkdirSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {bundleArchive} from './preview.mjs'

async function productionFetch(request,env,ctx){
  const url=new URL(request.url)
  if(url.hostname!=='afarchive.com'||env.PREVIEW_DB||env.PREVIEW_MEDIA||!env.DB||!env.MEDIA)
    return new Response('Not found',{status:404})
  if(url.protocol!=='https:')return Response.redirect('https://afarchive.com'+url.pathname+url.search,308)
  if(!['HEAD','GET'].includes(request.method)){
    const origin=request.headers.get('Origin')
    if(origin&&origin!==url.origin)return new Response('Invalid origin',{status:403})
  }
  if(Object.hasOwn(resources,url.pathname)){
    if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405})
    const file=resources[url.pathname]
    const body=request.method==='HEAD'?null:Uint8Array.from(atob(file.body),c=>c.charCodeAt(0))
    return new Response(body,{headers:{'Content-Type':file.type,'Cache-Control':'public, max-age=0, must-revalidate','X-Content-Type-Options':'nosniff'}})
  }
  const response=await archive.fetch(request,{
    DB:env.DB,MEDIA:env.MEDIA,SITE_TITLE:env.SITE_TITLE||'America First Archive',
    ADMIN_PASSWORD:env.ADMIN_PASSWORD,UPLOAD_PASSWORD:env.UPLOAD_PASSWORD,
    ALLOW_LEGACY_UPLOAD:env.UPLOAD_PASSWORD&&env.UPLOAD_PASSWORD!==env.ADMIN_PASSWORD?'yes':'no',
    RATE_SECRET:env.RATE_SECRET,X_MODE:env.X_MODE,
    X_CLIENT_ID:env.X_CLIENT_ID,X_CLIENT_SECRET:env.X_CLIENT_SECRET
  },ctx)
  const headers=new Headers(response.headers)
  headers.set('X-Content-Type-Options','nosniff')
  headers.set('Referrer-Policy',url.pathname==='/auth/x/callback'?'no-referrer':'same-origin')
  if(!url.pathname.startsWith('/media/'))headers.set('Cache-Control','private, no-store')
  if(response.status===206||response.status===416||url.pathname.startsWith('/media/'))return response
  if(response.headers.get('Content-Type')?.startsWith('text/html')){
    headers.set('Content-Security-Policy',"frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  }
  return new Response(response.body,{status:response.status,headers})
}

export function buildProduction(){
  const code=bundleArchive()+'export default {fetch:'+productionFetch.toString()+',scheduled:async(event,env)=>xTick(env)}\n'
  if(/preview_only|preview-only.txt|__Host-af_preview|PREVIEW_PASSWORD|Private preview/.test(code))throw Error('Preview gate found')
  return code
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  mkdirSync('dist',{recursive:true})
  writeFileSync('dist/production.mjs',buildProduction())
}
