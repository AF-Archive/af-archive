export function xPlayer(key,info){
  if(!/^x-[0-9]{1,19}$/.test(key))return ''
  const url='https://x.com/i/status/'+key.slice(2)
  const src='https://platform.twitter.com/embed/Tweet.html?dnt=true&amp;theme=dark&amp;conversation=none&amp;id='+key.slice(2)
  const photos=info?.photos?.filter(u=>/^https:\/\/pbs\.twimg\.com\/[a-zA-Z0-9_.\/-]+$/.test(u))||[]
  const album=photos.length>1?'<div style="text-align:center"><small>Swipe or scroll · '+photos.length+' photos</small><div tabindex="0" role="region" aria-label="Photo album" style="display:flex;overflow-x:auto;scroll-snap-type:x mandatory;width:100%">'+photos.map((u,i)=>'<img referrerpolicy="no-referrer" loading="lazy" style="flex:0 0 100%;width:100%;height:55dvh;object-fit:contain;scroll-snap-align:start" alt="Photo '+(i+1)+' of '+photos.length+'" src="'+u+'">').join('')+'</div></div>':''
  return album+(album?'<details><summary>Original post on X</summary>':'')+'<iframe class="player" title="X post" allow="fullscreen; picture-in-picture" referrerpolicy="no-referrer" style="border:0;width:100%;height:72dvh;max-width:550px;margin:auto;display:block" src="'+src+'"></iframe>'+(album?'</details>':'')+'<a style="color:#ff625c;padding:8px 0" href="'+url+'" target="_blank" rel="noopener noreferrer">View original on X ↗</a><small>To stop automated replies, reply STOP to @TheAFArchive on X.</small>'
}
export function gallery(thumbScript) {
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><title>America First Archive</title>
<link rel="stylesheet" href="/gallery.css">
<body>
<header><button class="brand" data-tab="Library"><b>AF</b><span>ARCHIVE</span></button><nav></nav><button id="menu" aria-label="Menu"></button></header>
<section class="hero"><h1>America First Archive</h1><div class="stats"></div></section>
<aside style="padding:10px var(--gap);border-bottom:1px solid var(--line);color:#d4d0ce;font-size:13px;line-height:1.5;text-align:center;text-wrap:balance">On X, reply to a public video, photo or GIF and tag <a href="https://x.com/TheAFArchive" target="_blank" rel="noopener noreferrer" style="color:#ff625c;font-weight:bold;text-decoration:underline;text-underline-offset:3px">@TheAFArchive</a>. Add <b>edit</b> or <b>meme</b> to choose a category. Eligible posts appear automatically.</aside><div class="tools"><label class="search"><input type=search id=q placeholder="Search titles, tags or creators" aria-label="Search archive"></label><div class=cats></div><div class=sort></div><div class=views></div></div>
<main class="grid"><p role="status">Loading archive…</p></main><button class="box" id="more" hidden>Load more</button><div class="center muted"><button data-tab="About">About the archive</button><p style="margin:12px auto 0;padding:16px 0 calc(16px + env(safe-area-inset-bottom));border-top:1px solid var(--line);line-height:1.8;text-wrap:balance">Made for the community by <a href="https://x.com/ThugGroyper" target="_blank" rel="noopener noreferrer" style="color:#ff625c;text-decoration:underline;text-underline-offset:3px">@ThugGroyper</a>.<br>America First did not create or endorse this archive.</p></div>
<footer></footer><dialog></dialog><div popover=manual id=toast></div>
<script>
${xPlayer.toString()}
${thumbScript}
</script>
<script defer src="/gallery.js"></script></body></html>`
}
