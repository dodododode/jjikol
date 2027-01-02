// 폰 화면: 사진을 찍거나 골라서 올립니다.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getStorage, ref, uploadBytesResumable, uploadBytes, deleteObject }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";

import { ask, notify } from "./ui.js?v=52";
import { video } from "./video.js?v=54";

const APP = window.APP;
const $ = (id) => document.getElementById(id);
const bootMsg = $("bootMsg");
window.__booted = true;

document.querySelectorAll(".app-name").forEach((el) => (el.textContent = APP.name));
document.title = APP.name + " - 사진 올리기";

// ── 설정 확인 ─────────────────────────────
const configured = !String(APP.firebase.apiKey).startsWith("여기에");
let storage = null;
if (configured) {
  storage = getStorage(initializeApp(APP.firebase));
  storage.maxUploadRetryTime = 60000;
} else {
  bootMsg.textContent = "config.js에 Firebase 설정값을 넣어야 올리기가 됩니다. (사진 고르기와 미리보기는 지금도 됩니다)";
  bootMsg.hidden = false;
}

// ── 내 코드 ───────────────────────────────
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 헷갈리는 0,O,1,I 제외
function makeCode() {
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => ALPHABET[b % 32]).join("");
}
function loadCode() {
  try {
    let c = localStorage.getItem("code");
    if (!c || c.length !== 8) { c = makeCode(); localStorage.setItem("code", c); }
    return c;
  } catch (e) { return makeCode(); }
}
let code = loadCode();
const pretty = (c) => c.slice(0, 4) + "-" + c.slice(4);
function showCode() { $("code").textContent = pretty(code); $("doneCode").textContent = pretty(code); }
showCode();
$("pcUrl").textContent = new URL("./", location.href).href.replace(/^https?:\/\//, "");

// 코드 복사
$("copyCode").addEventListener("click", async () => {
  const text = pretty(code), btn = $("copyCode");
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
    // 예비 방식: 보이지 않는 입력칸에 넣어 복사
    try {
      const t = document.createElement("textarea");
      t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
      document.body.appendChild(t); t.select();
      ok = document.execCommand("copy"); t.remove();
    } catch (e2) {}
  }
  toast(ok ? "코드를 복사했어요" : "복사하지 못했어요");
});
// 코드 바꾸기 (코드가 다른 사람에게 알려졌을 때)
$("newCode").addEventListener("click", async (e) => {
  e.preventDefault();
  // 올리는 중에 바꾸면 사진이 두 코드로 나뉘므로, 다 올린 뒤에 바꾸게 합니다
  const sending = () => items.some((i) => i.state === "up" || i.state === "wait");
  if (sending()) { notify("사진을 다 올린 뒤에 코드를 바꿔 주세요."); return; }
  if (!(await ask({ title: "코드를 새로 바꿀까요?", msg: "바꾸면 PC에서도 새 코드를 다시 입력해야 하고, 이전 코드로 올린 사진은 이전 코드로만 볼 수 있습니다.", ok: "바꾸기" }))) return;
  code = makeCode();
  try { localStorage.setItem("code", code); } catch (e) {}
  showCode();
});

// ── 사진 목록 ─────────────────────────────
// state: ready(고름) → wait(대기) → up(올리는 중) → done(완료) / fail(실패)
const items = [];
let seq = 0;
const grid = $("grid");
const isFilm = (it) => it.kind === "video";
const locked = (it) => isFilm(it) && it.state === "ready" && !video.owned(); // 결제 전의 동영상: 목록에는 있지만 올라가지 않습니다
// "3장"(사진만) 또는 "4개"(동영상이 섞였을 때)
const amount = (n, list = items) => n + (list.some(isFilm) ? "개" : "장");

