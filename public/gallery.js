const $=s=>document.querySelector(s),dlg=$('dialog'),main=$('main'),q=$('#q')
const paths={link:'M9 15L15 9M10 6L13 3A5 5 0 0 1 21 11L17 15M14 18L11 21A5 5 0 0 1 3 13L7 9',heart:'M12 21 3 12C-3 4 7 0 12 6C17 0 27 4 21 12Z',comment:'M4 17A10 9 0 1 1 9 20L3 22Z',save:'M5 3H19V22L12 17L5 22Z',download:'M12 2V16M6 10L12 16 18 10M3 15V21H21V15',grid:'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',list:'M3 5H5M9 5H22M3 12H5M9 12H22M3 19H5M9 19H22',swipe:'M2 4L12 12 2 20ZM12 4L22 12 12 20Z',upload:'M12 17V2M6 8L12 2 18 8M3 15V21H21V15',menu:'M2 5H22M2 12H22M2 19H22',search:'M18 10A8 8 0 1 1 2 10A8 8 0 1 1 18 10M16 16L22 22',close:'M5 5L19 19M19 5L5 19',prev:'M15 4L7 12 15 20',next:'M9 4L17 12 9 20'}
const icon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[k]+'"/></svg>',esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
let state={};try{state=JSON.parse(localStorage.getItem('archive-local-v1'))||{}}catch{}
let timer;function note(msg){let el=$('#toast');el.textContent=msg;el.showPopover();clearTimeout(timer);timer=setTimeout(()=>el.hidePopover(),2400)}
function persist(){try{localStorage.setItem('archive-local-v1',JSON.stringify(state))}catch{}}
let visible=48,items=[],groups=[],busy=false,requestNo=0
const isVideo=ext=>['x','mp4','webm'  ,'m4v','mov'].includes(ext)
function mapItem(record,i){
  const file=encodeURI(record.media)
  const ext=file.split('.').pop().toLowerCase()
  const author=record.creator||'Anonymous'
  const key='media:'+record.id
  return {i,file,ext,url:record.url,cat:record.category,group:record.category,
    x:record.x,title:(record.x?record.title?.replace(/ · \d+:\d\d$/,''):record.title)||'Untitled',tags:record.tags||'',description:record.description||'',
    author,d:record.x?(record.x.kind==="video"?-1:0):isVideo(ext)?-1:0,pic:record.thumbnail?encodeURI(record.thumbnail):(!isVideo(ext)?file:''),
    id:record.id,likes:record.likes||0,replies:record.replies||0,recent:record.recent||0,s:state[key]??={}}
}
async function loadCatalog(){
  const generation=++requestNo
  const found=new Map()
  let offset=0
  try{
    do{
      const res=await fetch('/api/catalog?limit=100&offset='+offset)
      if(!res.ok)throw Error('Catalog unavailable')
      const page=await res.json()
      if(generation!==requestNo)return
      for(const row of page.items)found.set(row.id,row)
      offset=page.nextOffset
      if(offset===100&&!items.length){
        items=Array.from(found.values(),mapItem)
        groups=[...new Set(items.map(x=>x.cat))]
        paint()
      }
    }while(offset!==null)
    if(dlg.open&&playing)await new Promise(resolve=>dlg.addEventListener('close',resolve,{once:true}))
    if(generation!==requestNo)return
    items=Array.from(found.values(),mapItem)
    groups=[...new Set(items.map(x=>x.cat))]
    random=items.map(()=>Math.random())
    paint()
  }catch{
    if(generation!==requestNo)return
    if(!items.length)main.innerHTML='<p>Unable to load archive.</p>'
    $('#more').hidden=false
    $('#more').textContent='Reload catalog'
    $('#more').onclick=()=>location.reload()
    note('Catalog incomplete. Retry to load all files.')
  }
}
dlg.addEventListener('cancel',e=>{if(busy)e.preventDefault()})

