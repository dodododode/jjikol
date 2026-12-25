// 실제 서버 엔진(workerd)에서 돌려 보는 시험. 가짜 애플 인증서와 가짜 구글 열쇠를 만들어 씁니다.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";
import { Miniflare } from "miniflare";
import { build } from "esbuild";

const dir = mkdtempSync(join(tmpdir(), "jj-"));
const f = (n) => join(dir, n);
const ossl = (...a) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
const MB = 1024 * 1024, CODE = "ABCD2345", ORIGIN = "https://jjikol.kr";

function makeChain(p, { leafOid = "1.2.840.113635.100.6.11.1" } = {}) {
  const key = (n) => ossl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", `${p}${n}.key`);
  ["root", "mid", "leaf"].forEach(key);
  ossl("req", "-x509", "-new", "-key", `${p}root.key`, "-subj", "/CN=Root", "-days", "3650", "-out", `${p}root.pem`);
  const sign = (n, by, ext) => {
    writeFileSync(f(`${p}${n}.ext`), ext);
    ossl("req", "-new", "-key", `${p}${n}.key`, "-subj", `/CN=${n}`, "-out", `${p}${n}.csr`);
    ossl("x509", "-req", "-in", `${p}${n}.csr`, "-CA", `${p}${by}.pem`, "-CAkey", `${p}${by}.key`, "-CAcreateserial", "-days", "3000", "-extfile", `${p}${n}.ext`, "-out", `${p}${n}.pem`);
  };
  sign("mid", "root", "basicConstraints=CA:TRUE\n1.2.840.113635.100.6.2.1=DER:0500\n");
  sign("leaf", "mid", `${leafOid}=DER:0500\n`);
  const der = (n) => new crypto.X509Certificate(readFileSync(f(`${p}${n}.pem`))).raw;
  return { x5c: ["leaf", "mid", "root"].map((n) => der(n).toString("base64")), key: readFileSync(f(`${p}leaf.key`)), rootHash: crypto.createHash("sha256").update(der("root")).digest("hex") };
}
const u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jws(chain, over = {}) {
  const head = u({ alg: "ES256", x5c: chain.x5c }) + "." + u({ bundleId: "kr.jjikol.app", productId: "kr.jjikol.app.video", environment: "Production", originalTransactionId: "1000", signedDate: Date.now(), ...over });
  return head + "." + crypto.sign("sha256", Buffer.from(head), { key: chain.key, dsaEncoding: "ieee-p1363" }).toString("base64url");
}
const goog = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
function play(over = {}, key = goog.privateKey) {
  const data = JSON.stringify({ packageName: "kr.jjikol.app", productId: "video_upload", purchaseState: 0, purchaseToken: "tok1", ...over });
  return { platform: "android", data, signature: crypto.sign("RSA-SHA1", Buffer.from(data), key).toString("base64") };
}
const ios = (over, c = chain) => ({ platform: "ios", jws: jws(c, over) });

let mf, chain, mod, base;
before(async () => {
  chain = makeChain("a");
  await build({ entryPoints: ["src/index.js"], bundle: true, format: "esm", outfile: f("w.mjs"), external: ["node:*", "cloudflare:*"], platform: "neutral" });
  mod = await import(f("w.mjs"));
  mf = new Miniflare({
    modules: true, scriptPath: f("w.mjs"), modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], r2Buckets: ["BUCKET"],
    bindings: { ALLOWED_ORIGINS: ORIGIN, TOKEN_SECRET: "test", APPLE_ROOT_SHA256: chain.rootHash, GOOGLE_PLAY_PUBLIC_KEY: goog.publicKey.export({ format: "der", type: "spki" }).toString("base64") }
  });
  base = String(await mf.ready).replace(/\/$/, ""); // 실제 HTTP로 불러 봅니다
});
after(() => mf.dispose());

const call = (method, path, body, headers = {}) => fetch(base + path, { method, headers: { origin: ORIGIN, ...headers }, body: body && !(body instanceof Uint8Array) ? JSON.stringify(body) : body });
const start = (proof, over = {}) => call("POST", "/upload/start", { code: CODE, name: "한글 영상.mp4", size: 100, type: "video/mp4", proof, ...over });
async function upload(bytes, proof, over) {
  const s = await (await start(proof, { size: bytes.length, ...over })).json();
  const parts = [];
  for (let i = 0; i * s.partSize < bytes.length; i++) {
    const r = await call("PUT", `/upload/part?n=${i + 1}`, bytes.subarray(i * s.partSize, (i + 1) * s.partSize), { "x-upload-token": s.token });
    assert.equal(r.status, 200);
    parts.push(await r.json());
  }
  return { s, parts, fin: await call("POST", "/upload/finish", { token: s.token, parts }) };
}