async function addFiles(fileList) {
  const files = Array.from(fileList || []); // 고르기 칸을 비우기 전에 먼저 옮겨 담습니다
  if (!files.length) return;
  const films = await Promise.all(files.map(video.looksLikeFilm));
  const refused = [];
  const room = APP.maxPhotos - items.filter((i) => i.state !== "done").length;
  if (files.length > room) refused.push(`한 번에 ${APP.maxPhotos}장까지 올릴 수 있습니다. 앞에서부터 ${Math.max(room, 0)}장만 추가합니다.`);
  files.slice(0, Math.max(room, 0)).forEach((file, i) => {
    // 동영상은 무료인 사진 길로는 절대 보내지 않습니다
    const kind = films[i] || video.typeOf(file) ? "video" : "photo";
    if (kind === "video") {
      const why = !video.enabled ? `${file.name}: 동영상은 여기서 올릴 수 없습니다.`
        : video.typeOf(file) ? video.refuse(file) : `${file.name}: 올릴 수 없는 동영상 형식입니다.`;
      if (why) { refused.push(why); return; }
    }
    const it = { id: ++seq, kind, file, state: "ready", pct: 0, err: "" };
    it.el = makeTile(it);
    grid.appendChild(it.el);
    items.push(it);
    thumbQueue.push(it);
  });
  if (refused.length) notify(refused.join("\n"));
  $("doneBox").hidden = true; $("doneBox").classList.remove("out");
  runThumbs();
  refresh();
  // 결제하지 않은 분이 동영상을 골랐을 때만 결제 안내를 띄웁니다. 닫아도 사진은 그대로 올릴 수 있습니다.
  if (!refused.length && items.some(locked)) video.askBuy();
}
// 결제하거나 환불되면 동영상 칸의 자물쇠를 바로 바꿉니다
video.onChange = () => refresh();
$("fileInput").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
$("camInput").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });

let tileSeq = 0, tileSeqTimer = 0;
function makeTile(it) {
  const el = document.createElement("div");
  el.className = "tile";
  // 고른 사진이 차례로 나타납니다 (많아도 0.4초 안에 끝나게)
  el.style.animationDelay = Math.min(tileSeq++, 10) * 35 + "ms";
  clearTimeout(tileSeqTimer); tileSeqTimer = setTimeout(() => { tileSeq = 0; }, 60);
  el.innerHTML = '<img alt=""><span class="num"></span><button class="x" type="button" aria-label="빼기">×</button><i class="fill"></i><span class="state"></span>';
  if (isFilm(it)) el.insertAdjacentHTML("beforeend", '<svg class="film" viewBox="0 0 48 48" aria-label="동영상"><rect x="4" y="12" width="28" height="24" rx="6"/><path d="M32 21l12-7v20l-12-7"/></svg>');
  el.querySelector(".x").addEventListener("click", async (e) => {
    e.stopPropagation();
    if (isFilm(it) && it.state === "up") { // 큰 동영상은 올리다가 멈출 수 있습니다
      if (!(await ask({ title: "이 동영상을 멈출까요?", msg: "여기까지 올린 부분은 지워집니다.", ok: "멈추기", cancel: "계속 올리기", danger: true }))) return;
      if (it.state !== "up") return; // 묻는 사이에 끝났으면 그대로 둡니다
      it.gone = true;
      if (it.stop) it.stop();
    } else if (it.state !== "ready" && it.state !== "fail") return;
    items.splice(items.indexOf(it), 1);
    el.remove();
    refresh();
  });
  el.addEventListener("click", () => {
    if (it.state === "fail") { if (it.tooBig) return; it.state = "wait"; refresh(); pump(); }
    else if (locked(it)) video.askBuy();
    else if (it.state === "ready" && !isFilm(it)) openEditor(it);
  });
  return el;
}

// 미리보기는 한 장씩 작게 만들어 메모리를 아낍니다.
const thumbQueue = [];
let thumbBusy = false;
async function runThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const it = thumbQueue.shift();
    const img = it.el.querySelector("img");
    if (isFilm(it)) {
      const pic = await video.firstFrame(it.file);
      if (pic) img.src = pic; else img.hidden = true;
      continue;
    }
    try {
      const bmp = await createImageBitmap(it.file, { resizeWidth: 240, resizeQuality: "low" });
      const c = document.createElement("canvas");
      c.width = bmp.width; c.height = bmp.height;
      c.getContext("2d").drawImage(bmp, 0, 0);
      if (bmp.close) bmp.close();
      img.src = c.toDataURL("image/jpeg", 0.6);
    } catch (e) {
      const url = URL.createObjectURL(it.file);
      img.onload = () => URL.revokeObjectURL(url);
      img.src = url;
    }
  }
  thumbBusy = false;
}