let tab='Library',cat='All',sort='New',view='grid',collection='',results=[],playing=null,queue=[],swipe=false,reply=null,random=[]
$('.search').insertAdjacentHTML('afterbegin',icon('search'));$('#menu').innerHTML=icon('menu');$('#menu').onclick=()=>$('nav').classList.toggle('open')
const btn=(a,i,label,k='',on=false)=>'<button title="'+label+'" aria-label="'+label+'" data-act="'+a+'" data-id="'+i+'" class="'+(on?'lit':'')+'">'+icon(k||a)+'</button>'
function actions(x){let s=x.s;return '<div class="actions">'+btn('heart',x.i,'Like','',s.heart).replace('</button>',x.likes.toLocaleString()+'</button>')+btn('comment',x.i,'Comments').replace('</button>',x.replies+'</button>')+btn('save',x.i,'Bookmark','',s.save).replace('class="','class="spacer ')+(x.ext==='x'?'</div>':'<a title="Download"   aria-label="Download" download="'+esc(x.title)+'.'+x.ext+'" href="'+x.file+'">'+icon('download')+'</a></div>')}  
function thumb(x){
 const m=x.x, seconds=m?.seconds
 const badge=m?.kind==='photo'?(m.photos.length>1?m.photos.length+' PHOTOS':'PHOTO'):m?.kind==='animated_gif'?'GIF':seconds?'▶ '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'▶'
 return '<button class=thumb data-act=open data-id="'+x.i+'" aria-label="Open '+esc(x.title)+'">'+(x.pic?'<img loading="lazy" alt="" src="'+x.pic+'">':'<span class=fallback>▶</span>')+'<small>'+(m?badge+' · X':x.d===-1?'▶ '+x.ext.toUpperCase():x.d?Math.floor(x.d/60)+':'+String(x.d%60).padStart(2,'0'):x.ext.toUpperCase())+'</small></button>'}
