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

export function buildPreview(){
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
  return worker+'\nconst resources='+JSON.stringify(resources)+'\nexport default {fetch:'+previewFetch.toString()+'}\n'
}

async function previewFetch(request,env,ctx){
  const url=new URL(request.url)
  const host=url.hostname
  const unavailable=()=>new Response('Preview unavailable',{status:404,headers:{'Cache-Control':'no-store'}})
  if(url.protocol!=='https:'||!/^af-archive-preview\.[a-z0-9-]+\.workers\.dev$/.test(host))return unavailable()
  if(!env.PREVIEW_DB||!env.PREVIEW_MEDIA||env.DB||env.MEDIA||!env.ADMIN_PASSWORD||
    !env.RATE_SECRET||!env.PREVIEW_PASSWORD||env.PREVIEW_PASSWORD===env.ADMIN_PASSWORD)return unavailable()
  const auth=request.headers.get('Authorization')
  if(auth!=='Basic '+btoa('preview:'+env.PREVIEW_PASSWORD)){
    return new Response('Private preview',{status:401,headers:{
      'WWW-Authenticate':'Basic realm="Private archive preview"',
      'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'
    }})
  }
  if(!['GET','HEAD'].includes(request.method)&&request.headers.get('Origin')!==url.origin)return unavailable()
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
  headers.set('Referrer-Policy','no-referrer')
  return new Response(response.body,{status:response.status,headers})
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  mkdirSync('dist',{recursive:true})
  writeFileSync('dist/preview.mjs',buildPreview())
  writeFileSync('dist/preview.sql',read('tests/local.sql')+'\n'+read('migrations/001-community.sql')+
    '\nCREATE TABLE preview_only(ready INTEGER PRIMARY KEY);\nINSERT INTO preview_only VALUES(1);\n')
  writeFileSync('dist/preview-only.txt','Disposable archive preview only.\n')
}