// ── 가리기: 올리기 전에 사진의 일부를 검게 덮습니다 ─────────────
// 가린 사진은 폰 안에서 새로 만들어지고, 그 사진만 서버로 올라갑니다.
const edCanvas = $("edCanvas");
let ed = null; // { it, src, w, h, rects:[{x,y,w,h}] (0~1 비율), cur }
// 사진 열기: 폰 브라우저에서 가장 잘 되는 방식(img)을 먼저 쓰고, 안 되면 다른 방식으로 한 번 더 시도합니다.
function loadPicture(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    const timer = setTimeout(() => { img.onload = img.onerror = null; fallback(); }, 8000);
    function fallback() {
      URL.revokeObjectURL(url);
      if (!window.createImageBitmap) { reject(new Error("load")); return; }
      createImageBitmap(file).then(resolve, reject);
    }
    img.onload = () => { clearTimeout(timer); resolve(img); setTimeout(() => URL.revokeObjectURL(url), 60000); };
    img.onerror = () => { clearTimeout(timer); fallback(); };
    img.src = url;
  });
}
let edOpening = false, edSeq = 0; // edSeq: 여는 중에 취소하면, 늦게 열린 사진을 버리기 위한 번호
async function openEditor(it) {
  if (edOpening || ed) return;
  edOpening = true;
  const seq = ++edSeq;
  // 누르자마자 화면을 먼저 띄워서, 눌렸다는 것을 바로 알 수 있게 합니다.
  $("editor").hidden = false;
  $("edTop").textContent = "사진을 여는 중…";
  edCanvas.width = 4; edCanvas.height = 3;
  try {
    const src = await loadPicture(it.file);
    if (seq !== edSeq) { if (src.close) src.close(); return; }
    const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
    if (!w || !h) throw new Error("size");
    const k = Math.min(1, 1600 / Math.max(w, h)); // 화면용은 작게
    edCanvas.width = Math.round(w * k); edCanvas.height = Math.round(h * k);
    ed = { it, src, w, h, rects: [], cur: null, sel: -1, hist: [] };
    drawEditor();
  } catch (e) {
    console.error(e);
    if (seq !== edSeq) return;
    $("editor").hidden = true;
    notify("이 사진은 열 수 없어 마스킹을 할 수 없습니다. (" + (e && e.message ? e.message : e) + ")");
  }
  edOpening = false;
}
function paintRects(ctx, cw, ch, rects) {
  ctx.fillStyle = "#000";
  rects.forEach((r) => ctx.fillRect(r.x * cw, r.y * ch, r.w * cw, r.h * ch));
}
// 화면에 보이는 크기 기준으로 손잡이 크기를 정합니다. (사진 크기와 상관없이 손가락에 맞게)
function edScale() { const b = edCanvas.getBoundingClientRect(); return { px: edCanvas.width / (b.width || 1), bw: b.width || 1, bh: b.height || 1 }; }
function corners(r) { return [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]; }
function drawEditor() {
  const ctx = edCanvas.getContext("2d"), cw = edCanvas.width, ch = edCanvas.height;
  ctx.drawImage(ed.src, 0, 0, cw, ch);
  paintRects(ctx, cw, ch, ed.cur ? ed.rects.concat([ed.cur]) : ed.rects);
  // 고른 네모: 노란 테두리와 네 모서리 손잡이 (화면에만 보이고, 올라가는 사진에는 들어가지 않습니다)
  const r = ed.rects[ed.sel];
  if (r) {
    const px = edScale().px;
    ctx.lineWidth = 3 * px; ctx.strokeStyle = "#ffd43b";
    ctx.strokeRect(r.x * cw, r.y * ch, r.w * cw, r.h * ch);
    corners(r).forEach(([x, y]) => {
      ctx.beginPath(); ctx.arc(x * cw, y * ch, 9 * px, 0, Math.PI * 2);
      ctx.fillStyle = "#ffd43b"; ctx.fill();
      ctx.lineWidth = 2 * px; ctx.strokeStyle = "#111"; ctx.stroke();
    });
  }
  $("edUndo").disabled = ed.hist.length === 0;
  $("edDel").disabled = !r;
  $("edDone").textContent = ed.rects.length ? `완료 (${ed.rects.length}곳)` : "완료";
  $("edTop").textContent = r ? "끌어서 옮기고, 노란 점을 끌어 크기를 바꾸세요"
    : (ed.rects.length ? "네모를 누르면 옮기거나 크기를 바꿀 수 있습니다" : "마스킹할 부분을 손가락으로 끌어 덮으세요");
}
function edPoint(e) {
  const b = edCanvas.getBoundingClientRect();
  return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) };
}
const cloneRects = (list) => list.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
const boxFrom = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
// drag: { mode: "new" | "move" | "resize", start, before, ... }
let drag = null;
edCanvas.addEventListener("pointerdown", (e) => {
  if (!ed || drag) return;
  try { edCanvas.setPointerCapture(e.pointerId); } catch (err) {}
  const p = edPoint(e), s = edScale(), hx = 26 / s.bw, hy = 26 / s.bh;
  const before = cloneRects(ed.rects);
  // 1) 고른 네모의 모서리를 잡았으면: 크기 바꾸기 (맞은편 모서리는 고정)
  const sel = ed.rects[ed.sel];
  if (sel) {
    const cs = corners(sel);
    for (let i = 0; i < 4; i++) {
      if (Math.abs(p.x - cs[i][0]) <= hx && Math.abs(p.y - cs[i][1]) <= hy) {
        drag = { mode: "resize", before, anchor: { x: cs[3 - i][0], y: cs[3 - i][1] }, changed: false };
        return;
      }
    }
  }
  // 2) 네모 안을 잡았으면: 그 네모를 고르고 옮기기
  for (let i = ed.rects.length - 1; i >= 0; i--) {
    const r = ed.rects[i];
    if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) {
      ed.sel = i;
      drag = { mode: "move", before, off: { x: p.x - r.x, y: p.y - r.y }, start: p, changed: false };
      drawEditor();
      return;
    }
  }
  // 3) 빈 곳이면: 새 네모 그리기
  ed.sel = -1;
  drag = { mode: "new", before, start: p };
  drawEditor();
});
edCanvas.addEventListener("pointermove", (e) => {
  if (!ed || !drag) return;
  const p = edPoint(e);
  if (drag.mode === "new") ed.cur = boxFrom(drag.start, p);
  else if (drag.mode === "move") {
    const r = ed.rects[ed.sel];
    if (Math.abs(p.x - drag.start.x) > 0.004 || Math.abs(p.y - drag.start.y) > 0.004) drag.changed = true;
    if (drag.changed) {
      r.x = Math.min(1 - r.w, Math.max(0, p.x - drag.off.x));
      r.y = Math.min(1 - r.h, Math.max(0, p.y - drag.off.y));
    }
  } else {
    const nb = boxFrom(drag.anchor, p);
    if (nb.w >= 0.02 && nb.h >= 0.02) { Object.assign(ed.rects[ed.sel], nb); drag.changed = true; }
  }
  drawEditor();
});
function edEnd() {
  if (!ed || !drag) return;
  if (drag.mode === "new") {
    if (ed.cur && ed.cur.w > 0.01 && ed.cur.h > 0.01) {
      ed.hist.push(drag.before);
      ed.rects.push(ed.cur);
      ed.sel = ed.rects.length - 1; // 방금 그린 네모를 바로 고쳐 쓸 수 있게 골라 둡니다
    }
    ed.cur = null;
  } else if (drag.changed) ed.hist.push(drag.before);
  drag = null;
  drawEditor();
}
edCanvas.addEventListener("pointerup", edEnd);
edCanvas.addEventListener("pointercancel", edEnd);
function closeEditor() { if (ed && ed.src.close) ed.src.close(); ed = null; drag = null; edSeq++; edOpening = false; $("editor").hidden = true; }
$("edUndo").addEventListener("click", () => {
  if (!ed || !ed.hist.length) return;
  ed.rects = ed.hist.pop(); ed.sel = -1; drawEditor();
});
$("edDel").addEventListener("click", () => {
  if (!ed || !ed.rects[ed.sel]) return;
  ed.hist.push(cloneRects(ed.rects));
  ed.rects.splice(ed.sel, 1); ed.sel = -1; drawEditor();
});
$("edCancel").addEventListener("click", closeEditor);
$("edDone").addEventListener("click", async () => {
  if (!ed) return;
  if (!ed.rects.length) { closeEditor(); return; }
  const cur = ed;
  $("edDone").disabled = true;
  try {
    // 원래 크기로 다시 그립니다. 폰이 다룰 수 있는 한도를 넘는 아주 큰 사진만 줄입니다.
    const k = Math.min(1, Math.sqrt(16000000 / (ed.w * ed.h)));
    const c = document.createElement("canvas");
    c.width = Math.round(ed.w * k); c.height = Math.round(ed.h * k);
    const ctx = c.getContext("2d");
    ctx.drawImage(ed.src, 0, 0, c.width, c.height);
    paintRects(ctx, c.width, c.height, ed.rects);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.92));
    if (ed !== cur) { $("edDone").disabled = false; return; } // 저장하는 사이에 취소했으면 그대로 둡니다
    if (!blob || !blob.size) throw new Error("empty");
    const name = (ed.it.file.name || "photo").replace(/\.[^.]+$/, "") + ".jpg";
    const it = ed.it;
    it.file = new File([blob], name, { type: "image/jpeg", lastModified: Date.now() });
    it.masked = true;
    thumbQueue.push(it); runThumbs();
    closeEditor();
    refresh();
    toast("마스킹을 저장했어요");
  } catch (e) {
    console.error(e);
    notify("마스킹한 사진을 만들지 못했습니다. 다시 시도해 주세요.");
  }
  $("edDone").disabled = false;
});

