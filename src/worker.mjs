import { catalog } from "./catalog.mjs";

const CATEGORIES = ["Edits", "Memes", "Photos", "Clips"];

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
  const key = "password:" + visitorId(request);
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
  const visitor = visitorId(request);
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

// Deletes an item's files from storage and from this location's cache.
async function removeFiles(env, origin, row) {
  for (const key of [row.r2_key, row.thumb_key]) {
    if (!key) continue;
    await env.MEDIA.delete(key);
    await caches.default.delete(origin + "/media/" + key);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/" || path === "/index.html") {
      return new Response(renderGallery(env.SITE_TITLE), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (path === "/upload") {
      return new Response(renderUpload(env.SITE_TITLE), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (path === "/admin") {
      return new Response(renderAdmin(env.SITE_TITLE), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (path === "/api/catalog" && request.method === "GET") return catalog(url, env);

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
  const isTrusted = password !== "";
  if (isTrusted) {
    const denied = await checkPassword(request, env, password, env.UPLOAD_PASSWORD);
    if (denied) return denied;
  }

  const file = form.get("file");
  const category = form.get("category") || "";
  const tags = form.get("tags") || "";
  const description = form.get("description") || "";
  const title = clip(form.get("title"), 300).trim();
  const creator = form.get("creator") || "";
  const thumb = form.get("thumb");

  if (!file || typeof file === "string" || !CATEGORIES.includes(category)) {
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

  const approved = isTrusted ? 1 : 0;
  await env.DB.prepare(
    "INSERT INTO media (id, filename, r2_key, category, tags, description, title, creator, uploaded_at, approved, thumb_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(id, clip(file.name, 255), r2Key, category, clip(tags, 500), clip(description, 5000), clip(title, 300).trim(), clip(creator, 200), Date.now(), approved, thumbKey)
    .run();

  return Response.json({ ok: true, id, approved });
}

async function handleMultipartStart(request, env) {
  const form = await request.formData();
  const password = form.get("password") || "";
  const isTrusted = password !== "";
  if (isTrusted) {
    const denied = await checkPassword(request, env, password, env.UPLOAD_PASSWORD);
    if (denied) return denied;
  }

  const size = Number(form.get("size"));
  const filename = form.get("filename");
  const category = form.get("category") || "";
  const tags = form.get("tags") || "";
  const description = form.get("description") || "";
  const title = clip(form.get("title"), 300).trim();
  const creator = form.get("creator") || "";

  if (!filename || !Number.isSafeInteger(size) || size <= 0 || !CATEGORIES.includes(category)) {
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
    .bind(r2Key, multipart.uploadId, size, isTrusted ? 1 : 0, Date.now())
    .run();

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

  const approved = upload.trusted;
  await env.DB.prepare(
    "INSERT INTO media (id, filename, r2_key, category, tags, description, title, creator, uploaded_at, approved, thumb_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(id, clip(filename, 255), key, category, clip(tags, 500), clip(description, 5000), clip(title, 300).trim(), clip(creator, 200), Date.now(), approved, thumbKey)
    .run();

  await env.DB.prepare("DELETE FROM uploads WHERE r2_key = ?").bind(key).run();

  return Response.json({ ok: true, id, approved });
}

async function handleDelete(request, env) {
  const data = await request.json();
  const { id, password } = data;

  const denied = await checkPassword(request, env, password, env.ADMIN_PASSWORD);
  if (denied) return denied;

  if (!id) return new Response("Bad request", { status: 400 });

  const row = await env.DB.prepare("SELECT r2_key, thumb_key FROM media WHERE id = ?").bind(id).first();
  if (!row) return new Response("Not found", { status: 404 });

  await removeFiles(env, new URL(request.url).origin, row);
  await env.DB.prepare("DELETE FROM media WHERE id = ?").bind(id).run();

  return Response.json({ ok: true });
}

// Changes an item's details. Works with the upload or the admin password.
async function handleEdit(request, env) {
  const data = await request.json();
  const denied = await checkPassword(request, env, data.password, [env.UPLOAD_PASSWORD, env.ADMIN_PASSWORD]);
  if (denied) return denied;
  if (!data.id || !CATEGORIES.includes(data.category)) return new Response("Bad request", { status: 400 });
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
  return Response.json(results || []);
}

async function handleApprove(request, env) {
  const data = await request.json();
  const denied = await checkPassword(request, env, data.password, env.ADMIN_PASSWORD);
  if (denied) return denied;
  if (!data.id) return new Response("Bad request", { status: 400 });

  if (data.action === "reject") {
    const row = await env.DB.prepare("SELECT r2_key, thumb_key FROM media WHERE id = ?").bind(data.id).first();
    if (row) await removeFiles(env, new URL(request.url).origin, row);
    await env.DB.prepare("DELETE FROM media WHERE id = ?").bind(data.id).run();
  } else {
    await env.DB.prepare("UPDATE media SET approved = 1 WHERE id = ?").bind(data.id).run();
  }
  return Response.json({ ok: true });
}

// Lists items that still need a thumbnail. GIFs are left alone so they stay animated.
async function handleMissingThumbs(request, env) {
  const data = await request.json();
  const denied = await checkPassword(request, env, data.password, env.ADMIN_PASSWORD);
  if (denied) return denied;
  const { results } = await env.DB.prepare(
    "SELECT id, filename, r2_key FROM media WHERE thumb_key IS NULL ORDER BY uploaded_at DESC"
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
  const key = url.pathname.replace("/media/", "");
  const ext = getExtension(key);
  const isVideo = !!ext && MEDIA_TYPES[ext].startsWith("video/");
  const range = parseRange(request.headers.get("Range"));

// Photos and thumbnails are kept in Cloudflare's cache. Videos are streamed
// from storage in pieces, which the cache can't store.
  const useCache = request.method === "GET" && !range && !isVideo;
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
    "Cache-Control": "public, max-age=31536000, s-maxage=86400",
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
  const preview = thumb || (isVideo ? "" : file);
  const media = isVideo
    ? `<video controls playsinline preload="metadata"${thumb ? ` poster="${thumb}"` : ""} src="${file}${thumb ? "" : "#t=0.001"}"></video>`
    : `<img src="${file}" alt="${title}">`;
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
  <div class="actions"><button id="copy">Copy link</button><a href="${file}" download>Download</a></div>
</div>
<script>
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

function renderGallery(title) {
  const xmas = isChristmas();
  const catOptions = CATEGORIES.map(c => "<option>" + c + "</option>").join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='12' fill='%23000'/><ellipse cx='32' cy='40' rx='22' ry='18' fill='%235a8c3a'/><ellipse cx='28' cy='28' rx='8' ry='5' fill='%23fff'/><ellipse cx='42' cy='28' rx='8' ry='5' fill='%23fff'/><circle cx='29' cy='28' r='2.5' fill='%23000'/><circle cx='43' cy='28' r='2.5' fill='%23000'/><path d='M26 36 Q32 42 40 36' stroke='%23c48a5a' stroke-width='3' fill='none' stroke-linecap='round'/><path d='M22 48 Q18 58 26 56' fill='%235a8c3a'/></svg>">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --af-orange: #e85d04; --bg: #0a0a0a; --card: #141414; --text: #f0f0f0; --muted: #888; }
  * { box-sizing: border-box; }
  body { background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, sans-serif; margin: 0; line-height: 1.5; }
  .header { background: linear-gradient(135deg, #1a0a0a 0%, #0a0a0a 100%); border-bottom: 3px solid var(--af-orange); padding: 36px 24px 28px; }
  .header h1 { margin: 0; font-size: clamp(2.8rem, 9vw, 5rem); font-weight: 900; letter-spacing: -0.04em; color: #fff; line-height: 0.85; }
  .header h1 span { color: var(--af-orange); }
  .header p { margin: 10px 0 0; color: var(--muted); font-size: 1.1rem; }
  .container { max-width: 1400px; margin: 0 auto; padding: 28px 24px; }
  .toolbar { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; margin-bottom: 28px; }
  select, #search { background: #1e1e1e; color: var(--text); border: 1px solid #333; padding: 10px 16px; border-radius: 6px; font-size: 0.95rem; }
  #search { flex: 1; min-width: 200px; }
  .btn { background: var(--af-orange); color: #000; border: none; padding: 10px 18px; border-radius: 6px; font-weight: 700; text-decoration: none; display: inline-block; font-size: 0.95rem; }
  .btn:hover { filter: brightness(1.1); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 22px; }
  .card { background: var(--card); border-radius: 12px; overflow: hidden; border: 1px solid #222; transition: transform 0.15s ease, border-color 0.15s; position: relative; }
  .card:hover { transform: translateY(-4px); border-color: #3a3a3a; }
  .card img, .card video { width: 100%; height: 210px; object-fit: cover; background: #111; display: block; }
  .video-thumb { position: relative; cursor: pointer; }
  .play-icon { position: absolute; top: 80px; left: 50%; transform: translateX(-50%); width: 48px; height: 48px; background: rgba(0,0,0,0.55); border-radius: 50%; display: flex; align-items: center; justify-content: center; color: white; font-size: 22px; pointer-events: none; }
  .meta { padding: 14px 16px 18px; }
  .cat { display: inline-block; background: var(--af-orange); color: #000; font-size: 0.72rem; font-weight: 800; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; }
  .filename { font-weight: 600; margin-bottom: 4px; word-break: break-word; }
  .filename a { color: inherit; text-decoration: none; }
  .filename a:hover { text-decoration: underline; }
  #player { width: 100vw; height: 100vh; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: none; background: #000; color: var(--text); }
  #player[open] { display: flex; flex-direction: column; }
  #player video { flex: 1; min-height: 0; width: 100%; background: #000; }
  .player-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); background: var(--card); }
  .player-info { flex: 1 1 200px; min-width: 0; }
  #playerTitle { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #playerNote { color: var(--muted); font-size: 0.85rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .player-bar button { background: #2a2a2a; color: #fff; border: none; border-radius: 6px; padding: 10px 14px; font-size: 0.95rem; cursor: pointer; }
  .player-bar button:disabled { opacity: 0.35; cursor: default; }
  .player-bar label { display: flex; align-items: center; gap: 6px; font-size: 0.9rem; cursor: pointer; }
  .player-bar input { width: 18px; height: 18px; accent-color: var(--af-orange); }
  #editor { width: min(480px, calc(100vw - 32px)); background: var(--card); color: var(--text); border: 1px solid #333; border-radius: 12px; padding: 20px; }
  #editor::backdrop { background: rgba(0,0,0,0.75); }
  #editor h2 { margin: 0; font-size: 1.2rem; }
  #editor label { display: block; margin: 12px 0 4px; font-size: 0.9rem; }
  #editor input, #editor select, #editor textarea { width: 100%; background: #1e1e1e; color: var(--text); border: 1px solid #333; border-radius: 6px; padding: 10px; font: inherit; font-size: 1rem; }
  #editError { color: #ff6b6b; font-size: 0.9rem; min-height: 1.4em; margin: 10px 0; }
  #editor .btn { cursor: pointer; }
  #editor .plain { background: transparent; color: var(--muted); }
  #viewer { width: 100vw; height: 100vh; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: none; background: rgba(0,0,0,0.94); }
  #viewer img { width: 100%; height: 100%; object-fit: contain; display: block; cursor: zoom-out; }
  #viewer button { position: absolute; top: 12px; right: 12px; width: 44px; height: 44px; border: none; border-radius: 50%; background: rgba(60,60,60,0.8); color: #fff; font-size: 20px; cursor: pointer; }
  .desc, .tags { font-size: 0.85rem; color: var(--muted); }
  .download { display: inline-block; margin-top: 12px; color: var(--af-orange); font-size: 0.9rem; text-decoration: none; font-weight: 600; }
  .download:hover { text-decoration: underline; }
  .delete-btn { margin-left: 12px; background: transparent; border: 1px solid #555; color: #888; padding: 4px 10px; border-radius: 4px; font-size: 0.8rem; cursor: pointer; }
  .edit-btn { margin-left: 12px; background: transparent; border: 1px solid #555; color: #888; padding: 4px 10px; border-radius: 4px; font-size: 0.8rem; cursor: pointer; }
  .edit-btn:hover { border-color: var(--af-orange); color: var(--af-orange); }
  .delete-btn:hover { border-color: #c41e3a; color: #c41e3a; }
  .footer { margin-top: 48px; padding: 24px; text-align: center; color: var(--muted); font-size: 0.9rem; border-top: 1px solid #222; }
  .footer a { color: var(--af-orange); text-decoration: none; }
  .footer a:hover { text-decoration: underline; }
${xmas ? CHRISTMAS_CSS : ""}</style>
</head>
<body>
<div class="header">
  <h1>AMERICA <span>FIRST</span></h1>
  <p>${xmas ? "🎄 Merry Christmas! Unwrap our" : "Archive of"} edits, memes, photos, and clips</p>
</div>${xmas ? christmasLights() + christmasSnow() : ""}
<div class="container">
  <div class="toolbar">
    <input type="text" id="search" placeholder="Search title, tags, or creator…">
    <select id="catFilter"><option value="">All categories</option>${catOptions}</select>
    <a href="/upload" class="btn">${xmas ? "🎁 " : ""}Upload</a>
  </div>
  <div class="grid" id="grid">Loading…</div>
  <div class="footer">
${xmas ? "    🎄 Merry Christmas and thanks for being part of the archive!<br>\n" : ""}    Made and maintained by <a href="https://x.com/ThugGroyper" target="_blank" rel="noopener">@ThugGroyper</a>.<br>
    For inquiries or to support hosting costs, send a DM on X.
  </div>
</div>
<dialog id="viewer" aria-label="Photo"><img alt=""><button aria-label="Close">✕</button></dialog>
<dialog id="player" aria-labelledby="playerTitle">
  <video controls playsinline></video>
  <div class="player-bar">
    <div class="player-info"><div id="playerTitle"></div><div id="playerNote"></div></div>
    <label><input type="checkbox" id="autoplay"> Autoplay</label>
    <button id="playerPrev">Previous</button>
    <button id="playerNext">Next</button>
    <button id="playerClose">Close</button>
  </div>
</dialog>
<dialog id="editor" aria-labelledby="editHeading">
  <form id="editForm">
    <h2 id="editHeading">Edit details</h2>
    <label for="editTitle">Title</label>
    <input id="editTitle" name="title" required maxlength="300" pattern=".*[^ ].*" title="Add a title">
    <label for="editTags">Tags</label>
    <input id="editTags" name="tags" maxlength="500">
    <label for="editCategory">Category</label>
    <select id="editCategory" name="category" required>${catOptions}</select>
    <label for="editCreator">Made by</label>
    <input id="editCreator" name="creator" maxlength="200">
    <label for="editDescription">Description</label>
    <textarea id="editDescription" name="description" rows="3" maxlength="5000"></textarea>
    <label for="editPassword">Upload password</label>
    <input id="editPassword" name="password" type="password" required>
    <p id="editError" role="alert"></p>
    <button class="btn" type="submit" id="editSave">Save</button>
    <button class="btn plain" type="button" id="editCancel">Cancel</button>
  </form>
</dialog>
<script>${SHARED_JS}
let itemsById = {};
async function load() {
  try {
    const res = await fetch('/api/list');
    const items = await res.json();
    itemsById = Object.fromEntries(items.map(i => [i.id, i]));
    const filter = document.getElementById('catFilter').value;
    const q = (document.getElementById('search').value || '').toLowerCase();
    const grid = document.getElementById('grid');
    grid.innerHTML = '';
    items.filter(i => {
      if (filter && i.category !== filter) return false;
      if (q) {
        const hay = ((i.title || '') + ' ' + (i.tags || '') + ' ' + (i.creator || '') + ' ' + (i.filename || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).forEach(i => {
      const isVideo = /\\.(mp4|m4v|webm|mov)$/i.test(i.filename);
      let media = '';
      if (isVideo) {
        if (i.thumb_key) {
          media = '<div class="video-thumb" data-id="' + esc(i.id) + '"><img src="/media/' + esc(i.thumb_key) + '" loading="lazy"><div class="play-icon">▶</div></div>';
        } else {
          media = '<div class="video-thumb" data-id="' + esc(i.id) + '"><video preload="metadata" muted playsinline src="/media/' + esc(i.r2_key) + '#t=0.001"></video><div class="play-icon">▶</div></div>';
        }
      } else {
        // Small version in the grid; tapping it shows the original full screen
        media = '<a class="photo" href="/media/' + esc(i.r2_key) + '" target="_blank" rel="noopener"><img src="/media/' + esc(i.thumb_key || i.r2_key) + '" loading="lazy" decoding="async"></a>';
      }
      grid.innerHTML += '<div class="card">' + media +
        '<div class="meta"><div class="cat">' + esc(i.category) + '</div>' +
        '<div class="filename"><a href="/item/' + encodeURIComponent(i.id) + '">' + esc(i.title || i.filename) + '</a></div>' +
        '<div class="desc">' + esc(i.description) + '</div>' +
        '<div class="tags">' + esc(i.tags) + (i.creator ? ' · by ' + esc(i.creator) : '') + '</div>' +
        '<a class="download" href="/media/' + esc(i.r2_key) + '" download>Download</a>' +
        '<button class="edit-btn" data-id="' + esc(i.id) + '">Edit</button>' +
        '<button class="delete-btn" data-id="' + esc(i.id) + '">Delete</button></div></div>';
    });
    if (!grid.innerHTML) grid.innerHTML = '<p style="color:#666;grid-column:1/-1">No items yet.</p>';
  } catch (err) {
    document.getElementById('grid').innerHTML = '<p style="color:#c41e3a">Failed to load.</p>';
  }
}
document.getElementById('catFilter').onchange = load;
document.getElementById('search').oninput = load;
load();

// Edit an item's details. The password stays filled in until the page is reloaded.
const editor = document.getElementById('editor');
const editForm = document.getElementById('editForm');
const editError = document.getElementById('editError');
let editingId = null;
document.addEventListener('click', (e) => {
  if (!e.target.classList.contains('edit-btn')) return;
  const item = itemsById[e.target.dataset.id];
  if (!item) return;
  editingId = item.id;
  for (const name of ['title', 'tags', 'category', 'creator', 'description']) {
    editForm.elements[name].value = item[name] || '';
  }
  editError.textContent = '';
  editor.showModal();
});
document.getElementById('editCancel').onclick = () => editor.close();
editForm.onsubmit = async (e) => {
  e.preventDefault();
  const save = document.getElementById('editSave');
  save.disabled = true;
  editError.textContent = '';
  try {
    const res = await fetch('/api/edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: editingId, ...Object.fromEntries(new FormData(editForm)) })
    });
    if (!res.ok) { editError.textContent = await res.text(); return; }
    editor.close();
    await load();
  } catch (err) {
    editError.textContent = 'Could not save. Check your connection and try again.';
  } finally {
    save.disabled = false;
  }
};

// Tap a photo to see it full screen; tap again, ✕ or Esc closes it
const viewer = document.getElementById('viewer');
document.addEventListener('click', (e) => {
  const link = e.target.closest('.photo');
  if (!link || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  const img = viewer.querySelector('img');
  img.src = link.querySelector('img').src; // small version while the original loads
  viewer.showModal();
  const full = new Image();
  full.onload = () => { if (viewer.open && viewer.dataset.showing === link.href) img.src = link.href; };
  viewer.dataset.showing = link.href;
  full.src = link.href;
});
viewer.onclick = () => viewer.close();

// Tap a video to open the player, which carries on through the videos showing
// in the gallery. It reuses one video element on purpose: iPhones only let a
// video start by itself, with sound, on an element the viewer already started.
const player = document.getElementById('player');
const playerVideo = player.querySelector('video');
const playerNote = document.getElementById('playerNote');
const autoplay = document.getElementById('autoplay');
let queue = [];
let queueIndex = 0;
let skipTimer = null;

try { autoplay.checked = localStorage.getItem('autoplay') !== 'off'; } catch (err) { autoplay.checked = true; }
autoplay.onchange = () => {
  try { localStorage.setItem('autoplay', autoplay.checked ? 'on' : 'off'); } catch (err) {}
  if (!autoplay.checked) clearTimeout(skipTimer);
  showUpNext();
};

function itemName(item) { return item.title || item.filename; }

function showUpNext() {
  const next = queue[queueIndex + 1];
  playerNote.textContent = (queueIndex + 1) + ' of ' + queue.length +
    (next && autoplay.checked ? ' · Up next: ' + itemName(next) : '');
}

function playAt(index) {
  if (!queue[index]) return;
  clearTimeout(skipTimer);
  queueIndex = index;
  const item = queue[index];
  document.getElementById('playerTitle').textContent = itemName(item);
  document.getElementById('playerPrev').disabled = index === 0;
  document.getElementById('playerNext').disabled = index === queue.length - 1;
  showUpNext();
  if (item.thumb_key) playerVideo.poster = '/media/' + item.thumb_key;
  else playerVideo.removeAttribute('poster');
  playerVideo.src = '/media/' + item.r2_key;
  const playing = playerVideo.play();
  if (playing) playing.catch(() => {});
}

document.addEventListener('click', (e) => {
  const thumb = e.target.closest('.video-thumb');
  if (!thumb) return;
  const ids = Array.from(document.querySelectorAll('.video-thumb')).map(el => el.dataset.id);
  queue = ids.map(id => itemsById[id]);
  player.showModal();
  playAt(ids.indexOf(thumb.dataset.id));
});

playerVideo.addEventListener('ended', () => {
  if (player.open && autoplay.checked) playAt(queueIndex + 1);
});
playerVideo.addEventListener('error', () => {
  if (!player.open) return;
  const skip = autoplay.checked && queueIndex < queue.length - 1;
  playerNote.textContent = 'This browser cannot play this video.' + (skip ? ' Skipping to the next one…' : '');
  if (skip) skipTimer = setTimeout(() => playAt(queueIndex + 1), 3000);
});
document.getElementById('playerPrev').onclick = () => playAt(queueIndex - 1);
document.getElementById('playerNext').onclick = () => playAt(queueIndex + 1);
document.getElementById('playerClose').onclick = () => player.close();
player.addEventListener('close', () => {
  clearTimeout(skipTimer);
  playerVideo.pause();
  playerVideo.removeAttribute('src'); // stops the download
  playerVideo.load();
});

document.addEventListener('click', async (e) => {
  if (!e.target.classList.contains('delete-btn')) return;
  const id = e.target.dataset.id;
  const password = prompt('Admin password to delete:');
  if (!password) return;
  const res = await fetch('/api/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, password })
  });
  if (res.ok) {
    e.target.closest('.card').remove();
  } else {
    alert('Delete failed: ' + await res.text());
  }
});
</script>
</body>
</html>`;
}

function renderUpload(title) {
  const xmas = isChristmas();
  const catOptions = CATEGORIES.map(c => "<option>" + c + "</option>").join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Upload – ${title}</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='12' fill='%23000'/><ellipse cx='32' cy='40' rx='22' ry='18' fill='%235a8c3a'/><ellipse cx='28' cy='28' rx='8' ry='5' fill='%23fff'/><ellipse cx='42' cy='28' rx='8' ry='5' fill='%23fff'/><circle cx='29' cy='28' r='2.5' fill='%23000'/><circle cx='43' cy='28' r='2.5' fill='%23000'/><path d='M26 36 Q32 42 40 36' stroke='%23c48a5a' stroke-width='3' fill='none' stroke-linecap='round'/><path d='M22 48 Q18 58 26 56' fill='%235a8c3a'/></svg>">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --af-orange: #e85d04; --bg: #0a0a0a; --card: #141414; --text: #f0f0f0; --muted: #888; }
  * { box-sizing: border-box; }
  body { background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, sans-serif; margin: 0; line-height: 1.5; }
  .header { background: linear-gradient(135deg, #1a0a0a 0%, #0a0a0a 100%); border-bottom: 3px solid var(--af-orange); padding: 28px 24px 20px; }
  .header h1 { margin: 0; font-size: 2rem; font-weight: 800; letter-spacing: -0.02em; }
  .container { max-width: 560px; margin: 0 auto; padding: 32px 20px; }
  a { color: var(--af-orange); text-decoration: none; }
  a:hover { text-decoration: underline; }
  label { display: block; margin: 16px 0 6px; font-size: 0.9rem; font-weight: 500; }
  input, select, textarea { width: 100%; background: #1a1a1a; color: var(--text); border: 1px solid #333; padding: 12px; border-radius: 6px; font-size: 1rem; }
  input:focus, select:focus, textarea:focus { outline: none; border-color: var(--af-orange); }
  button { background: var(--af-orange); color: #000; border: none; padding: 14px 24px; border-radius: 6px; margin-top: 20px; font-weight: 700; font-size: 1rem; cursor: pointer; width: 100%; }
  button:hover { filter: brightness(1.08); }
  #progress { margin-top: 16px; height: 6px; background: #222; border-radius: 3px; overflow: hidden; display: none; }
  #progressBar { height: 100%; background: var(--af-orange); width: 0%; transition: width 0.2s; }
  #status { margin-top: 12px; min-height: 1.4em; color: var(--muted); }
  .footer { margin-top: 40px; padding-top: 20px; text-align: center; color: var(--muted); font-size: 0.9rem; border-top: 1px solid #222; }
  .footer a { color: var(--af-orange); text-decoration: none; }
${xmas ? CHRISTMAS_CSS : ""}</style>
</head>
<body>
<div class="header">
  <h1>${xmas ? "🎁 Put something under the tree" : "Upload"}</h1>
</div>${xmas ? christmasLights() + christmasSnow() : ""}
<div class="container">
  <p><a href="/">← Back to archive</a></p>
  <p style="background:#1a1a1a; border-left:3px solid var(--af-orange); padding:12px 14px; border-radius:4px; font-size:0.95rem; color:#ccc;">
    Keep uploads America First related. Admins will delete anything unaffiliated.<br>
    Leave the password blank to submit for review. Enter the password for instant upload.
  </p>
  <form id="form">
    <label>Password (optional – leave blank for moderation)</label>
    <input type="password" name="password">
    <label>Files (select one or more)</label>
    <input type="file" name="files" required accept="image/*,video/*" multiple>
    <p id="sizeNote" hidden style="color:#ffb27a; font-size:0.9rem; margin:8px 0 0"></p>
    <label>Category</label>
    <select name="category" required><option value="" disabled selected>Choose a category…</option>${catOptions}</select>
    <label>Title (required – applied to all)</label>
    <input type="text" name="title" required maxlength="300" pattern=".*[^ ].*" title="Add a title" placeholder="Short title for the video or edit">
    <label>Made by (optional – applied to all)</label>
    <input type="text" name="creator" placeholder="Username or name">
    <label>Tags (optional – applied to all)</label>
    <input type="text" name="tags" placeholder="nick, debate, meme">
    <label>Description (optional – applied to all)</label>
    <textarea name="description" rows="3"></textarea>
    <button type="submit">Upload</button>
  </form>
  <div id="progress"><div id="progressBar"></div></div>
  <p id="status"></p>
  <div class="footer">
${xmas ? "    🎄 Merry Christmas and thanks for being part of the archive!<br>\n" : ""}    Made and maintained by <a href="https://x.com/ThugGroyper" target="_blank" rel="noopener">@ThugGroyper</a>.<br>
    For inquiries or to support hosting costs, send a DM on X.
  </div>
</div>
<script>${THUMB_JS}
document.querySelector('input[name=files]').onchange = (e) => {
  const big = Array.from(e.target.files).filter(f => VIDEO_NAME.test(f.name) && f.size > 100 * 1024 * 1024);
  const note = document.getElementById('sizeNote');
  note.hidden = !big.length;
  note.textContent = big.map(f => f.name + ' is ' + Math.round(f.size / 1048576) + ' MB').join(', ') +
    '. That is fine, and it is stored at full quality. The upload may just take a while.';
};
document.getElementById('form').onsubmit = async (e) => {
  e.preventDefault();
  const status = document.getElementById('status');
  const progress = document.getElementById('progress');
  const progressBar = document.getElementById('progressBar');
  const form = e.target;
  const files = Array.from(form.files.files);
  const password = form.password.value;
  const category = form.category.value;
  const tags = form.tags.value;
  const description = form.description.value;
  const title = form.title.value;
  const creator = form.creator.value;

  if (!files.length) return;

  progress.style.display = 'block';
  let completed = 0;

  for (const file of files) {
    status.textContent = 'Uploading ' + file.name + ' (' + (completed + 1) + '/' + files.length + ')…';
    progressBar.style.width = Math.round((completed / files.length) * 100) + '%';

    status.textContent = 'Creating thumbnail for ' + file.name + '…';
    const localUrl = URL.createObjectURL(file);
    const thumbBlob = await generateThumb(localUrl, file.name);
    URL.revokeObjectURL(localUrl);
    status.textContent = 'Uploading ' + file.name + ' (' + (completed + 1) + '/' + files.length + ')…';

    const fd = new FormData();
    fd.append('password', password);
    fd.append('file', file);
    fd.append('category', category);
    fd.append('tags', tags);
    fd.append('description', description);
    fd.append('title', title);
    fd.append('creator', creator);
    if (thumbBlob) fd.append('thumb', thumbBlob, 'thumb.jpg');

    if (file.size > 50 * 1024 * 1024) {
      const ok = await uploadMultipart(file, password, category, tags, description, title, creator, thumbBlob, status, progressBar);
      if (!ok) return;
    } else {
      const res = await fetch('/api/upload', { method: 'POST', body: fd });
      if (!res.ok) {
        status.textContent = 'Failed on ' + file.name + ': ' + await res.text();
        return;
      }
    }
    completed++;
  }

  status.textContent = 'All ' + files.length + ' files uploaded!${xmas ? " Merry Christmas! 🎄" : ""}';
  progressBar.style.width = '100%';
  form.reset();
  setTimeout(() => { progress.style.display = 'none'; }, 2500);
};

async function uploadMultipart(file, password, category, tags, description, title, creator, thumbBlob, status, progressBar) {
  const startFd = new FormData();
  startFd.append('password', password);
  startFd.append('filename', file.name);
  startFd.append('size', file.size);
  startFd.append('category', category);
  startFd.append('tags', tags);
  startFd.append('description', description);
  startFd.append('title', title);
  startFd.append('creator', creator);

  const startRes = await fetch('/api/multipart/start', { method: 'POST', body: startFd });
  if (!startRes.ok) { status.textContent = 'Failed to start ' + file.name + ': ' + await startRes.text(); return false; }
  const { uploadId, key, id, filename } = await startRes.json();

  const chunkSize = 10 * 1024 * 1024;
  const parts = [];
  let uploaded = 0;

  for (let partNumber = 1; uploaded < file.size; partNumber++) {
    const start = uploaded;
    const end = Math.min(start + chunkSize, file.size);
    const chunk = file.slice(start, end);

    const partRes = await fetch('/api/multipart/part?key=' + encodeURIComponent(key) + '&uploadId=' + uploadId + '&partNumber=' + partNumber, {
      method: 'PUT',
      body: chunk,
    });
    if (!partRes.ok) { status.textContent = 'Part failed on ' + file.name; return false; }
    const part = await partRes.json();
    parts.push({ partNumber, etag: part.etag });
    uploaded = end;
  }

  const completeFd = new FormData();
  completeFd.append('data', JSON.stringify({ key, uploadId, parts, id, filename, category, tags, description, title, creator }));
  if (thumbBlob) completeFd.append('thumb', thumbBlob, 'thumb.jpg');
  const completeRes = await fetch('/api/multipart/complete', { method: 'POST', body: completeFd });

  if (!completeRes.ok) { status.textContent = 'Failed to complete ' + file.name; return false; }
  return true;
}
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
<p><a href="/" style="color:var(--af-orange)">← Back</a></p>
<input type="password" id="pw" placeholder="Admin password">
<button onclick="loadPending()">Load pending</button>
<button id="missingBtn" onclick="generateMissing()">Generate missing thumbnails</button>
<p id="missingStatus"></p>
<div id="list"></div>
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
  const res = await fetch('/api/pending', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  if (!res.ok) { alert(await res.text()); return; }
  const items = await res.json();
  const list = document.getElementById('list');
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
  const password = document.getElementById('pw').value;
  const res = await fetch('/api/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, id: e.target.dataset.id, action: e.target.dataset.action })
  });
  if (res.ok) e.target.closest('.item').remove();
  else alert(await res.text());
});
</script>
</body>
</html>`;
}

