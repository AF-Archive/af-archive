async function reviewCommunity(task='list',id=''){
  const box=document.getElementById('community')
  const password=document.getElementById('pw').value
  const res=await fetch('/api/community/moderate',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({password,task,id})})
  if(!res.ok){box.textContent='Unable to load community review.';return}
  const {comments,sources}=await res.json()
  box.replaceChildren()
  for(const [heading,rows] of [['Sources',sources],['Recent comments',comments]]){
    const label=document.createElement('h2')
    label.textContent=heading+' ('+rows.length+')'
    box.append(label)
    for(const row of rows){
      const card=document.createElement('div')
      card.className='item'
      const p=document.createElement('p')
      p.textContent=row.url?[row.approved?'Published':'Pending',row.title,row.url,row.notes].join(' · '):row.title+' · '+row.body
      card.append(p)
      function add(label,action){
        const b=document.createElement('button')
        b.textContent=label
        b.onclick=()=>{if(label==='Approve'||confirm('Remove this item?'))reviewCommunity(action,row.id)}
        card.append(b)
      }
      if(row.url&&!row.approved)add('Approve','approveSource')
      add('Remove',row.url?'removeSource':'removeComment')
      box.append(card)
    }
  }
}
document.getElementById('moderate').onclick=()=>reviewCommunity()

async function keys(action='list',id,label){
  const box=document.getElementById('keyList')
  const password=document.getElementById('pw').value
  const res=await fetch('/api/contributors',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({password,action,id,label})})
  if(!res.ok){box.textContent='Could not manage keys.';return}
  const result=await res.json()
  box.replaceChildren()
  if(result.code){
    const p=document.createElement('p')
    p.textContent='Copy now. This upload-only key will not be displayed again.'
    const field=document.createElement('input')
    field.value=result.code
    field.readOnly=true
    field.style.width='95%'
    field.onclick=()=>field.select()
    box.append(p,field)
    field.select()
  }
  const create=document.createElement('button')
  create.textContent='Create contributor key'
  create.onclick=()=>{
    const label=prompt('Private label (use a nickname, 60 characters max)')
    if(label?.trim())keys('create',null,label)
  }
  box.append(create)
  for(const row of result.keys){
    const item=document.createElement('p')
    item.textContent=row.label+' · '+new Date(row.created_at).toLocaleDateString()+' · '
    if(row.revoked_at)item.append('Revoked')
    else{
      const revoke=document.createElement('button')
      revoke.textContent='Revoke'
      revoke.onclick=()=>{if(confirm('Revoke upload access for '+row.label+'?'))keys('revoke',row.id)}
      item.append(revoke)
    }
    box.append(item)
  }
}
document.getElementById('keys').onclick=()=>keys()

const published=document.getElementById('published')
const filter=document.getElementById('lookup')
async function lookup(offset=0){
  const params=new URLSearchParams({q:filter.value.trim(),limit:24,offset})
  if(document.getElementById('xOnly').checked)params.set('source','x')
  const res=await fetch('/api/catalog?'+params)
  if(!res.ok){published.textContent='Search failed.';return}
  const {items,nextOffset}=await res.json()
  if(!offset)published.replaceChildren()
  for(const item of items){
    const card=document.createElement('details')
    card.className='item'
    const heading=document.createElement('summary')
    heading.textContent=(item.title||'Untitled')+' · '+item.id
    card.append(heading)
    const link=document.createElement('a')
    link.href=item.url
    link.target='_blank'
    link.rel='noopener'
    link.textContent='Open item ↗'
    card.append(link)
    const fields={}
    for(const field of ['title','category','creator','tags','description']){
      const label=document.createElement('p')
      label.textContent=field+' '
      const input=document.createElement(field==='category'?'select':'input')
      if(field==='category')for(const value of ['Edits','Memes','Photos','Clips','GIFs'])input.add(new Option(value,value))
      input.value=item[field]||''
      fields[field]=input
      label.append(input)
      card.append(label)
    }
    const status=document.createElement('span')
    for(const task of ['edit','delete']){
      const button=document.createElement('button')
      button.textContent=task==='edit'?'Save changes':'Delete permanently'
      button.onclick=async()=>{
        if(task==='delete'&&!confirm('Permanently delete '+heading.textContent+' and its stored files?'))return
        const changes=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value]))
        const password=document.getElementById('pw').value
        const result=await fetch('/api/'+task,{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...changes,id:item.id,password})})
        if(!result.ok){status.textContent='Change failed. Check the password and fields.';return}
        if(task==='delete'){wrap.remove();if((await result.json()).cleanupPending)cleanupNote.textContent='Removed from archive. File cleanup pending.'}
        else{select.value=item.category=changes.category;item.title=changes.title;heading.textContent=changes.title+' · '+item.id;status.textContent='Saved'}
      }
      card.append(button)
    }
    card.append(status)
    const wrap=document.createElement('section'),row=document.createElement('div')
    row.style.cssText='display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:18px'
    if(item.thumbnail){
      const img=document.createElement('img')
      img.src=item.thumbnail;img.alt='';img.loading='lazy';img.style.cssText='width:86px;height:56px;object-fit:cover;border-radius:4px'
      const view=link.cloneNode(false);view.append(img);view.setAttribute('aria-label','Open '+item.title);row.append(view)
    }
    const select=fields.category.cloneNode(true),notice=document.createElement('span')
    select.value=item.category;select.setAttribute('aria-label','Category for '+item.title)
    notice.setAttribute('role','status')
    select.onchange=async()=>{
      select.disabled=true;notice.textContent='Saving…'
      try{
        const res=await fetch('/api/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('pw').value,id:item.id,categoryOnly:true,previous:item.category,category:select.value})})
        if(!res.ok)throw Error()
        const saved=await res.json()
        if(fields.title.value===item.title)fields.title.value=saved.title
        item.title=saved.title;heading.textContent=item.title+' · '+item.id
        fields.category.value=item.category=select.value;notice.textContent='Saved'
      }catch{select.value=item.category;notice.textContent='Could not save. Check your password and refresh.'}
      finally{select.disabled=false}
    }
    row.append(select,notice);wrap.append(row,card);published.append(wrap)
  }
  if(nextOffset!=null){
    const button=document.createElement('button')
    button.textContent='More results'
    button.onclick=()=>{button.remove();lookup(nextOffset)}
    published.append(button)
  }else if(!items.length)published.textContent='No matches'
}
document.getElementById('xOnly').onchange=()=>lookup()
document.getElementById('searchMedia').onclick=()=>lookup()

const cleanupNote=document.getElementById('cleanupStatus')
document.getElementById('retryCleanup').onclick=async()=>{
  const password=document.getElementById('pw').value
  const res=await fetch('/api/cleanup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})})
  cleanupNote.textContent=res.ok?'Pending file removals: '+(await res.json()).remaining:'Cleanup failed. Check your password.'
}