// 코드 공유: 앱에서는 앱의 공유 창을, 브라우저에서는 브라우저의 공유 창을 엽니다. 둘 다 없으면 버튼을 숨깁니다.
(() => {
  const btn = $("shareCode");
  const viaApp = () => window.JjikolApp && window.JjikolApp.share;
  if (!viaApp() && !navigator.share) return;
  btn.hidden = false;
  btn.addEventListener("click", async () => {
    const text = `찍올 코드: ${pretty(code)}\nPC에서 jjikol.kr 에 접속해 이 코드를 입력하면 사진을 받을 수 있어요.`;
    try {
      if (viaApp()) window.JjikolApp.share(text);
      else await navigator.share({ text });
    } catch (e) {} // 공유 창을 그냥 닫은 경우
  });
})();

// ── 작은 움직임 ───────────────────────────
// 진행 막대: 0~100
function setBar(pct) {
  const p = Math.max(0, Math.min(100, pct));
  $("barFill").style.transform = `scaleX(${p / 100})`;
  $("barFill").parentNode.classList.toggle("done", p >= 100);
}
// 토스트: 짧은 안내 문구가 서서히 나타났다 사라집니다
let toastTimer = 0;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 1800);
}

// ── 화면 갱신 ─────────────────────────────
const LABEL = { ready: "눌러서 마스킹", wait: "대기 중", done: "완료", fail: "실패 · 눌러서 재시도" };
const MAX_BYTES = 30 * 1024 * 1024; // 저장소 규칙과 같은 값 (storage.rules.txt)
function paint(it) {
  const el = it.el;
  el.className = "tile " + it.state;
  el.querySelector(".num").textContent = items.indexOf(it) + 1;
  el.querySelector(".x").hidden = !(it.state === "ready" || it.state === "fail" || (isFilm(it) && it.state === "up")); // 실패한 것도 뺄 수 있게
  el.classList.toggle("locked", locked(it));
  el.querySelector(".state").textContent = it.state === "up" ? Math.floor(it.pct) + "%"
    : it.state === "fail" && it.tooBig ? "30MB가 넘어요"
    : locked(it) ? "결제하면 올라가요"
    : isFilm(it) && it.state === "ready" ? video.size(it.file.size) : LABEL[it.state];
  el.querySelector(".fill").style.width = it.state === "up" ? it.pct + "%" : "0";
  let badge = el.querySelector(".mask");
  if (it.masked && !badge) { badge = document.createElement("span"); badge.className = "mask"; badge.textContent = "마스킹"; el.appendChild(badge); }
  el.title = it.err || "";
}
function refresh() {
  items.forEach(paint);
  const n = (s) => items.filter((i) => i.state === s).length;
  const lock = items.filter(locked).length;
  const total = items.length, done = n("done"), fail = n("fail"), ready = n("ready") - lock, busy = n("up") + n("wait");
  $("sumMain").textContent = `${amount(total)} 중 ${amount(done)} 완료`;
  $("sumSub").textContent = [lock ? `결제 전 동영상 ${lock}` : "", busy ? `올리는 중 ${busy}` : "", fail ? `실패 ${fail}` : "", ready ? `올리기 전 ${ready}` : ""].filter(Boolean).join(" · ");
  const sumPct = items.reduce((a, i) => a + (i.state === "done" ? 100 : i.state === "up" ? i.pct : 0), 0);
  setBar(total - lock ? sumPct / (total - lock) : 0);
  keepAwake(busy > 0); // 올리는 동안 화면이 꺼지지 않게
  // 사진을 골라 둔 동안에는 앱의 "당겨서 새로고침"을 꺼서, 실수로 사진이 사라지지 않게 합니다
  try { if (window.JjikolApp && window.JjikolApp.setRefreshable) window.JjikolApp.setRefreshable(total === 0); } catch (e) {}
  // 상황에 맞는 안내만 보여 줍니다
  $("hintLine").textContent = busy > 0 ? "올리는 동안에는 화면을 켜 두세요. 다른 앱으로 가면 멈출 수 있습니다."
    : fail > 0 ? "실패 이유: " + items.find((i) => i.state === "fail").err
    : items.some((i) => i.state === "ready" && !isFilm(i)) ? "사진을 누르면 마스킹할 수 있습니다." : "";
  $("hintLine").hidden = !$("hintLine").textContent;

  const ub = $("uploadBtn");
  ub.disabled = !(ready || (lock && !busy)) || !configured;
  ub.classList.toggle("loading", busy > 0 && !ready); // 올리는 중: 빙글빙글 표시
  if (busy > 0 && !ready) ub.innerHTML = '<i class="spin" aria-hidden="true"></i>올리는 중…';
  else if (ready) ub.textContent = lock ? `동영상 빼고 ${ready}장 올리기` : `${amount(ready)} 올리기`;
  else ub.textContent = lock ? "결제하고 동영상 올리기" : "올리기";
  $("retryBtn").hidden = !fail || busy > 0;
  $("retryBtn").textContent = `실패한 ${amount(fail)} 다시 올리기`;
  $("queuePanel").hidden = total === 0;
  document.body.classList.toggle("has-items", total > 0); // 사진이 있으면 선택 버튼을 작게

  // 모두 끝났을 때: 결과를 알려주고, 실패가 없으면 목록을 비웁니다.
  const finished = total > 0 && busy === 0 && ready === 0;
  if (finished && done > 0 && !announced) {
    announced = true;
    $("doneTitle").textContent = fail
      ? `${amount(done)} 올렸고, ${amount(fail)} 실패했습니다. 확인을 누른 뒤 빨간 칸을 눌러 다시 올리세요.`
      : lock ? `${amount(done, items.filter((i) => i.state === "done"))} 올렸습니다. 동영상 ${lock}개는 결제 전이라 남겨 두었습니다.`
      : `${amount(done)} 모두 올렸습니다.`;
    $("doneIcon").textContent = fail ? "!" : "✓";
    $("doneIcon").className = fail ? "check warn" : "check";
    $("doneBox").hidden = false;
    $("doneOk").focus();
  }
  if (finished && !fail) setTimeout(() => {
    // 다 올린 것만 목록에서 비웁니다. 결제 전이라 남겨 둔 동영상은 그대로 둡니다
    if (!items.some((i) => i.state === "done") || items.some((i) => i.state === "up" || i.state === "wait" || i.state === "fail")) return;
    for (let k = items.length - 1; k >= 0; k--) if (items[k].state === "done") items.splice(k, 1)[0].el.remove();
    refresh();
  }, 1100);
}