function paint(){
let tabs=(arr,mobile)=>arr.map(t=>'<button class="'+(t==tab?'on':'')+'" data-tab="'+t+'">'+(mobile?icon(({Library:'grid',Swipe:'swipe',Links:'link',Saved:'save',Upload:'upload'})[t]):'')+t+(!mobile&&t=='Upload'?' ↑':'')+'</button>').join('')
$('nav').innerHTML=tabs(['Library','Collections','Saved','Links','Upload']);$('footer').innerHTML=tabs(['Library','Swipe','Saved','Links','Upload'],true)
const stat=(count,label)=>'<span>'+count+' '+label+(count===1?'':'S')+'</span>'
$('.stats').innerHTML=stat(items.length,'FILE')+stat(items.filter(x=>x.d).length,'VIDEO')+stat(new Set(items.map(x=>x.author)).size,'CREATOR')
for(let [key,arr,val] of [['cats',['All','Clips','Edits','Photos','Memes','GIFs'],cat],['sort',['Hot','New','Top','Random'],sort],['views',['grid','list'],view]])$('.'+key).innerHTML=arr.map(v=>'<button data-'+key+'="'+v+'" aria-label="'+v+'" aria-pressed="'+(v==val)+'" class="'+(v==val?'on':'')+'">'+(key=='views'?icon(v):v)+'</button>').join('')
$('#sortName').textContent=sort
results=items.filter(x=>(tab!='Saved'||x.s.save)&&(!collection||x.group==collection)&&(cat=='All'||cat==x.cat)&&q.value.toLowerCase().trim().split(/\s+/).every(w=>[x.title,x.group,x.author,x.cat,x.ext,x.tags,x.description].join(' ').toLowerCase().includes(w)))
if(sort==='Hot')results.sort((a,b)=>b.recent-a.recent)
if(sort==='Top')results.sort((a,b)=>b.likes-a.likes)
if(sort==='Random')results.sort((a,b)=>random[a.i]-random[b.i])
$('#more').hidden=results.length<=visible
main.className='grid '+view
if(!items.length&&tab==='Library'&&cat==='All'&&!collection&&!q.value.trim()){
  main.innerHTML='<div class=empty><h2>No published media yet</h2><p>Guest submissions appear after approval.</p><button class=box data-tab=Upload>Upload media</button></div>'
  return
}
main.innerHTML=(collection?'<button class=box style="grid-column:1/-1;justify-self:start" data-tab=Collections>‹ '+esc(collection)+'</button>':'')+results.slice(0,visible).map(x=>'<article>'+thumb(x)+'<div class=info><div><button class=name data-act=open data-id="'+x.i+'">'+esc(x.title)+'</button><div class=credit>'+esc(x.author)+'</div></div>'+actions(x)+'</div></article>').join('')+(!results.length?'<div class=empty><h2>'+(tab=='Saved'?'No saved items here':'No matches')+'</h2><p>'+(tab=='Saved'?'Use the bookmark icon to save media on this device.':'Try another search or clear your filters.')+'</p><button class=box data-tab=Library>Show library</button></div>':'')
}
function stop(){origin=null;let v=$('dialog video');if(v){v.onended=null;v.pause()};playing=null}
dlg.onclose=()=>{stop();dlg.innerHTML='';if(location.hash)history.replaceState(null,'',location.href.split('#')[0])}
function popup(title,body){stop();dlg.className='narrow';dlg.innerHTML='<div class=row><b>'+title+'</b>'+btn('close',0,'Close')+'</div>'+body;dlg.showModal()}
function show(x,focus=false){
stop();playing=x;reply=null;dlg.className=swipe?'swiping':'';dlg.innerHTML='<div class=row>'+btn('prev',0,'Previous')+'<span>'+(queue.indexOf(x)+1)+' / '+queue.length+(swipe?' · SWIPE ↕':'')+'</span>'+btn('next',0,'Next')+btn('close',0,'Close')+'</div>'+(x.ext==='x'?xPlayer(x.id,x.x):x.d?'<video class=player  controls autoplay playsinline '+(swipe?'muted':'')+' src="'+x.file+'"></video>':'<img class=player alt="'+esc(x.title)+'" src="'+x.file+'">')+'<div class=detail><h2>'+esc(x.title)+'</h2><div class=muted>'+esc(x.author)+' · '+esc(x.cat)+' · '+x.ext.toUpperCase()+' · '+('<a href="'+esc(x.url)+'">Permalink ↗</a>')+'</div>'+actions(x)+'</div><div class=comments></div>'
if(x.description) $('.detail').insertAdjacentHTML('beforeend','<p class=muted>'+esc(x.description)+'</p>')
if(x.tags) $('.detail').insertAdjacentHTML('beforeend','<p class=muted>'+esc(x.tags)+'</p>')
if(x.d&&x.ext!=='x'){
  $('.detail').insertAdjacentHTML('beforeend','<div class=up><label><input type=checkbox id=autonext> Autoplay</label><span>'+esc(advance(x)?'Up next · '+advance(x).title:'End of queue')+'</span></div>')
wireVideo(x)
}
if(!dlg.open)dlg.showModal();dlg.scrollTop=0;thread();if(focus)commentFocus()
}
function move(delta){if(playing)show(queue[(queue.indexOf(playing)+delta+queue.length)%queue.length])}
function commentFocus(){dlg.classList.add('expanded');$('#message').focus();$('#message').scrollIntoView({block:'center'})}
async function api(action,payload){
  const res=await fetch('/api/community/'+action,payload?{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
  }:{})
  if(!res.ok)throw Error(res.status===429?'Too many requests. Try again later.':'Could not complete that request.')
  return res.json()
}
function identity(x){
  if(!x.s.token){x.s.token=crypto.randomUUID();persist()}
  return {id:x.id,token:x.s.token}
}
async function heart(x){
  if(x.sending)return
  x.sending=true
  try{
    const result=await api('heart',{...identity(x),active:!x.s.heart})
    x.recent=Math.max(0,x.recent+result.likes-x.likes)
    x.likes=result.likes
    x.s.heart=!!result.mine
    refresh()
  }catch(e){note(e.message)}
  finally{x.sending=false}
}
let threadSequence=0
async function thread(action='thread',extra={}){
  const x=playing,seq=++threadSequence
  const box=$('.comments')
  if(action==='thread'){
    box.innerHTML='<div class=row><b>Comments</b><small>Public · anonymous</small></div><form id=send><textarea id=message maxlength=600 required rows=2 placeholder="Write a public comment"></textarea><div class=row><button type=button data-act=cancel></button><button class=primary>Post</button></div></form><div id=messages>Loading comments…</div>'
    $('#send').onsubmit=e=>{
      e.preventDefault()
      const text=$('#message').value.trim()
      if(!text)return
      thread('comment',{text,parent:reply})
    }
  }
  const form=$('#send')
  if(action!=='thread'){
    form.querySelector('.primary').disabled=true
    $('#message').readOnly=true
  }
  try{
    const rows=await api(action,{...identity(x),...extra})
    if(x!==playing||seq!==threadSequence)return
    x.replies=rows.length
    x.comments=rows
    if(action==='comment')$('#message').value=''
    if(action!=='thread')setReply(null)
    $('#messages').innerHTML=rows.map(c=>{
      const parent=c.parent&&rows.find(r=>r.id===c.parent)
      return '<div class="comment '+(parent?'reply':'')+'"><b>'+esc(c.author)+(c.mine?' · You':'')+'</b> '+
        (parent?'↪ '+esc(parent.author):'')+'<p>'+esc(c.text)+'</p><button data-act=reply data-id="'+c.id+'">Reply</button>'+
        (c.mine?'<button data-act=remove data-id="'+c.id+'">Delete</button>':'')+'</div>'
    }).join('')||'<p class=muted>No comments yet.</p>'
    if(action==='comment')$('#messages').lastElementChild?.scrollIntoView({block:'nearest'})
    $('.detail .actions').outerHTML=actions(x)
    if(action!=='thread')paint()
  }catch(e){
    if(x===playing&&seq===threadSequence){
      if(action==='thread')$('#messages').textContent='Could not load comments.'
      note(e.message)
    }
  }finally{
    if(seq===threadSequence&&x===playing){
      form.querySelector('.primary').disabled=false
      $('#message').readOnly=false
    }
  }
}
function setReply(id){
  reply=id
  const parent=playing.comments?.find(c=>c.id===id)
  $('#message').placeholder=parent?'Reply to '+parent.author:'Write a public comment'
  $('#send [data-act=cancel]').textContent=parent?'Cancel reply':''
}

