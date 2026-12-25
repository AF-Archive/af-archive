export function gallery(thumbScript) {
  return `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><title>America First Archive</title>
<link rel="stylesheet" href="/gallery.css">
<body>
<header><button class="brand" data-tab="Library"><b>AF</b><span>ARCHIVE</span></button><nav></nav><button id="menu" aria-label="Menu"></button></header>
<section class="hero"><h1>America First Archive</h1><div class="stats"></div></section>
<div class="tools"><label class="search"><input type=search id=q placeholder="Search titles, tags or creators" aria-label="Search archive"></label><div class=cats></div><div class=sort></div><div class=views></div></div>
<main class="grid"><p role="status">Loading archive…</p></main><button class="box" id="more" hidden>Load more</button><div class="center muted"><button data-tab="About">About the archive</button></div>
<footer></footer><dialog></dialog><div popover=manual id=toast></div>
<script>
${thumbScript}
</script>
<script defer src="/gallery.js"></script></body></html>`
}
