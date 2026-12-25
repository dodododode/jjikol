// 찍올 동영상 서버: 결제한 사람만 동영상을 올릴 수 있고, 코드를 아는 사람이 PC에서 받습니다.
import { checkPurchase } from "./purchase.js";

const MB = 1024 * 1024;
const MAX_FILE = 1024 * MB;       // 동영상 1개 1GB
const MAX_DAY = 5 * 1024 * MB;    // 구매 1건당 하루 5GB
const PART = 10 * MB;                    // 10MB씩 나눠서 올립니다
const KEEP_MS = 24 * 3600 * 1000;        // 받지 않은 동영상은 하루 뒤 삭제
const TOKEN_MS = 6 * 3600 * 1000;        // 올리기 허가증이 유효한 시간

class Fail extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const isCode = (c) => /^[A-HJ-NP-Z2-9]{8}$/.test(c || "");
const isId = (s) => typeof s === "string" && /^\d{13}_[a-z0-9]{12}$/.test(s);

// ── 올리기 허가증: 서버만 만들 수 있는 서명된 글자 ─────────
const enc = new TextEncoder();
const b64 = (buf) => Buffer.from(buf).toString("base64url");
async function hmacKey(env) {
  if (!env.TOKEN_SECRET) throw new Fail(500, "not-configured");
  return crypto.subtle.importKey("raw", enc.encode(env.TOKEN_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function makeToken(data, env) {
  const body = b64(enc.encode(JSON.stringify(data)));
  return body + "." + b64(await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(body)));
}
async function readToken(token, env) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) throw new Fail(403, "bad-token");
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(env), Buffer.from(sig, "base64url"), enc.encode(body));
  if (!ok) throw new Fail(403, "bad-token");
  const t = JSON.parse(Buffer.from(body, "base64url").toString());
  if (t.exp < Date.now()) throw new Fail(403, "expired");
  return t;
}

// ── 하루 사용량: 구매마다 하루 한 장의 장부(q/날짜/구매번호)를 둡니다 ─────
const today = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // 한국 날짜
async function editLedger(env, key, change) {
  for (let i = 0; i < 6; i++) {
    const old = await env.BUCKET.get(key);
    const items = old ? await old.json() : {};
    if (change(items) === false) return;
    // 그사이 다른 요청이 장부를 고쳤으면 저장되지 않고, 다시 읽어서 시도합니다
    const saved = await env.BUCKET.put(key, JSON.stringify(items), {
      onlyIf: old ? { etagMatches: old.etag } : { etagDoesNotMatch: "*" }
    });
    if (saved) return;
  }
  throw new Fail(503, "busy");
}

// ── 올리기 ────────────────────────────────
async function start(req, env) {
  const b = await req.json().catch(() => ({}));
  const size = Number(b.size);
  if (!isCode(b.code)) throw new Fail(400, "bad-code");
  if (!Number.isInteger(size) || size <= 0) throw new Fail(400, "bad-size");
  if (size > MAX_FILE) throw new Fail(413, "too-big");
  if (!/^video\/[\w.+-]{1,60}$/.test(b.type || "")) throw new Fail(415, "not-video");
  const buyer = await checkPurchase(b.proof, env);
  if (!buyer) throw new Fail(402, "not-purchased");

  const rnd = Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => (x % 36).toString(36)).join("");
  const id = `${Date.now()}_${rnd}`;
  const ledger = `q/${today()}/${buyer}`;
  await editLedger(env, ledger, (items) => {
    const used = Object.values(items).reduce((a, n) => a + n, 0);
    if (used + size > MAX_DAY) throw new Fail(429, "day-limit");
    items[id] = size;
  });
  const key = `v/${b.code}/${id}`;
  const name = String(b.name || "video.mp4").slice(0, 120);
  const up = await env.BUCKET.createMultipartUpload(key, {
    httpMetadata: { contentType: b.type },
    customMetadata: { name: encodeURIComponent(name) }
  });
  const token = await makeToken({ key, id, up: up.uploadId, size, ledger, exp: Date.now() + TOKEN_MS }, env);
  return { token, partSize: PART };
}

async function part(req, env, url) {
  const t = await readToken(req.headers.get("x-upload-token"), env);
  const n = Number(url.searchParams.get("n"));
  const count = Math.ceil(t.size / PART);
  if (!Number.isInteger(n) || n < 1 || n > count) throw new Fail(400, "bad-part");
  const want = n < count ? PART : t.size - PART * (count - 1);
  if (Number(req.headers.get("content-length")) !== want || !req.body) throw new Fail(400, "bad-part");
  const done = await env.BUCKET.resumeMultipartUpload(t.key, t.up).uploadPart(n, req.body);
  return { partNumber: done.partNumber, etag: done.etag };
}

