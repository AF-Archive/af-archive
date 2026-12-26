import { xTick, xRoute, xPanel } from './x.mjs'
import { cleanup, removeItem } from './cleanup.mjs'
import { manageKeys, uploader } from './contributors.mjs'
import { community } from './community.mjs'
import { xPlayer, gallery, enableAlbums } from './gallery.mjs'
import { catalog, xInfo } from "./catalog.mjs";

const CATEGORIES = ["Edits", "Memes", "Photos", "Clips", "GIFs"];

// Christmas look: "auto" shows it all December (US Eastern time) and removes it
// by itself on January 1. Use "on" or "off" to override that.
const CHRISTMAS = "auto";

// Limits. Uploads with the correct password are not limited.
const MB = 1024 * 1024;
const GB = 1024 * MB;
const LIMITS = {
  wrongPasswords: 10,            // per visitor, every 15 minutes
  guestFileSize: 500 * MB,       // biggest single file without a password
  guestFilesPerDay: 20,          // per visitor
  guestBytesPerDay: 2 * GB,      // per visitor
  allGuestsBytesPerDay: 5 * GB,  // everyone without a password, combined
};
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const PART_SIZE = 10 * MB;       // must match chunkSize on the upload page

// The only file types accepted and served. The content type always comes from
// this list, never from the uploader, so nobody can host a web page here.
const MEDIA_TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", heic: "image/heic", heif: "image/heif",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm",
};

function getExtension(filename) {
  const ext = String(filename).split(".").pop().toLowerCase();
  return Object.hasOwn(MEDIA_TYPES, ext) ? ext : null;
}

function unsupportedType() {
  return new Response("Unsupported file type. Use " + Object.keys(MEDIA_TYPES).join(", "), { status: 415 });
}

// Creates the tables the limits need, and clears out old rows.
let tablesReady = null;
function prepareTables(env) {
  tablesReady ??= (async () => {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS uploads (r2_key TEXT PRIMARY KEY, upload_id TEXT NOT NULL, size INTEGER NOT NULL, trusted INTEGER NOT NULL, created_at INTEGER NOT NULL)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS review_sessions (ticket TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)").run();
    await env.DB.prepare("DELETE FROM limits WHERE expires_at <= ?").bind(Date.now()).run();
    await env.DB.prepare("DELETE FROM uploads WHERE created_at <= ?").bind(Date.now() - 7 * DAY).run();
  })().catch(err => {
    tablesReady = null; // try again on the next request
    throw err;
  });
  return tablesReady;
}

// Identifies a visitor by IP. One IPv6 connection owns a whole /64 block of
// addresses, so only the first half of those is used.
function visitorId(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!ip.includes(":")) return ip;
  const [start, end] = ip.split("::");
  const groups = start ? start.split(":") : [];
  if (end !== undefined) {
    const tail = end ? end.split(":") : [];
    while (groups.length + tail.length < 8) groups.push("0");
    groups.push(...tail);
  }
  return groups.slice(0, 4).join(":");
}

// Derive a pseudonymous counter key without writing raw network addresses.
async function rateKey(request,env) {
  const secret=env.RATE_SECRET || env.ADMIN_PASSWORD;
  if (!secret) throw Error("Missing rate-limit secret");
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const digest=await crypto.subtle.sign("HMAC",key,enc.encode("archive-rate:"+visitorId(request)));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
}

// Adds to a counter in one step, so simultaneous requests can't slip past it.
// Returns 0 if within the limit, otherwise the milliseconds until it resets.
async function takeFromLimit(env, key, amount, max, period) {
  const now = Date.now();
  const row = await env.DB.prepare(
    "INSERT INTO limits (key, count, expires_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET " +
    "count = CASE WHEN limits.expires_at <= ? THEN excluded.count ELSE limits.count + excluded.count END, " +
    "expires_at = CASE WHEN limits.expires_at <= ? THEN excluded.expires_at ELSE limits.expires_at END " +
    "RETURNING count, expires_at"
  ).bind(key, amount, now + period, now, now).first();
  return row.count > max ? Math.max(1, row.expires_at - now) : 0;
}

async function giveBack(env, key, amount) {
  await env.DB.prepare("UPDATE limits SET count = MAX(0, count - ?) WHERE key = ?").bind(amount, key).run();
}

function tooMany(message, wait) {
  const minutes = Math.ceil(wait / MINUTE);
  const when = minutes > 90 ? Math.ceil(minutes / 60) + " hours" : minutes + " min";
  return new Response(message + " Try again in " + when + ".", {
    status: 429,
    headers: { "Retry-After": String(Math.ceil(wait / 1000)) },
  });
}

// "expected" is one password, or a list if any of several will do.
// Returns null if the password is right, otherwise the error to send back.
// The attempt is counted before checking and given back if it was right.
async function checkPassword(request, env, given, expected) {
  await prepareTables(env);
  const key = "password:" + await rateKey(request,env);
  const wait = await takeFromLimit(env, key, 1, LIMITS.wrongPasswords, 15 * MINUTE);
  if (wait) return tooMany("Too many wrong passwords.", wait);
  if (!given || ![].concat(expected).includes(given)) return new Response("Wrong password", { status: 401 });
  await giveBack(env, key, 1);
  return null;
}