function refresh(){persist();paint();if(playing)$('.detail .actions').outerHTML=actions(playing)}
function advance(x){return queue.slice(queue.indexOf(x)+1).find(y=>y.d&&y.ext!=='x')  }
function wireVideo(x){
let v=$('dialog video'),next=advance(x),toggle=$('#autonext')
toggle.checked=state.auto!==false
toggle.onchange=()=>{state.auto=toggle.checked;persist()}
v.onended=()=>{
if(!dlg.open||playing!==x||state.auto===false||!next)return
if($('#message').readOnly||$('#message').value.trim()||reply!==null){note('Autoplay paused while you write');return}
let muted=v.muted,volume=v.volume
show(next)
let player=$('dialog video')
player.muted=muted;player.volume=volume
if(player.play)player.play().catch(()=>{if(playing===next)note('Press play to continue')})
}
}
async function send(path,body,method='POST'){
  const res=await fetch('/api/'+path,{method,body})
  if(!res.ok)throw Error((await res.text()).slice(0,180)||'Upload failed')
  return res.json()
}
async function transfer(row,code,progress){
  const file=row.file
  const data=new FormData()
  const suffix=file.name.split('.').pop().toLowerCase()
  if(!/^(jpg|jpeg|png|webp|gif|mp4|webm|mov|m4v)$/.test(suffix))throw Error('Unsupported extension')
  const name='media.'+suffix
  for(const [field,value] of Object.entries({
    password:code,category:row.category.value,title:row.title.value.trim(),
    creator:row.author.value.trim(),tags:row.tags.value.trim()
  }))data.set(field,value)
  const url=URL.createObjectURL(file)
  let thumb
  try{thumb=await generateThumb(url,name)}catch{}finally{URL.revokeObjectURL(url)}
  if(file.size<=50*1024*1024){
    data.set('file',file,name)
    if(thumb)data.set('thumb',thumb,'thumb.jpg')
    return send('upload',data)
  }
  data.set('filename',name)
  data.set('size',file.size)
  const start=await send('multipart/start',data)
  const parts=[],step=10*1024*1024
  for(let offset=0;offset<file.size;offset+=step){
    const query=new URLSearchParams({key:start.key,uploadId:start.uploadId,partNumber:parts.length+1})
    parts.push(await send('multipart/part?'+query,file.slice(offset,offset+step),'PUT'))
    progress(Math.floor(100*Math.min(file.size,offset+step)/file.size))
  }
  const complete=new FormData()
  complete.set('data',JSON.stringify({...start,parts}))
  if(thumb)complete.set('thumb',thumb,'thumb.jpg')
  return send('multipart/complete',complete)
}

