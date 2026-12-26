export function xPlayer(key,info){
  if(!/^x-[0-9]{1,19}$/.test(key))return ''
  const url='https://x.com/i/status/'+key.slice(2)
  const src='https://platform.twitter.com/embed/Tweet.html?dnt=true&amp;theme=dark&amp;conversation=none&amp;id='+key.slice(2)
  const photos=info?.photos?.filter(u=>/^https:\/\/pbs\.twimg\.com\/[a-zA-Z0-9_.\/-]+$/.test(u))||[]
  const album=photos.length>1?'<div data-album style="text-align:center"><div style="display:flex;align-items:center;justify-content:center;gap:15px;padding:6px"><button type="button" style="padding:10px" aria-label="Previous photo" data-photo="-1">‹</button><small aria-live="polite">Photo 1 of '+photos.length+'</small><button type="button" style="padding:10px" aria-label="Next photo" data-photo="1">›</button></div><div tabindex="0" role="region" aria-label="Photo album" style="display:flex;overflow-x:auto;scroll-snap-type:x mandatory;width:100%">'+photos.map((u,i)=>'<img referrerpolicy="no-referrer" loading="eager" style="flex:0 0 100%;width:100%;height:55dvh;object-fit:contain;scroll-snap-align:start" alt="Photo '+(i+1)+' of '+photos.length+'" src="'+u+'">').join('')+'</div></div>':''
  return album+(album?'<details><summary>Original post on X</summary>':'')+'<iframe class="player" title="X post" allow="fullscreen; picture-in-picture" referrerpolicy="no-referrer" style="border:0;width:100%;height:72dvh;max-width:550px;margin:auto;display:block" src="'+src+'"></iframe>'+(album?'</details>':'')+'<a style="color:#ff625c;padding:8px 0" href="'+url+'" target="_blank" rel="noopener noreferrer">View original on X ↗</a><small>To stop automated replies, reply STOP to @TheAFArchive on X.</small>'
}
export function enableAlbums(document){
  function step(album,n){
    const rail=album.querySelector('[role=region]')
    const count=rail.children.length
    const i=Math.round(rail.scrollLeft/rail.clientWidth)
    rail.scrollLeft=((i+n+count)%count)*rail.clientWidth
  }
  document.addEventListener('scroll',e=>{
    const rail=e.target
    if(!rail.matches?.('[data-album] [role=region]'))return
    rail.closest('[data-album]').querySelector('small').textContent='Photo '+(1+Math.round(rail.scrollLeft/rail.clientWidth))+' of '+rail.children.length
  },true)
  document.addEventListener('click',e=>{
    const button=e.target.closest('[data-photo]')
    if(button)step(button.closest('[data-album]'),Number(button.dataset.photo))
  })
  document.addEventListener('keydown',e=>{
    const album=e.target.closest('[data-album]')
    if(!album||!['ArrowLeft','ArrowRight'].includes(e.key))return
    e.preventDefault()
    step(album,e.key==='ArrowLeft'?-1:1)
  })
}
export function gallery(thumbScript) {
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><title>America First Archive</title>
<link rel="stylesheet" href="/gallery.css">
<body>
<header><button class="brand" data-tab="Library"><b>AF</b><span>ARCHIVE</span></button><nav></nav><button id="menu" aria-label="Menu"></button></header>
<section class="hero"><h1>America First Archive</h1><div class="stats"></div></section>
<aside style="padding:10px var(--gap);border-bottom:1px solid var(--line);color:#d4d0ce;font-size:13px;line-height:1.5;text-align:center;text-wrap:balance">On X, reply to a public video, photo or GIF and tag <a href="https://x.com/TheAFArchive" target="_blank" rel="noopener noreferrer" style="color:#ff625c;font-weight:bold;text-decoration:underline;text-underline-offset:3px">@TheAFArchive</a>. Add <b>edit</b> or <b>meme</b> to choose a category. Eligible posts appear automatically.</aside><div class="tools"><label class="search"><input type=search id=q placeholder="Search titles, tags or creators" aria-label="Search archive"></label><div class=cats></div><details class="sortMenu"><summary aria-label="Sort archive" title="Sort archive"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 5h11m6 0h3M2 12h3m6 0h11M2 19h11m6 0h3"/><rect x="13" y="3" width="6" height="4" rx="2"/><rect x="5" y="10" width="6" height="4" rx="2"/><rect x="13" y="17" width="6" height="4" rx="2"/></svg><span id="sortName">New</span></summary><div class=sort role=group aria-label="Sort options"></div></details><div class=views></div></div>
<main class="grid"><p role="status">Loading archive…</p></main><button class="box" id="more" hidden>Load more</button><div class="center muted"><button data-tab="About">About the archive</button><p style="margin:12px auto 0;padding:16px 0 calc(16px + env(safe-area-inset-bottom));border-top:1px solid var(--line);line-height:1.8;text-wrap:balance">Made for the community by <a href="https://x.com/ThugGroyper" target="_blank" rel="noopener noreferrer" style="color:#ff625c;text-decoration:underline;text-underline-offset:3px">@ThugGroyper</a>.<br>America First did not create or endorse this archive.</p></div>
<footer></footer><dialog></dialog><div popover=manual id=toast></div>
<script>
${xPlayer.toString()}
;(${enableAlbums.toString()})(document);
${thumbScript}
</script>
<script defer src="/gallery.js"></script></body></html>`
}