// 올리는 동안 화면 꺼짐 방지. 앱에서는 앱에 알리고, 브라우저에서는 브라우저 기능을 씁니다.
let awake = null, wakeLock = null;
function keepAwake(on) { // 처음 한 번은 꼭 알려서, 올리다가 화면이 새로 열렸을 때 앱에 남은 "올리는 중" 상태를 풉니다
  if (on === awake) return;
  awake = on;
  try { if (window.JjikolApp && window.JjikolApp.keepScreenOn) window.JjikolApp.keepScreenOn(on); } catch (e) {}
  try {
    if (on && navigator.wakeLock) navigator.wakeLock.request("screen").then((l) => { wakeLock = l; if (!awake) { l.release(); wakeLock = null; } }).catch(() => {});
    if (!on && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  } catch (e) {}
}
// 다른 앱에 다녀오면 브라우저의 화면 유지가 풀리므로, 돌아왔을 때 다시 겁니다.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && awake && !wakeLock && navigator.wakeLock) {
    navigator.wakeLock.request("screen").then((l) => { wakeLock = l; }).catch(() => {});
  }
});

let announced = false; // 알림창은 한 번 올릴 때마다 한 번만
$("doneOk").addEventListener("click", () => {
  const box = $("doneBox");
  box.classList.add("out"); // 닫힐 때는 짧게 사라집니다
  setTimeout(() => { box.hidden = true; box.classList.remove("out"); }, 140);
});