const categories=['Clips','Edits','Photos','Memes','GIFs']
function checkFile(file){
if(file.size>500*1024*1024||!file.size)return 'Choose a nonempty file up to 500 MB.'
if(!/^(video\/(mp4|webm|quicktime|x-m4v)|image\/(jpeg|png|webp|gif))$/.test(file.type))return 'Unsupported file type.'
return ''
}
async function inspect(file){
let video=file.type.startsWith('video/'),url=URL.createObjectURL(file)
let element=document.createElement(video?'video':'img')
let duration=await new Promise(resolve=>{
let timer=setTimeout(()=>resolve(Infinity),15000)
function done(d){clearTimeout(timer);resolve(d)}
element.onerror=()=>done(Infinity)
if(video){element.preload='metadata';element.onloadedmetadata=()=>done(element.duration||Infinity)}
else element.onload=()=>done(0)
element.src=url
})
element.removeAttribute('src')
if(!Number.isFinite(duration)||duration>600){URL.revokeObjectURL(url);throw Error(duration===Infinity||!Number.isFinite(duration)?'Cannot read this file.':'Video exceeds 10 minutes.')}
return {file:url,pic:video?'':url,d:Math.ceil(duration),ext:({'quicktime':'mov','x-m4v':'m4v','jpeg':'jpg'})[file.type.split('/')[1]]||file.type.split('/')[1]}
}
const options='<option value="">Choose category</option>'+categories.map(c=>'<option>'+c+'</option>').join('')
function upload(){
popup('Upload media','<form id=upload><p class=muted>500 MB per file · 10 minutes per video</p><input type=file multiple id=files aria-label="Select media" accept="video/mp4,video/webm,video/quicktime,video/x-m4v,image/jpeg,image/png,image/webp,image/gif"><div id=batch hidden><b>Batch details</b><div class=fields><label>Category<select id=bulkcat>'+options+'</select></label><label>Made by<input id=bulkauthor maxlength=80 placeholder="Optional"></label></div><label>Tags<input id=bulktags maxlength=300 placeholder="Comma-separated"></label><button class=box type=button id=apply>Apply filled fields to all</button></div><div id=entries></div><label>Upload password or contributor code · optional<input type=password id=code autocomplete=off placeholder="Leave blank for guest review"></label><small>Leave blank for review. A valid upload password or contributor code publishes immediately.</small><p id=error role=alert></p><button id=publish class=primary disabled>Submit for review</button></form>')
dlg.className='narrow entry'
let rows=[],form=$('#upload'),status=$('#error'),publish=$('#publish'),code=$('#code')
function update(){
$('#batch').hidden=rows.length<2
publish.disabled=!rows.length
publish.textContent=(code.value.trim()?'Publish':'Submit for review')+(rows.length?' ('+rows.length+')':'')
}
code.oninput=update
$('#files').onchange=e=>{
for(let file of e.target.files){
if(rows.some(r=>r.file.name===file.name&&r.file.size===file.size&&r.file.lastModified===file.lastModified)){note('Duplicate selection skipped');continue}
let card=document.createElement('fieldset')
card.innerHTML='<div class=row><b>'+esc(file.name)+'</b><button type=button aria-label="Remove file">Remove</button></div><label>Title *<input required maxlength=120 pattern=".*\\S.*" placeholder="Required"></label><div class=fields><label>Category *<select required>'+options+'</select></label><label>Made by<input maxlength=80 placeholder="Optional"></label></div><label>Tags<input maxlength=300 placeholder="Optional · helps people find your media"></label><small role=alert></small>'
let [title,author,tags]=card.querySelectorAll('input'),category=card.querySelector('select'),warning=card.querySelector('small')
warning.textContent=checkFile(file)
let row={file,card,title,author,tags,category,warning}
card.querySelector('button').onclick=()=>{rows=rows.filter(r=>r!==row);card.remove();update()}
$('#entries').append(card);rows.push(row)
}
e.target.value='';update()
}
$('#apply').onclick=()=>{for(let r of rows)for(let [key,field] of [['category','bulkcat'],['author','bulkauthor'],['tags','bulktags']])if($('#'+field).value.trim())r[key].value=$('#'+field).value.trim();note('Batch details applied')}
form.onsubmit=async e=>{
e.preventDefault()
if(!rows.length||publish.disabled)return
let key=code.value.trim()
const controls=[...form.querySelectorAll('input,select,button'),$('dialog [data-act=close]')]
busy=true
controls.forEach(c=>c.disabled=true)
const total=rows.length
let completed=0,published=0
try{
  for(const row of rows){
    const error=checkFile(row.file)
    if(error||!row.title.value.trim()||!row.category.value)throw Error(error||'Enter a title and category.')
    status.textContent='Checking '+row.file.name
    const media=await inspect(row.file)
    URL.revokeObjectURL(media.file)
  }
  while(rows.length){
    const row=rows[0]
    const label='Uploading '+(completed+1)+' of '+total
    status.textContent=label
    const result=await transfer(row,key,n=>status.textContent=label+' · '+n+'%')
    if(!result.ok)throw Error('Upload was not confirmed')
    if(result.approved)published++
    rows.shift()
    row.card.remove()
    completed++
  }
  dlg.close()
  note(published+' published · '+(completed-published)+' sent for review')
}catch(err){
  status.textContent=completed+' of '+total+' confirmed. '+err.message
}finally{
  controls.forEach(c=>c.disabled=false)
  busy=false
  update()
  if(published)loadCatalog()
}
}
}

