export function xPlayer(key){
  if(!/^x-[0-9]{1,19}$/.test(key))return ''
  const url='https://x.com/i/status/'+key.slice(2)
  const doc='<body style="margin:0;background:#080808;color:white"><blockquote class="twitter-tweet" data-theme="dark" data-dnt="true" data-align="center" data-conversation="none"><a style="color:white" href="'+url+'">Open video on X</a></blockquote><script async src="https://platform.twitter.com/widgets.js"></'+'script>'
  return '<iframe class="player" title="X video" allow="fullscreen; picture-in-picture" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" style="border:0;width:100%;height:65dvh" srcdoc="'+doc.replaceAll('"','&quot;')+'"></iframe><a style="color:#ff625c;padding:8px 0" href="'+url+'" target="_blank" rel="noopener noreferrer">View original on X ↗</a>'
}
export function gallery(thumbScript) {
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><title>America First Archive</title>
<link rel="stylesheet" href="/gallery.css">
<body>
<header><button class="brand" data-tab="Library"><b>AF</b><span>ARCHIVE</span></button><nav></nav><button id="menu" aria-label="Menu"></button></header>
<section class="hero"><h1>America First Archive</h1><div class="stats"></div></section>
<aside style="padding:10px var(--gap);border-bottom:1px solid var(--line);color:#d4d0ce;font-size:13px;line-height:1.5;text-align:center;text-wrap:balance">On X, reply to a public video with just <a href="https://x.com/TheAFArchive" target="_blank" rel="noopener noreferrer" style="color:#ff625c;font-weight:bold;text-decoration:underline;text-underline-offset:3px">@TheAFArchive</a>. Eligible videos appear automatically in Clips within a few minutes.</aside><div class="tools"><label class="search"><input type=search id=q placeholder="Search titles, tags or creators" aria-label="Search archive"></label><div class=cats></div><div class=sort></div><div class=views></div></div>
<main class="grid"><p role="status">Loading archive…</p></main><button class="box" id="more" hidden>Load more</button><div class="center muted"><button data-tab="About">About the archive</button><p style="margin:12px auto 0;padding:16px 0 calc(16px + env(safe-area-inset-bottom));border-top:1px solid var(--line);line-height:1.8;text-wrap:balance">Made for the community by <a href="https://x.com/ThugGroyper" target="_blank" rel="noopener noreferrer" style="color:#ff625c;text-decoration:underline;text-underline-offset:3px">@ThugGroyper</a>.<br>America First did not create or endorse this archive.</p></div>
<footer></footer><dialog></dialog><div popover=manual id=toast></div>
<script>
${xPlayer.toString()}
${thumbScript}
</script>
<script defer src="/gallery.js"></script></body></html>`
}