// ── 올리기 ────────────────────────────────
const MAX_PARALLEL = 3, MAX_TRIES = 3;
let running = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeName = (n) => (n || "photo.jpg").replace(/[^\w.\-가-힣]/g, "_").slice(-80);

function pump() {
  if (items.some((i) => i.state === "wait")) announced = false;
  while (running < MAX_PARALLEL) {
    // 동영상은 하나가 여러 조각으로 동시에 올라가므로, 한 번에 하나씩만 올립니다
    const film = items.some((i) => isFilm(i) && i.state === "up");
    const it = items.find((i) => i.state === "wait" && !(film && isFilm(i)));
    if (!it) break;
    runOne(it);
  }
}
async function runOne(it) {
  running++;
  it.state = "up"; it.pct = 0; it.err = "";
  paint(it);
  try {
    if (isFilm(it) && !video.owned()) throw Object.assign(new Error("not-purchased"), { code: "not-purchased" });
    if (isFilm(it)) await video.upload(it, code, () => { paint(it); refreshBar(); });
    else await uploadWithRetry(it);
    it.state = "done";
    setTimeout(() => it.el.classList.add("gone"), 600);
    setTimeout(() => it.el.remove(), 1000);
  } catch (e) {
    it.state = "fail";
    it.err = isFilm(it) ? video.explain(e) : explain(e);
    if (isFilm(it) && !it.gone) notify(it.err, "동영상을 올리지 못했어요");
  }
  running--;
  refresh();
  pump();
}
// 작은 미리보기 사진(긴 쪽 360px)을 만들어 원본 옆에 올립니다. 실패해도 원본 올리기에는 영향이 없습니다.
async function uploadPreview(file, objectName) {
  try {
    const src = await loadPicture(file);
    const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
    const k = Math.min(1, 360 / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.7));
    if (!blob || !blob.size) return;
    await uploadBytes(ref(storage, `u/${code}/_t_${objectName}.jpg`), blob, { contentType: "image/jpeg" });
  } catch (e) { console.warn("미리보기 올리기 실패", e); }
}
async function uploadWithRetry(it) {
  let lastErr;
  if (isFilm(it)) throw new Error("not-photo"); // 혹시라도 동영상이 여기로 오면 멈춥니다
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      if (!it.file.size) throw new Error("empty-file");
      if (it.file.size >= MAX_BYTES) { it.tooBig = true; throw new Error("too-big"); }
      const path = `u/${code}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName(it.file.name)}`;
      const r = ref(storage, path);
      const task = uploadBytesResumable(r, it.file, {
        contentType: it.file.type || "image/jpeg",
        contentDisposition: "attachment; filename*=UTF-8''" + encodeURIComponent(it.file.name || "photo.jpg"),
        customMetadata: { originalName: it.file.name || "photo.jpg" }
      });
      await new Promise((resolve, reject) => {
        task.on("state_changed", (s) => {
          it.pct = s.totalBytes ? (s.bytesTransferred / s.totalBytes) * 100 : 0;
          paint(it); refreshBar();
        }, reject, resolve);
      });
      // 서버에 저장된 크기가 원본과 같은지 확인 (0바이트 저장 방지)
      const saved = Number(task.snapshot.metadata.size);
      if (saved !== it.file.size) {
        await deleteObject(r).catch(() => {});
        throw new Error("size-mismatch");
      }
      await uploadPreview(it.file, r.name); // PC 목록이 빨리 뜨도록 작은 미리보기도 올립니다
      return;
    } catch (e) {
      lastErr = e;
      const c = e.code || e.message;
      if (c === "storage/unauthorized" || c === "empty-file" || c === "too-big") break; // 다시 해도 같은 결과
      if (attempt < MAX_TRIES) await sleep(1500 * attempt);
    }
  }
  throw lastErr;
}
let barTimer = 0;
function refreshBar() { // 진행 막대만 가볍게 갱신
  if (barTimer) return;
  barTimer = setTimeout(() => {
    barTimer = 0;
    const sumPct = items.reduce((a, i) => a + (i.state === "done" ? 100 : i.state === "up" ? i.pct : 0), 0);
    const n = items.filter((i) => !locked(i)).length;
    setBar(n ? sumPct / n : 0);
  }, 150);
}
function explain(e) {
  const c = e.code || e.message || "";
  if (c === "empty-file") return "사진 파일이 비어 있습니다.";
  if (c === "too-big") return "한 장에 30MB까지 올릴 수 있습니다. 이 사진은 ×를 눌러 빼 주세요.";
  if (c === "size-mismatch") return "올라간 크기가 원본과 달라 취소했습니다.";
  if (c === "storage/unauthorized") return "올릴 수 없는 파일입니다. 사진만 올릴 수 있습니다.";
  if (c === "storage/retry-limit-exceeded") return "인터넷이 불안정합니다.";
  if (c === "storage/quota-exceeded") return "저장 공간 한도를 넘었습니다.";
  return "올리지 못했습니다. (" + c + ")";
}

$("uploadBtn").addEventListener("click", () => {
  if (items.some(locked) && items.every((i) => locked(i) || i.state === "done")) { video.askBuy(); return; }
  items.forEach((i) => { if (i.state === "ready" && !locked(i)) i.state = "wait"; });
  refresh(); pump();
});
$("retryBtn").addEventListener("click", () => {
  items.forEach((i) => { if (i.state === "fail") i.state = "wait"; });
  refresh(); pump();
});

// 올리는 중에 화면을 닫으려 하면 경고
window.addEventListener("beforeunload", (e) => {
  if (items.some((i) => i.state === "up" || i.state === "wait")) { e.preventDefault(); e.returnValue = ""; }
});
refresh();