// Counts a no-password upload. Returns null if allowed, otherwise the error.
async function checkGuestUpload(request, env, size) {
  if (size > LIMITS.guestFileSize) {
    return new Response("Files over " + LIMITS.guestFileSize / MB + " MB need the upload password.", { status: 413 });
  }
  await prepareTables(env);
  const visitor = await rateKey(request,env);
  const counters = [
    ["files:" + visitor, 1, LIMITS.guestFilesPerDay, "You have reached the daily number of uploads without a password."],
    ["bytes:" + visitor, size, LIMITS.guestBytesPerDay, "You have reached the daily upload size without a password."],
    ["bytes:everyone", size, LIMITS.allGuestsBytesPerDay, "The archive has reached its daily limit for uploads without a password."],
  ];
  for (let i = 0; i < counters.length; i++) {
    const [key, amount, max, message] = counters[i];
    const wait = await takeFromLimit(env, key, amount, max, DAY);
    if (wait) {
// Rejected uploads don't use up anyone's allowance
      for (const [usedKey, usedAmount] of counters.slice(0, i + 1)) await giveBack(env, usedKey, usedAmount);
      return tooMany(message, wait);
    }
  }
  return null;
}

function clip(value, max) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

async function saveThumb(env, id, thumb) {
  if (!thumb || typeof thumb === "string" || !thumb.size || thumb.size > 2 * 1024 * 1024) return null;
  const thumbKey = id + "-thumb.jpg";
  await env.MEDIA.put(thumbKey, thumb.stream(), { httpMetadata: { contentType: "image/jpeg" } });
  return thumbKey;
}


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/" || path === "/index.html" || path === "/upload") {
      return new Response(gallery(THUMB_JS), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if(path==='/auth/x/callback'||path==='/api/x-review'||path.startsWith('/submission/'))return xRoute(request,env,checkPassword)
    if (path === "/admin") {
      return new Response(renderAdmin(env.SITE_TITLE), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (path === "/api/contributors" && request.method === "POST") return manageKeys(request,env,checkPassword)
    if (path.startsWith('/api/community/')) {
      return community(request,env,async (action,password)=>{
        if(action==='admin')return checkPassword(request,env,password,env.ADMIN_PASSWORD)
        await prepareTables(env)
        const key='community:'+action+':'+await rateKey(request,env)
        const cap=action==='heart'?120:action==='submit'?6:30
        const delay=await takeFromLimit(env,key,1,cap,15*MINUTE)
        return delay?tooMany('Please try again later.',delay):null
      })
    }
    if (path === "/api/catalog"  && request.method === "GET") return catalog(url, env);

    if (path === "/api/list") {
      return handleList(env);
    }

    if (path === "/api/upload" && request.method === "POST") {
      return handleUpload(request, env);
    }

    if (path === "/api/multipart/start" && request.method === "POST") {
      return handleMultipartStart(request, env);
    }

    if (path === "/api/multipart/part" && request.method === "PUT") {
      return handleMultipartPart(request, env);
    }

    if (path === "/api/multipart/complete" && request.method === "POST") {
      return handleMultipartComplete(request, env);
    }

    if (path === "/api/cleanup" && request.method==="POST"){
      const data=await request.json()
      const denied=await checkPassword(request,env,data.password,env.ADMIN_PASSWORD)
      if(denied)return denied
      const {results}=await env.DB.prepare("SELECT object_key FROM archive_cleanup ORDER BY queued_at LIMIT 10").all()
      await cleanup(env,url.origin,results.map(r=>r.object_key))
      const {remaining}=await env.DB.prepare("SELECT count(*) AS remaining FROM archive_cleanup").first()
      return Response.json({remaining})
    }

    if (path === "/api/delete" && request.method === "POST") {
      return handleDelete(request, env);
    }

    if (path === "/api/edit" && request.method === "POST") {
      return handleEdit(request, env);
    }

    if (path === "/api/pending" && request.method === "POST") {
      return handlePending(request, env);
    }

    if (path === "/api/approve" && request.method === "POST") {
      return handleApprove(request, env);
    }

    if (path === "/api/missing-thumbs" && request.method === "POST") {
      return handleMissingThumbs(request, env);
    }

    if (path === "/api/thumb" && request.method === "POST") {
      return handleSetThumb(request, env);
    }

    if (path.startsWith("/item/")) {
      return handleItem(url, env);
    }

    if (path.startsWith("/media/")) {
      return handleMedia(request, url, env, ctx);
    }

    return new Response("Not found", { status: 404 });
  },
};

async function handleList(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, filename, r2_key, category, tags, description, title, creator, uploaded_at, thumb_key FROM media WHERE approved = 1 ORDER BY uploaded_at DESC LIMIT 300"
  ).all();
  return Response.json(results || []);
}

