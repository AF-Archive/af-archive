// Build the standalone dashboard preview from the tested modules with Node 24.
// No network, credentials, production IDs or uploaded media are used.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')

function isolate(file){
  const source=read('src/'+file)
  const names=[...source.matchAll(/^export (?:async )?function (\w+)\(/gm)].map(m=>m[1])
  if(!names.length||/^import /m.test(source))throw Error('Unsupported module shape: '+file)
  return 'const {'+names+'}=(()=>{\n'+source.replace(/^export /gm,'')+'\nreturn {'+names+'}\n})()'
}

export function bundleArchive(){
  const worker=read('src/worker.mjs')
    .replace(/^import \{[^\n]*\} from ['"]\.\/([\w-]+\.mjs)['"];?$/gm,(_,file)=>isolate(file))
    .replace('export default {','const archive={')
  if(/^import |^export /m.test(worker))throw Error('Unexpected module syntax')
  const resources={}
  for(const [file,type] of Object.entries({
    'gallery.js':'application/javascript','moderate.js':'application/javascript',
    'gallery.css':'text/css','desktop.jpg':'image/jpeg','mobile.jpg':'image/jpeg'
  })){
    const bytes=readFileSync(new URL('../public/'+file,import.meta.url))
    resources['/'+file]={type,body:bytes.toString('base64')}
  }
  return worker+'\nconst resources='+JSON.stringify(resources)+'\n'
}

export function buildPreview(){
  return bundleArchive()+'export default {fetch:'+previewFetch.toString()+'}\n'
}

async function previewFetch(request,env,ctx){
  const url=new URL(request.url)
  const host=url.hostname
  const unavailable=()=>new Response('Preview unavailable',{status:404,headers:{'Cache-Control':'no-store'}})
  if(url.protocol!=='https:'||!/^af-archive-preview\.[a-z0-9-]+\.workers\.dev$/.test(host))return unavailable()
  if(!env.PREVIEW_DB||!env.PREVIEW_MEDIA||env.DB||env.MEDIA||!env.ADMIN_PASSWORD||
    !env.RATE_SECRET||!env.PREVIEW_PASSWORD||env.PREVIEW_PASSWORD===env.ADMIN_PASSWORD)return unavailable()
  if(!['GET','HEAD'].includes(request.method)&&request.headers.get('Origin')!==url.origin)return unavailable()
  const page=['/','/index.html','/admin','/upload'].includes(url.pathname)
  // A no-referrer policy makes Chrome send Origin: null on form POSTs.
  // Keep the strict origin check and send referrers only within the preview.
  const privateHeaders={'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'same-origin'}
  function promptPage(wrong=false){
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Private preview · AF Archive</title>
<style>*{box-sizing:border-box}body{margin:0;background:#0b0b0d;color:#fafafa;font:16px/1.5 system-ui;display:grid;place-items:center;min-height:100svh}main{width:min(90vw,410px);padding:28px;border:1px solid #353539;border-top:3px solid #fa3838;background:#151518}strong{font:italic 900 21px system-ui;color:#ff5050}h1{font-size:26px;margin:12px 0}p{color:#c6c6cb;font-size:14px}input,button{display:block;width:100%;border-radius:5px;padding:12px;font:inherit;margin-top:8px}input{background:#09090b;border:1px solid #666;color:white}button{margin-top:18px;cursor:pointer;background:#c71925;border:0;font-weight:700;color:white}[role=alert]{color:#ff9089}</style>
<main><strong>AF ARCHIVE</strong><h1>Private preview</h1>
<p>Use the preview password you set in Cloudflare. ${url.pathname==='/admin'?'The next page asks for your separate admin password.':'Your upload password is only for publishing media.'}</p>
${wrong?'<p role="alert">Preview password did not match. Try again.</p>':''}
<form method="post" action="${url.pathname}"><label>Preview password<input type="password" autocomplete="off" required name="preview" maxlength="512"></label><button>Open preview</button></form></main></html>`,{status:wrong?403:401,headers:{...privateHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}})
  }
  const enc=new TextEncoder()
  const signingKey=await crypto.subtle.importKey('raw',enc.encode(env.RATE_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
  const payload=expiry=>enc.encode(JSON.stringify(['preview-v1',host,expiry,env.PREVIEW_PASSWORD]))
  if(page&&request.method==='POST'){
    if(!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')||Number(request.headers.get('Content-Length'))>8192)return unavailable()
    const input=await request.formData()
    if(input.get('preview')!==env.PREVIEW_PASSWORD)return promptPage(true)
    const expiry=String(Date.now()+8*3600000)
    const mac=new Uint8Array(await crypto.subtle.sign('HMAC',signingKey,payload(expiry)))
    const sig=Array.from(mac,n=>n.toString(16).padStart(2,'0')).join('')
    return new Response(null,{status:303,headers:{...privateHeaders,Location:url.pathname,
      'Set-Cookie':'__Host-af_preview='+expiry+'.'+sig+'; Path=/; Max-Age=28800; Secure; HttpOnly; SameSite=Strict'}})
  }
  const cookie=(request.headers.get('Cookie')||'').match(/(?:^|;\s*)__Host-af_preview=(\d{13})\.([a-f0-9]{64})(?:;|$)/)
  if(!cookie||Number(cookie[1])<=Date.now()||!await crypto.subtle.verify('HMAC',signingKey,
    Uint8Array.from(cookie[2].match(/../g),n=>parseInt(n,16)),payload(cookie[1]))){
    if(page&&request.method==='GET')return promptPage()
    return new Response('Preview sign-in required. Reload the page and enter the preview password.',{status:401,headers:privateHeaders})
  }
  const asset=resources[url.pathname]
  if(asset){
    const bytes=Uint8Array.from(atob(asset.body),c=>c.charCodeAt(0))
    return new Response(request.method==='HEAD'?null:bytes,{headers:{
      'Content-Type':asset.type,'Cache-Control':'private, max-age=300','X-Robots-Tag':'noindex'
    }})
  }
  // Require the disposable database marker and a separate marker object.
  try{
    const marker=await env.PREVIEW_DB.prepare("SELECT ready FROM preview_only WHERE ready=1").first()
    if(!marker||!await env.PREVIEW_MEDIA.head('preview-only.txt'))return unavailable()
  }catch{return unavailable()}
  const response=await archive.fetch(request,{
    DB:env.PREVIEW_DB,MEDIA:env.PREVIEW_MEDIA,ADMIN_PASSWORD:env.ADMIN_PASSWORD,
    // Explicit opt-in via a separate upload secret. Never inherit the preview login.
    UPLOAD_PASSWORD:env.UPLOAD_PASSWORD,ALLOW_LEGACY_UPLOAD:env.UPLOAD_PASSWORD?'yes':'no',
    RATE_SECRET:env.RATE_SECRET,SITE_TITLE:'AF Archive preview'
  },ctx)
  const headers=new Headers(response.headers)
  headers.set('Cache-Control','private, no-store')
  headers.set('X-Robots-Tag','noindex, nofollow')
  headers.set('Referrer-Policy','same-origin')
  return new Response(response.body,{status:response.status,headers})
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  mkdirSync('dist',{recursive:true})
  writeFileSync('dist/preview.mjs',buildPreview())
  writeFileSync('dist/preview.sql',read('tests/local.sql')+'\n'+read('migrations/001-community.sql')+
    '\nCREATE TABLE preview_only(ready INTEGER PRIMARY KEY);\nINSERT INTO preview_only VALUES(1);\n')
  writeFileSync('dist/preview-only.txt','Disposable archive preview only.\n')
}