function safeURL(value){try{let u=new URL(value);if(['https:','http:'].includes(u.protocol)&&!u.username&&!u.password)return u.href}catch{}return ''}
async function links(){
  popup('Links & sources','<form id=links><label>Title *<input required id=linktitle maxlength=120></label><label>URL *<input required type=url id=linkurl maxlength=2000 placeholder="https://"></label><label>Notes or tags<input id=linknote maxlength=300></label><label>Visibility<select id=visibility><option value=local>Save on this device</option><option value=shared>Submit for public review</option></select></label><small id=linkerror role=status></small><button class=primary>Save link</button></form><hr><input id=findlink type=search placeholder="Search links" aria-label="Search links"><div id=linklist></div>')
  dlg.className='narrow entry'
  const list=state.links??=[],search=$('#findlink'),container=$('#linklist'),form=$('#links'),status=$('#linkerror')
  let shared=[]
  function draw(){
    container.innerHTML=[...list,...shared].map((l,i)=>{
      if(!safeURL(l.url)||![l.title,l.url,l.notes].join(' ').toLowerCase().includes(search.value.toLowerCase().trim()))return ''
      return '<section class=comment><small>'+(i<list.length?'PRIVATE':'SHARED')+'</small><a href="'+esc(safeURL(l.url))+'" target=_blank rel="noopener noreferrer">'+esc(l.title)+' ↗</a><p class=muted>'+esc(l.url)+'</p><p>'+esc(l.notes)+'</p><button type=button data-copy="'+i+'">Copy URL</button>'+(i<list.length?'<button type=button data-delete="'+i+'">Remove</button>':'')+'</section>'
    }).join('')||'<p class=muted>No links found.</p>'
  }
  search.oninput=draw
  draw()
  form.onsubmit=async e=>{
    e.preventDefault()
    const title=$('#linktitle').value.trim(),url=safeURL($('#linkurl').value),notes=$('#linknote').value.trim()
    if(!title||!url){status.textContent='Enter a title and a valid HTTP or HTTPS URL.';return}
    const button=form.querySelector('button')
    button.disabled=true
    try{
      if($('#visibility').value==='shared'){
        await api('submit',{title,url,notes})
        status.textContent='Submitted for review.'
      }else{
        if(list.some(l=>l.url===url)){status.textContent='Already saved.';return}
        list.unshift({title,url,notes});persist();status.textContent='Saved on this device.'
      }
      search.value='';form.reset();draw()
    }catch(e){status.textContent=e.message}
    finally{button.disabled=false}
  }
  container.onclick=async e=>{
    const {copy,delete:index}=e.target.dataset
    if(copy!==undefined){
      try{await navigator.clipboard.writeText([...list,...shared][copy].url);note('URL copied')}
      catch{note('Select the URL to copy it manually')}
    }
    if(index!==undefined){list.splice(+index,1);persist();draw()}
  }
  try{shared=await api('links');draw()}
  catch{status.textContent='Shared links unavailable. Private links still work.'}
}