async function handleUpload(request, env) {
// The upload page sends anything over 50 MB in parts instead
  if (Number(request.headers.get("Content-Length")) > 60 * MB) {
    return new Response("File too large", { status: 413 });
  }
  const form = await request.formData();
  const password = form.get("password") || "";
  const {trusted:isTrusted,denied,contributor}=await uploader(request,env,password,checkPassword)
  if (denied) return denied

  const file = form.get("file");
  const category = form.get("category") || "";
  const tags = form.get("tags") || "";
  const description = form.get("description") || "";
  const title = clip(form.get("title"), 300).trim();
  const creator = form.get("creator") || "";
  const thumb = form.get("thumb");

  if (!file || typeof file === "string" || !file.size || file.size > 50*MB || !CATEGORIES.includes(category)) {
    return new Response("Bad request", { status: 400 });
  }

  if (!title) return new Response("Please add a title.", { status: 400 });
  const ext = getExtension(file.name);
  if (!ext) return unsupportedType();

  if (!isTrusted) {
    const denied = await checkGuestUpload(request, env, file.size);
    if (denied) return denied;
  }

  const id = crypto.randomUUID();
  const r2Key = id + "." + ext;

  await env.MEDIA.put(r2Key, file.stream(), {
    httpMetadata: { contentType: MEDIA_TYPES[ext] },
  });

  const thumbKey = await saveThumb(env, id, thumb);

  const approved = contributor
    ? Number(!!await env.DB.prepare("SELECT 1 FROM contributor_keys WHERE id=? AND revoked_at IS NULL").bind(contributor).first())
    : Number(isTrusted);
  await env.DB.prepare(
    "INSERT INTO media (id, filename, r2_key, category, tags, description, title, creator, uploaded_at, approved, thumb_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(id, r2Key, r2Key, category, clip(tags, 500), clip(description, 5000), clip(title, 300).trim(), clip(creator, 200), Date.now(), approved, thumbKey)
    .run();

  return Response.json({ ok: true, id, approved });
}

async function handleMultipartStart(request, env) {
  const form = await request.formData();
  const password = form.get("password") || "";
  const {trusted:isTrusted,denied,contributor}=await uploader(request,env,password,checkPassword)
  if (denied) return denied

  const size = Number(form.get("size"));
  const filename = form.get("filename");
  const category = form.get("category") || "";
  const tags = form.get("tags") || "";
  const description = form.get("description") || "";
  const title = clip(form.get("title"), 300).trim();
  const creator = form.get("creator") || "";

  if (!filename || !Number.isSafeInteger(size) || size > LIMITS.guestFileSize || size <= 0 || !CATEGORIES.includes(category)) {
    return new Response("Bad request", { status: 400 });
  }

  if (!title) return new Response("Please add a title.", { status: 400 });
  const ext = getExtension(filename);
  if (!ext) return unsupportedType();

  if (!isTrusted) {
    const denied = await checkGuestUpload(request, env, size);
    if (denied) return denied;
  }
  await prepareTables(env);

  const id = crypto.randomUUID();
  const r2Key = id + "." + ext;

  const multipart = await env.MEDIA.createMultipartUpload(r2Key, {
    httpMetadata: { contentType: MEDIA_TYPES[ext] },
  });

// Remembered so the parts can't add up to more than was allowed here
  await env.DB.prepare("INSERT INTO uploads (r2_key, upload_id, size, trusted, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(r2Key, multipart.uploadId, size, isTrusted && !contributor ? 1 : 0, Date.now())
    .run();
  if (contributor) {
    await env.DB.prepare("DELETE FROM multipart_contributors WHERE created_at < ?").bind(Date.now()-7*DAY).run()
    await env.DB.prepare("INSERT INTO multipart_contributors VALUES (?,?,?)").bind(r2Key,contributor,Date.now()).run()
  }

  return Response.json({
    uploadId: multipart.uploadId,
    key: r2Key,
    id,
    filename,
    category,
    tags,
    description,
    title,
    creator,
    isTrusted,
  });
}

async function handleMultipartPart(request, env) {
  const url = new URL(request.url);
  const key = url.searchParams.get("key");
  const uploadId = url.searchParams.get("uploadId");
  const partNumber = parseInt(url.searchParams.get("partNumber") || "1");

  if (!key || !uploadId) return new Response("Bad request", { status: 400 });

  await prepareTables(env);
  const upload = await env.DB.prepare("SELECT size FROM uploads WHERE r2_key = ? AND upload_id = ?").bind(key, uploadId).first();
  if (!upload) return new Response("Unknown upload", { status: 404 });

  const length = Number(request.headers.get("Content-Length"));
  const allowed = Math.min(PART_SIZE, upload.size - (partNumber - 1) * PART_SIZE);
  if (!(partNumber >= 1) || !(length > 0) || length > allowed) {
    return new Response("Part is larger than allowed", { status: 413 });
  }

  const multipart = env.MEDIA.resumeMultipartUpload(key, uploadId);
  const part = await multipart.uploadPart(partNumber, request.body);

  return Response.json({ etag: part.etag, partNumber });
}

async function handleMultipartComplete(request, env) {
  const form = await request.formData();
  const data = JSON.parse(form.get("data") || "{}");
  const thumb = form.get("thumb");
  const { key, uploadId, parts, filename, category, tags, description, title, creator } = data;

// Everything here comes from the browser, so check it again
  const match = /^([0-9a-f-]{36})\.([a-z0-9]+)$/.exec(key || "");
  if (!match || !getExtension(key) || !uploadId || !filename || !CATEGORIES.includes(category)) {
    return new Response("Bad request", { status: 400 });
  }
  if (!clip(title, 300).trim()) return new Response("Please add a title.", { status: 400 });
  if (getExtension(filename) !== match[2]) return unsupportedType();
  const id = match[1];

  await prepareTables(env);
  const upload = await env.DB.prepare("SELECT trusted FROM uploads WHERE r2_key = ? AND upload_id = ?").bind(key, uploadId).first();
  if (!upload) return new Response("Unknown upload", { status: 404 });

  const multipart = env.MEDIA.resumeMultipartUpload(key, uploadId);
  await multipart.complete(parts);

  const thumbKey = await saveThumb(env, id, thumb);

  // Revoked contributors' in-flight files go through review instead.
  const active = await env.DB.prepare("SELECT 1 FROM multipart_contributors p JOIN contributor_keys c ON c.id=p.contributor_id WHERE p.r2_key=? AND c.revoked_at IS NULL").bind(key).first()
  const approved = Number(!!active || (upload.trusted === 1 && env.ALLOW_LEGACY_UPLOAD === "yes"));
  await env.DB.prepare(
    "INSERT INTO media (id, filename, r2_key, category, tags, description, title, creator, uploaded_at, approved, thumb_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(id, key, key, category, clip(tags, 500), clip(description, 5000), clip(title, 300).trim(), clip(creator, 200), Date.now(), approved, thumbKey)
    .run();

  await env.DB.prepare("DELETE FROM multipart_contributors WHERE r2_key=?").bind(key).run()
  await env.DB.prepare("DELETE FROM uploads WHERE r2_key = ?").bind(key).run();

  return Response.json({ ok: true, id, approved });
}

async function handleDelete(request, env) {
  const data = await request.json();
  const { id, password } = data;

  const denied = await checkPassword(request, env, password, env.ADMIN_PASSWORD);
  if (denied) return denied;

  if (!id) return new Response("Bad request", { status: 400 });

  return removeItem(env,new URL(request.url).origin,id,1)
}

// Changes an item's details. Requires the admin password.
async function handleEdit(request, env) {
  const data = await request.json();
  const denied = await checkPassword(request, env, data.password, env.ADMIN_PASSWORD);
  if (denied) return denied;
  if (!data.id || !CATEGORIES.includes(data.category)) return new Response("Bad request", { status: 400 });
  if(data.categoryOnly){
    const old=await env.DB.prepare("SELECT title,creator,filename,id,r2_key FROM media WHERE id=? AND approved=1").bind(data.id).first()
    if(!old)return new Response("Missing",{status:404})
    const info=xInfo(old)
    const label={Photos:info?.photos.length>1?'Photo collection':'Photo',Edits:'Edit',Clips:'Clip',GIFs:'GIF',Memes:'Meme'}[data.category]
    const generated=info&&/^(Clip|Edit|Photo collection|Photo|GIF|Meme) from (@[a-zA-Z0-9_]+|X)( · [0-9]+:[0-9]{2})?$/.test(old.title)
    const title=generated?old.title.replace(/^[^ ]+( collection)?/,label):old.title
    const updated=await env.DB.prepare("UPDATE media SET category=?, title=? WHERE id=? AND approved=1 AND title IS ? AND category=? RETURNING title").bind(data.category,title,data.id,old.title,data.previous).first()
    return updated?Response.json(updated):new Response('Refresh and try again',{status:409})
  }
  const title = clip(data.title, 300).trim();
  if (!title) return new Response("Please add a title.", { status: 400 });

  const row = await env.DB.prepare(
    "UPDATE media SET title = ?, tags = ?, category = ?, creator = ?, description = ? WHERE id = ? RETURNING id"
  )
    .bind(title, clip(data.tags, 500), data.category, clip(data.creator, 200), clip(data.description, 5000), data.id)
    .first();
  if (!row) return new Response("Not found", { status: 404 });
  return Response.json({ ok: true });
}

async function handlePending(request, env) {
  const data = await request.json();
  const denied = await checkPassword(request, env, data.password, env.ADMIN_PASSWORD);
  if (denied) return denied;
  const { results } = await env.DB.prepare(
    "SELECT id, filename, r2_key, category, tags, description, title, creator, uploaded_at, thumb_key FROM media WHERE approved = 0 ORDER BY uploaded_at DESC LIMIT 100"
  ).all();
  // Short-lived access to pending previews, never put credentials in URLs.
  const ticket = crypto.randomUUID();
  await env.DB.prepare("DELETE FROM review_sessions WHERE expires_at <= ?").bind(Date.now()).run();
  await env.DB.prepare("INSERT INTO review_sessions VALUES (?, ?)").bind(ticket, Date.now()+15*MINUTE).run();
  return Response.json(results || [], {headers:{
    "Cache-Control":"private, no-store",
    "Set-Cookie":"af_review="+ticket+"; Path=/media/; HttpOnly; Secure; SameSite=Strict; Max-Age=900"
  }});
}

async function handleApprove(request, env) {
  const data = await request.json();
  const denied = await checkPassword(request, env, data.password, env.ADMIN_PASSWORD);
  if (denied) return denied;
  if (!data.id || !["approve", "reject"].includes(data.action)) return new Response("Bad request", { status: 400 });

  if (data.action === "reject") return removeItem(env,new URL(request.url).origin,data.id,0)
  const updated=await env.DB.prepare("UPDATE media SET approved = 1 WHERE id = ? AND approved = 0 RETURNING id").bind(data.id).first()
  if(!updated)return new Response("Item already reviewed. Reload pending uploads.",{status:409})
  return Response.json({ok:true})
}

// Lists items that still need a thumbnail. GIFs are left alone so they stay animated.
async function handleMissingThumbs(request, env) {
  const data = await request.json();
  const denied = await checkPassword(request, env, data.password, env.ADMIN_PASSWORD);
  if (denied) return denied;
  const { results } = await env.DB.prepare(
    "SELECT id, filename, r2_key FROM media WHERE approved = 1 AND thumb_key IS NULL AND r2_key NOT LIKE '%.x' ORDER BY uploaded_at DESC"
  ).all();
  return Response.json((results || []).filter(i => !/\.gif$/i.test(i.r2_key)));
}

async function handleSetThumb(request, env) {
  const form = await request.formData();
  const denied = await checkPassword(request, env, form.get("password"), env.ADMIN_PASSWORD);
  if (denied) return denied;
  const id = form.get("id");
  const row = await env.DB.prepare("SELECT id FROM media WHERE id = ?").bind(id).first();
  if (!row) return new Response("Not found", { status: 404 });

  const thumbKey = await saveThumb(env, row.id, form.get("thumb"));
  if (!thumbKey) return new Response("Bad request", { status: 400 });
  await env.DB.prepare("UPDATE media SET thumb_key = ? WHERE id = ?").bind(thumbKey, row.id).run();
  return Response.json({ ok: true });
}

// Safari and every iPhone browser only load video from servers that answer
// Range requests with 206 Partial Content, so that has to be handled here.
function parseRange(header) {
  const match = /^bytes=(\d*)-(\d*)$/.exec((header || "").trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) return { suffix: Number(match[2]) }; // "bytes=-500" is the last 500 bytes
  const offset = Number(match[1]);
  if (!match[2]) return { offset };
  const end = Number(match[2]);
  return end < offset ? null : { offset, length: end - offset + 1 };
}

function rangeNotSatisfiable(size) {
  return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
}

async function handleMedia(request, url, env, ctx) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }
  const key = url.pathname.slice("/media/".length);
  const row = await env.DB.prepare("SELECT approved FROM media WHERE r2_key = ? OR thumb_key = ? LIMIT 1").bind(key,key).first();
  if (!row) return new Response("Not found",{status:404});
  if (!row.approved) {
    const ticket = /(?:^|; *)af_review=([a-f0-9-]{36})(?:;|$)/.exec(request.headers.get("Cookie") || "")?.[1];
    if (!ticket) return new Response("Not found",{status:404});
    await prepareTables(env);
    const active = await env.DB.prepare("SELECT 1 FROM review_sessions WHERE ticket = ? AND expires_at > ?").bind(ticket,Date.now()).first();
    if (!active) return new Response("Not found",{status:404});
  }
  const ext = getExtension(key);
  const isVideo = !!ext && MEDIA_TYPES[ext].startsWith("video/");
  const range = parseRange(request.headers.get("Range"));

// Photos and thumbnails are kept in Cloudflare's cache. Videos are streamed
// from storage in pieces, which the cache can't store.
  const useCache = row.approved && request.method === "GET" && !range && !isVideo;
  const cacheKey = url.origin + url.pathname;
  if (useCache) {
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
  }

  let object;
  if (request.method === "HEAD") {
    object = await env.MEDIA.head(key);
  } else if (range) {
    try {
      object = await env.MEDIA.get(key, { range });
    } catch (err) {
// Storage rejects ranges that start past the end of the file
      const head = await env.MEDIA.head(key);
      if (head && (range.suffix === 0 || range.offset >= head.size)) return rangeNotSatisfiable(head.size);
      throw err;
    }
  } else {
    object = await env.MEDIA.get(key);
  }
  if (!object) return new Response("Not found", { status: 404 });

  const size = object.size;
  const headers = {
    "Content-Type": ext ? MEDIA_TYPES[ext] : "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
// Browsers keep files for a year, Cloudflare for a day
    "Cache-Control": row.approved ? "public, max-age=31536000, s-maxage=86400" : "private, no-store",
    "Accept-Ranges": "bytes",
    "ETag": object.httpEtag,
  };
  if (!ext) headers["Content-Disposition"] = "attachment";

  if (request.method === "HEAD") {
    headers["Content-Length"] = String(size);
    return new Response(null, { headers });
  }

  if (range) {
    const start = range.suffix === undefined ? range.offset : Math.max(0, size - range.suffix);
    if (start >= size) return rangeNotSatisfiable(size);
    const end = range.length === undefined ? size - 1 : Math.min(start + range.length, size) - 1;
    headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
    headers["Content-Length"] = String(end - start + 1);
    return new Response(object.body, { status: 206, headers });
  }

  headers["Content-Length"] = String(size);
  const response = new Response(object.body, { headers });
  if (useCache) ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
  return response;
}

// Browser code used by more than one page.
const SHARED_JS = `
// Makes text from uploaders safe to put inside HTML
function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
}
`;

// Browser code that makes thumbnails, used by the upload and admin pages.
const THUMB_JS = `
const VIDEO_NAME = /[.](mp4|m4v|webm|mov)$/i;

function waitForEvent(el, name) {
  return new Promise((resolve, reject) => {
    el.addEventListener(name, resolve, { once: true });
    el.addEventListener('error', () => reject(new Error('Video failed to load')), { once: true });
    setTimeout(() => reject(new Error('Timed out waiting for ' + name)), 20000);
  });
}

function isBlackFrame(ctx, canvas) {
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let total = 0;
  for (let i = 0; i < pixels.length; i += 4) total += pixels[i] + pixels[i + 1] + pixels[i + 2];
  return total / (pixels.length / 4 * 3) < 6;
}

// Returns a JPEG blob, or null if this browser can't decode the video.
async function generateVideoThumb(url) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.preload = 'auto';
  // iOS is unreliable at decoding frames for a video that isn't on the page
  video.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none';
  document.body.appendChild(video);

  try {
    const loaded = waitForEvent(video, 'loadeddata');
    video.src = url;
    video.load();
    // iOS ignores preload, but a muted inline play() makes it fetch frames
    const playing = video.play();
    if (playing) playing.catch(() => {});
    await loaded;
    video.pause();

    const scale = Math.min(1, 800 / video.videoWidth, 1600 / video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');

    // Safari can report a seek as done well before the frame can be drawn, which
    // gives a black image. Redraw until there is a picture, and try later points
    // in case the video really is black there (e.g. a fade-in).
    const duration = isFinite(video.duration) ? video.duration : 2;
    const deadline = Date.now() + 12000;
    for (const time of [Math.min(1, duration / 2), duration * 0.25, duration * 0.6]) {
      const seeked = waitForEvent(video, 'seeked');
      video.currentTime = time;
      await seeked;
      for (let attempt = 0; attempt < 15 && Date.now() < deadline; attempt++) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (!isBlackFrame(ctx, canvas)) {
          return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    return null;
  } catch (err) {
    console.warn('No video thumbnail', err);
    return null;
  } finally {
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
}

async function generateImageThumb(url) {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 800 / img.naturalWidth, 1600 / img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#111'; // JPEG has no transparency
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  } catch (err) {
    console.warn('No image thumbnail', err);
    return null;
  }
}

function generateThumb(url, filename) {
  if (/[.]gif$/i.test(filename)) return Promise.resolve(null); // keep GIFs animated
  return VIDEO_NAME.test(filename) ? generateVideoThumb(url) : generateImageThumb(url);
}
`;

function isChristmas() {
  if (CHRISTMAS !== "auto") return CHRISTMAS === "on";
  return new Date().toLocaleString("en-US", { timeZone: "America/New_York", month: "numeric" }) === "12";
}

const CHRISTMAS_CSS = `
  .header { background: linear-gradient(135deg, #5c0f14 0%, #1a0a0a 50%, #0f3d22 100%); }
  .lights { display: flex; justify-content: space-around; height: 20px; overflow: hidden; background: linear-gradient(#2f4a35, #2f4a35) top / 100% 2px no-repeat; }
  .lights i { flex: none; width: 9px; height: 13px; margin-top: 3px; border-radius: 40% 40% 50% 50%; background: var(--c); box-shadow: 0 0 9px 1px var(--c); animation: twinkle 2.4s ease-in-out infinite; }
  .lights i:nth-child(4n+1) { --c: #ff3b3b; }
  .lights i:nth-child(4n+2) { --c: #ffd23b; animation-delay: -0.6s; }
  .lights i:nth-child(4n+3) { --c: #3bd16f; animation-delay: -1.2s; }
  .lights i:nth-child(4n) { --c: #4aa8ff; animation-delay: -1.8s; }
  .snow { position: fixed; inset: 0; overflow: hidden; pointer-events: none; z-index: 5; }
  .snow i { position: absolute; top: -10px; border-radius: 50%; background: #fff; animation: snowfall linear infinite; }
  @keyframes twinkle { 50% { opacity: 0.35; } }
  @keyframes snowfall { to { transform: translate(30px, 105vh); } }
  @media (prefers-reduced-motion: reduce) { .lights i { animation: none; } .snow { display: none; } }
`;

function christmasLights() {
  return '\n<div class="lights" aria-hidden="true">' + "<i></i>".repeat(20) + "</div>";
}

function christmasSnow() {
  let flakes = "";
  for (let n = 0; n < 24; n++) {
    const size = 2 + (n % 4);
    const seconds = 9 + ((n * 5) % 11);
    flakes += `<i style="left:${(n * 37) % 100}%;width:${size}px;height:${size}px;opacity:${0.3 + (n % 3) * 0.15};animation-duration:${seconds}s;animation-delay:-${(n * 7) % 20}s"></i>`;
  }
  return '\n<div class="snow" aria-hidden="true">' + flakes + "</div>";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
}

// A page for one item, with the tags X and other sites use to build a preview.
async function handleItem(url, env) {
  const item = await env.DB.prepare(
    "SELECT id, filename, r2_key, category, tags, description, title, creator, thumb_key FROM media WHERE id = ? AND approved = 1"
  ).bind(url.pathname.replace("/item/", "")).first();
  if (!item) return new Response("Not found", { status: 404 });
  return new Response(renderItem(env.SITE_TITLE, item, url.origin), {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function renderItem(siteTitle, item, origin) {
  const title = escapeHtml(item.title || item.filename);
  const site = escapeHtml(siteTitle);
  const pageUrl = escapeHtml(origin + "/item/" + item.id);
  const file = "/media/" + escapeHtml(item.r2_key);
  const thumb = item.thumb_key ? "/media/" + escapeHtml(item.thumb_key) : "";
  const isVideo = (MEDIA_TYPES[getExtension(item.r2_key)] || "").startsWith("video/");
  const summary = escapeHtml(item.description || (item.category + (item.creator ? " by " + item.creator : "")));
  const external = item.r2_key===item.id+'.x' && xPlayer(item.id,xInfo(item));
  const preview = external ? "" : thumb || (isVideo ? "" : file);
  const media = external || (isVideo
    ? `<video controls playsinline preload="metadata"${thumb ? ` poster="${thumb}"` : ""} src="${file}${thumb ? "" : "#t=0.001"}"></video>`
    : `<img src="${file}" alt="${title}">`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title} – ${site}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${summary}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${site}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${summary}">
<meta property="og:url" content="${pageUrl}">
${preview ? `<meta property="og:image" content="${escapeHtml(origin)}${preview}">
<meta name="twitter:image" content="${escapeHtml(origin)}${preview}">` : ""}
<meta name="twitter:card" content="${preview ? "summary_large_image" : "summary"}">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${summary}">
<style>
  :root { --af-orange: #e85d04; --bg: #0a0a0a; --text: #f0f0f0; --muted: #888; }
  * { box-sizing: border-box; }
  body { background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, sans-serif; margin: 0; line-height: 1.5; }
  .container { max-width: 1000px; margin: 0 auto; padding: 24px 20px; }
  a { color: var(--af-orange); text-decoration: none; font-weight: 600; }
  a:hover { text-decoration: underline; }
  .media img, .media video { display: block; max-width: 100%; max-height: 80vh; margin: 20px auto; background: #111; border-radius: 8px; }
  .cat { display: inline-block; background: var(--af-orange); color: #000; font-size: 0.72rem; font-weight: 800; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.05em; }
  h1 { font-size: 1.5rem; margin: 8px 0; overflow-wrap: anywhere; }
  .muted { color: var(--muted); overflow-wrap: anywhere; }
  .actions { display: flex; gap: 20px; align-items: center; margin-top: 16px; }
  button { background: var(--af-orange); color: #000; border: none; padding: 10px 18px; border-radius: 6px; font-weight: 700; font-size: 0.95rem; cursor: pointer; }
${isChristmas() ? CHRISTMAS_CSS : ""}</style>
</head>
<body>${isChristmas() ? christmasLights() : ""}
<div class="container">
  <a href="/">← Back to archive</a>
  <div class="media">${media}</div>
  <div class="cat">${escapeHtml(item.category)}</div>
  <h1>${title}</h1>
  <div>${escapeHtml(item.description)}</div>
  <div class="muted">${escapeHtml(item.tags)}${item.creator ? " · by " + escapeHtml(item.creator) : ""}</div>
  <div class="actions"><button id="copy">Copy link</button>${external?'':'<a href="'+file+'" download>Download</a>'}</div>
</div>
<script>
${external?'('+enableAlbums.toString()+')(document);':''}
document.getElementById('copy').onclick = async (e) => {
  const link = location.origin + location.pathname;
  try {
    await navigator.clipboard.writeText(link);
    e.target.textContent = 'Copied!';
    setTimeout(() => { e.target.textContent = 'Copy link'; }, 2000);
  } catch (err) {
    prompt('Copy this link:', link);
  }
};
</script>
</body>
</html>`;
}

function renderAdmin(title) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Admin – ${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --af-orange: #e85d04; --bg: #0a0a0a; --text: #f0f0f0; }
  body { background: var(--bg); color: var(--text); font-family: system-ui, sans-serif; margin: 0; padding: 24px; }
  h1 { color: var(--af-orange); }
  .item { background: #141414; padding: 16px; margin: 16px 0; border-radius: 8px; border: 1px solid #222; }
  .preview { max-width: 100%; max-height: 320px; border-radius: 6px; margin-bottom: 12px; display: block; background: #111; }
  button { margin-right: 8px; padding: 6px 12px; border-radius: 4px; border: none; cursor: pointer; }
  .approve { background: #2d6a2d; color: white; }
  .reject { background: #6a2d2d; color: white; }
  input { padding: 8px; margin-bottom: 12px; background: #1a1a1a; color: white; border: 1px solid #333; }
</style>
</head>
<body>
<h1>Moderation</h1>
${title==='AF Archive preview'?'<p style="color:#ff9c82">PRIVATE PREVIEW · Test media only</p><p>Enter your separate admin password (ADMIN_PASSWORD) to review uploads.</p>':''}
<p><a href="/" style="color:var(--af-orange)">← Back</a></p>
<input type="password" id="pw" autocomplete="off" placeholder="Admin password">
<button onclick="loadPending()">Load pending</button>
<button id="missingBtn" onclick="generateMissing()">Generate missing thumbnails</button>
<p id="missingStatus"></p>
<button id="retryCleanup">Retry pending file removals</button><p id="cleanupStatus" role="status"></p><button id="keys">Contributor keys</button><div id="keyList"></div>${xPanel()}<button id="moderate">Review comments and links</button><div id="community"></div><script defer src="/moderate.js"></script><div id="list"></div><h2>Published media</h2><input id="lookup" aria-label="Search published media" maxlength="160"><label><input type="checkbox" id="xOnly" style="width:auto"> Imported from X</label> <button id="searchMedia">Search</button><div id="published"></div>
<script>${SHARED_JS}${THUMB_JS}
async function generateMissing() {
  const password = document.getElementById('pw').value;
  const button = document.getElementById('missingBtn');
  const status = document.getElementById('missingStatus');
  button.disabled = true;
  try {
    const res = await fetch('/api/missing-thumbs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    if (!res.ok) { alert(await res.text()); return; }
    const items = await res.json();
    const failed = [];
    for (let n = 0; n < items.length; n++) {
      status.textContent = 'Working on ' + (n + 1) + ' of ' + items.length + '. Keep this tab open and in front.';
      const thumb = await generateThumb('/media/' + items[n].r2_key, items[n].filename);
      let ok = false;
      if (thumb) {
        const fd = new FormData();
        fd.append('password', password);
        fd.append('id', items[n].id);
        fd.append('thumb', thumb, 'thumb.jpg');
        ok = (await fetch('/api/thumb', { method: 'POST', body: fd })).ok;
      }
      if (!ok) failed.push(items[n].filename);
    }
    status.textContent = !items.length ? 'Nothing is missing a thumbnail.'
      : 'Made ' + (items.length - failed.length) + ' of ' + items.length + '.' +
        (failed.length ? ' Could not do: ' + failed.join(', ') + '. Try again in Safari.' : '');
  } catch (err) {
    status.textContent = 'Stopped: ' + err.message + '. Click again to continue.';
  } finally {
    button.disabled = false;
  }
}

async function loadPending() {
  const password = document.getElementById('pw').value;
  const list = document.getElementById('list');
  document.getElementById('cleanupStatus').textContent='';
  if(!password){list.textContent='Enter your admin password first.';return}
  list.textContent='Loading pending uploads…';
  const res = await fetch('/api/pending', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  if (!res.ok) {
    const message=await res.text();
    list.textContent=message==='Wrong password'?'Admin password did not match. Use ADMIN_PASSWORD.':message.slice(0,180);
    return;
  }
  const items = await res.json();
  list.innerHTML = items.length ? '' : '<p>No pending uploads.</p>';
  items.forEach(i => {
    const isVideo = /\\.(mp4|m4v|webm|mov)$/i.test(i.filename);
    let preview = '';
    if (isVideo && i.thumb_key) {
      preview = '<video class="preview" controls playsinline preload="none" poster="/media/' + esc(i.thumb_key) + '" src="/media/' + esc(i.r2_key) + '"></video>';
    } else if (isVideo) {
      preview = '<video class="preview" controls playsinline preload="metadata" src="/media/' + esc(i.r2_key) + '#t=0.001"></video>';
    } else {
      // Show the thumbnail too: the uploader's browser made it, so it needs reviewing
      preview = '<img class="preview" src="/media/' + esc(i.r2_key) + '">' +
        (i.thumb_key ? 'Thumbnail:<img class="preview" style="max-height:100px" src="/media/' + esc(i.thumb_key) + '">' : '');
    }
    list.innerHTML += '<div class="item">' + preview +
      '<strong>' + esc(i.title || i.filename) + '</strong> (' + esc(i.category) + ')<br>' +
      esc(i.description) + (i.creator ? '<br>by ' + esc(i.creator) : '') + '<br>' +
      '<button class="approve" data-id="' + esc(i.id) + '" data-action="approve">Approve</button>' +
      '<button class="reject" data-id="' + esc(i.id) + '" data-action="reject">Reject</button></div>';
  });
}
document.addEventListener('click', async (e) => {
  if (!e.target.dataset.id) return;
  if (e.target.dataset.action==='reject'&&!confirm('Reject this pending item and delete its files?'))return;
  const password = document.getElementById('pw').value;
  const res = await fetch('/api/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, id: e.target.dataset.id, action: e.target.dataset.action })
  });
  if (res.ok) {
    e.target.closest('.item').remove()
    if((await res.json()).cleanupPending)document.getElementById('cleanupStatus').textContent='Removed from archive. File cleanup pending.'
  }
  else alert(await res.text());
});
</script>
</body>
</html>`;
}