test("올리고, 목록에 보이고, 똑같이 받고, 지워진다", async () => {
  const bytes = crypto.randomBytes(23 * MB);
  const { s, parts, fin } = await upload(bytes, ios());
  assert.equal(fin.status, 200);
  assert.equal((await call("POST", "/upload/finish", { token: s.token, parts })).status, 200); // 답이 끊겨 다시 물어도 됨
  assert.equal((await call("POST", "/upload/abort", { token: s.token })).status, 409); // 끝난 것은 취소로 되돌릴 수 없음
  const { items } = await (await call("GET", `/list?code=${CODE}`)).json();
  assert.equal(items.length, 1);
  assert.equal(items[0].name, "한글 영상.mp4");
  const r = await call("GET", `/file?code=${CODE}&id=${items[0].id}`);
  assert.equal(r.headers.get("access-control-allow-origin"), ORIGIN);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(bytes));
  assert.equal((await (await call("GET", "/list?code=ZZZZ2345")).json()).items.length, 0);
  await call("DELETE", `/file?code=${CODE}&id=${items[0].id}`);
  assert.equal((await call("GET", `/file?code=${CODE}&id=${items[0].id}`)).status, 404);
});

test("아이폰: 가짜·환불·다른 앱 구매는 막는다", async () => {
  assert.equal((await start(ios({ environment: "Sandbox" }))).status, 200);
  const other = makeChain("b"), noOid = makeChain("c", { leafOid: "1.2.3.4" });
  const good = jws(chain).split(".");
  const bad = {
    "환불됨": ios({ revocationDate: Date.now() }), "다른 상품": ios({ productId: "x" }), "다른 앱": ios({ bundleId: "x" }),
    "Xcode 시험 결제": ios({ environment: "Xcode" }), "다른 최상위 인증서": ios({}, other), "표시 없는 인증서": ios({}, noOid),
    "내용 바꿈": { platform: "ios", jws: [good[0], u({ bundleId: "kr.jjikol.app", productId: "kr.jjikol.app.video", environment: "Production", originalTransactionId: "9", signedDate: Date.now() }), good[2]].join(".") },
    "중간 인증서 바꿔치기": ios({}, { ...chain, x5c: [other.x5c[0], other.x5c[1], chain.x5c[2]], key: other.key }),
    "없음": undefined, "엉터리": { platform: "ios", jws: "a.b.c" }
  };
  for (const [why, p] of Object.entries(bad)) assert.equal((await start(p)).status, 402, why);
});

test("안드로이드: 진짜 구매만 받고, 대기 중 결제는 막는다", async () => {
  assert.equal((await start(play())).status, 200);
  const fake = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  for (const p of [play({ purchaseState: 4 }), play({ purchaseState: 1 }), play({ productId: "x" }), play({ packageName: "x" }), play({}, fake), { ...play(), data: play({ purchaseToken: "z" }).data }])
    assert.equal((await start(p)).status, 402);
});

test("크기와 하루 한도", async () => {
  const p = ios({ originalTransactionId: "limit" }), G = 1024 * MB;
  assert.equal((await start(p, { size: G + 1 })).status, 413);
  assert.equal((await start(p, { size: 0 })).status, 400);
  assert.equal((await start(p, { type: "image/png" })).status, 415);
  assert.equal((await start(p, { code: "../../etc" })).status, 400);
  const rs = await Promise.all(Array.from({ length: 3 }, () => start(p, { size: G })));
  const ok = rs.filter((r) => r.status === 200).length; // 동시에 시작해도 장부가 어긋나지 않음
  let more = 0, last;
  while ((last = await start(p, { size: G })).status === 200) more++;
  assert.equal(last.status, 429);
  assert.equal(ok + more, 5);
  const tok = (await rs.find((r) => r.status === 200).json()).token;
  assert.equal((await call("POST", "/upload/abort", { token: tok })).status, 200);
  await call("POST", "/upload/abort", { token: tok }); // 두 번 취소해도 한 번만 되돌림
  assert.equal((await start(p, { size: G })).status, 200);
  assert.equal((await start(p, { size: G })).status, 429);
});

test("허가증 위조와 조각 크기 속임수를 막는다", async () => {
  const s = await (await start(ios({ originalTransactionId: "tok" }), { size: 11 * MB })).json();
  const put = (n, len, token = s.token) => call("PUT", `/upload/part?n=${n}`, new Uint8Array(len), { "x-upload-token": token });
  assert.equal((await put(1, 100)).status, 400);
  assert.equal((await put(3, 100)).status, 400);
  assert.equal((await put(1, 10 * MB, s.token + "x")).status, 403);
  assert.equal((await put(1, 10 * MB, "")).status, 403);
  assert.equal((await call("POST", "/upload/finish", { token: s.token, parts: [] })).status, 400);
});

test("다른 사이트에는 열어 주지 않는다", async () => {
  const r = await call("GET", `/list?code=${CODE}`, undefined, { origin: "https://evil.example" });
  assert.equal(r.headers.get("access-control-allow-origin"), null);
});

test("하루가 지나면 지워진다", async () => {
  await upload(new Uint8Array(10), ios({ originalTransactionId: "old" }), { code: "QQQQ2345" });
  const BUCKET = await mf.getR2Bucket("BUCKET");
  const count = async () => (await BUCKET.list({ prefix: "v/QQQQ2345/" })).objects.length;
  await mod.cleanUp({ BUCKET }, Date.now() + 23 * 3600e3); assert.equal(await count(), 1);
  await mod.cleanUp({ BUCKET }, Date.now() + 25 * 3600e3); assert.equal(await count(), 0);
});