async function finish(req, env) {
  const b = await req.json().catch(() => ({}));
  const t = await readToken(b.token, env);
  let obj = await env.BUCKET.head(t.key); // 답이 끊겨 다시 물어본 경우에는 이미 끝나 있습니다
  if (!obj) {
    const parts = Array.isArray(b.parts) ? b.parts : [];
    if (parts.length !== Math.ceil(t.size / PART)) throw new Fail(400, "bad-parts");
    try {
      obj = await env.BUCKET.resumeMultipartUpload(t.key, t.up).complete(parts);
    } catch (e) { throw new Fail(409, "cannot-finish"); }
  }
  if (obj.size !== t.size) {
    await env.BUCKET.delete(t.key);
    throw new Fail(409, "size-mismatch");
  }
  return { ok: true };
}

// 올리다 그만두면 조각을 지우고 하루 사용량도 되돌립니다. 끝난 동영상에는 쓸 수 없습니다.
async function abort(req, env) {
  const b = await req.json().catch(() => ({}));
  const t = await readToken(b.token, env);
  if (await env.BUCKET.head(t.key)) throw new Fail(409, "already-done");
  await env.BUCKET.resumeMultipartUpload(t.key, t.up).abort();
  await editLedger(env, t.ledger, (items) => { if (!(t.id in items)) return false; delete items[t.id]; });
  return { ok: true };
}

// ── 받기 ──────────────────────────────────
async function list(env, url) {
  const code = url.searchParams.get("code");
  if (!isCode(code)) throw new Fail(400, "bad-code");
  const prefix = `v/${code}/`;
  const res = await env.BUCKET.list({ prefix, include: ["customMetadata"], limit: 500 });
  const items = res.objects
    .filter((o) => Date.now() - o.uploaded.getTime() < KEEP_MS)
    .map((o) => ({
      id: o.key.slice(prefix.length),
      name: decodeURIComponent(o.customMetadata?.name || "video.mp4"),
      size: o.size,
      time: o.uploaded.toISOString()
    }));
  return { items };
}
function fileKey(url) {
  const code = url.searchParams.get("code"), id = url.searchParams.get("id");
  if (!isCode(code) || !isId(id)) throw new Fail(400, "bad-request");
  return `v/${code}/${id}`;
}
async function download(env, url) {
  const obj = await env.BUCKET.get(fileKey(url));
  if (!obj) throw new Fail(404, "not-found");
  return new Response(obj.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(obj.size),
      "content-disposition": "attachment; filename*=UTF-8''" + (obj.customMetadata?.name || "video.mp4"),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

// ── 하루 지난 것 지우기 ─────────────────────
export async function cleanUp(env, now = Date.now()) {
  for (const [prefix, keep] of [["v/", KEEP_MS], ["q/", 2 * KEEP_MS]]) {
    let cursor;
    for (let i = 0; i < 20; i++) {
      const res = await env.BUCKET.list({ prefix, cursor });
      const old = res.objects.filter((o) => now - o.uploaded.getTime() >= keep).map((o) => o.key);
      if (old.length) await env.BUCKET.delete(old);
      if (!res.truncated) break;
      cursor = res.cursor;
    }
  }
}

async function route(req, env) {
  const url = new URL(req.url), at = req.method + " " + url.pathname;
  switch (at) {
    case "POST /upload/start": return start(req, env);
    case "PUT /upload/part": return part(req, env, url);
    case "POST /upload/finish": return finish(req, env);
    case "POST /upload/abort": return abort(req, env);
    case "GET /list": return list(env, url);
    case "GET /file": return download(env, url);
    case "DELETE /file": await env.BUCKET.delete(fileKey(url)); return { ok: true };
    default: throw new Fail(404, "not-found");
  }
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").includes(origin);
    const cors = allowed ? { "access-control-allow-origin": origin, vary: "Origin" } : { vary: "Origin" };
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors,
        "access-control-allow-methods": "GET,POST,PUT,DELETE",
        "access-control-allow-headers": "content-type,x-upload-token",
        "access-control-max-age": "86400" } });
    }
    let res;
    try {
      const out = await route(req, env);
      res = out instanceof Response ? out : Response.json(out, { headers: { "cache-control": "no-store" } });
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      res = Response.json({ error: e instanceof Fail ? e.code : "server-error" }, { status: e instanceof Fail ? e.status : 500 });
    }
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },
  async scheduled(_event, env) { await cleanUp(env); }
};