function reset(){visible=48;q.value='';tab='Library';collection='';cat='All';sort='New';window.scrollTo(0,0)}
function browse(){visible=48;window.scrollTo(0,$('.hero').offsetHeight);paint()}
function hideSort(restore){
 const menu=$('.sortMenu')
 if(!menu?.open)return
 menu.open=false
 if(restore)menu.querySelector('summary').focus({preventScroll:true})
}
document.addEventListener('keydown',e=>{if(e.key==='Escape')hideSort(true)})
document.addEventListener('focusin',e=>{if(!e.target.closest('.sortMenu'))hideSort(false)})
document.addEventListener('click',e=>{
if(!e.target.closest('.sortMenu'))hideSort(false)
let b=e.target.closest('button');if(!b)return
let {tab:t,act,id,cats,sort:order,views,group}=b.dataset
if(b.id!='menu')$('nav').classList.remove('open')
if(t=='Links')return links()
if(t=='Upload')return upload()
if(t=='About')return popup('About the archive','<p>Guest uploads go to review. Contributor uploads publish immediately. Hearts are counted publicly. Hot ranks hearts from the last seven days. Comments publish immediately. Each item uses a separate random browser token. Bookmarks and private links stay on this device.</p>')
if(t=='Swipe'){queue=results.filter(x=>x.d);if(!queue.length)return note('No videos in this view');swipe=true;return show(queue[0])}
if(t=='Collections')return popup('Collections','<form>'+groups.map(g=>'<button type=button class=box data-group="'+esc(g)+'">'+esc(g)+' · '+items.filter(x=>x.group==g).length+'</button>').join('')+'</form>')
if(group){dlg.close();reset();collection=group;tab='Collections';return browse()}
if(t){reset();tab=t;return paint()}
if(cats||order||views){if(order)hideSort(true);cat=cats||cat;sort=order||sort;view=views||view;if(order=='Random')random=items.map(()=>Math.random());return browse()}
let x=items[id]
if(act=='close'&&!busy)dlg.close()
if(act=='next'||act=='prev')move(act=='next'?1:-1)
if(act=='heart')return heart(x)
if(act=='save'){x.s[act]=!x.s[act];refresh();if(act=='save')note(x.s.save?'Saved on this device':'Removed from Saved')}
if(act=='open'||act=='comment'){if(playing){if(swipe&&dlg.classList.contains('expanded'))return dlg.classList.remove('expanded');return commentFocus()};swipe=false;queue=results.slice();show(x,act=='comment')}
if(act=='reply'||act=='cancel'){setReply(act=='reply'?id:null);commentFocus()}
if(act=='remove')thread('remove',{comment:id})

})
q.oninput=browse
document.addEventListener('keydown',e=>{if(!playing||e.target.closest('textarea,input,video,[data-album]'))return;if(['ArrowRight','ArrowLeft','ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();move(['ArrowRight','ArrowDown'].includes(e.key)?1:-1)}})
let origin
dlg.addEventListener('touchstart',e=>{origin=playing&&swipe&&!e.target.closest('.detail,.comments,.row')?e.touches[0]:null},{passive:true})
dlg.addEventListener('touchend',e=>{if(!origin||!playing)return;let dy=origin.clientY-e.changedTouches[0].clientY;if(Math.abs(dy)>65&&Math.abs(dy)>Math.abs(origin.clientX-e.changedTouches[0].clientX))move(Math.sign(dy));origin=null})
$('#more').onclick=()=>{visible+=48;paint()}
loadCatalog()
if(location.pathname==='/upload')upload()
