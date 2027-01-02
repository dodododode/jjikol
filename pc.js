// PC 화면: 코드를 입력해 사진을 받습니다. 제대로 받은 사진은 서버에서 바로 지웁니다.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getStorage, ref, listAll, getMetadata, getDownloadURL, deleteObject, getBlob }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { makeZip } from "./zip.js";
import { ask, notify } from "./ui.js?v=52";

const APP = window.APP;
const $ = (id) => document.getElementById(id);
window.__booted = true;
$("bootMsg").hidden = true; // 늦게라도 불러왔으면 "불러오지 못했습니다" 안내를 거둡니다
document.querySelectorAll(".app-name").forEach((el) => (el.textContent = APP.name));
document.title = APP.name + " - 사진 받기";

const configured = !String(APP.firebase.apiKey).startsWith("여기에");
const storage = configured ? getStorage(initializeApp(APP.firebase)) : null;
if (!configured) {
  $("bootMsg").textContent = "config.js에 Firebase 설정값을 넣어야 사진을 볼 수 있습니다.";
  $("bootMsg").hidden = false;
}

let code = "";
const VIDEO_API = APP.videoApi || ""; // 동영상 서버. 비어 있으면 사진만 보여줍니다
let photos = []; // { kind: "photo" | "video", ref, name, size, time, url, el, checked, bad }
let busy = false;

const clean = (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
$("codeInput").addEventListener("input", (e) => {
  const c = clean(e.target.value);
  e.target.value = c.length > 4 ? c.slice(0, 4) + "-" + c.slice(4) : c;
});
$("codeForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const c = clean($("codeInput").value);
  if (c.length !== 8) { notify("코드는 8자리입니다."); return; }
  if (busy) { notify("사진을 받는 중입니다. 다 받은 뒤에 다시 눌러 주세요."); return; }
  code = c;
  remember(c);
  load();
});
// 이 PC(브라우저)에 코드를 기억해 둡니다.
function remember(c) {
  try { localStorage.setItem("pcCode", c); } catch (e) {}
  $("forget").hidden = false;
}
$("forget").addEventListener("click", async () => {
  if (!(await ask({ title: "기억해 둔 코드를 지울까요?", msg: "여러 사람이 함께 쓰는 PC라면 지워 두는 것이 안전합니다.", ok: "지우기" }))) return;
  try { localStorage.removeItem("pcCode"); } catch (e) {}
  code = ""; photos = []; loadSeq++; // 불러오던 목록이 늦게 와도 버립니다
  $("codeInput").value = ""; $("forget").hidden = true; $("listPanel").hidden = true;
  $("codeInput").focus();
});
$("reload").addEventListener("click", load);

const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(b / 1024)) + "KB");
const fmtTime = (t) => {
  const d = new Date(t), p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const RETRY = "폰에서 다시 올려주세요";
// 찍올 앱이나 카카오톡·네이버 앱 안의 화면은 파일을 저장하지 못합니다.
// 저장되지 않았는데 서버에서 지워지면 사진을 잃으므로, 여기서는 받기를 막습니다.
const CANT_SAVE = !!window.JjikolApp || /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|DaumApps|; wv\)/i.test(navigator.userAgent);

// 사진 목록을 물어봅니다. 대답이 없으면 한 번 더 물어보고, 그래도 없으면 멈춰 있지 않고 알려 줍니다.
const LIST_RETRY = 7000, LIST_GIVEUP = 20000;
function listPhotos(c, onSlow) {
  let t1, t2;
  return new Promise((resolve, reject) => {
    let left = 1;
    const askServer = () => listAll(ref(storage, "u/" + c)).then(resolve, (e) => { if (--left === 0) reject(e); });
    t1 = setTimeout(() => { left++; onSlow(); askServer(); }, LIST_RETRY);
    t2 = setTimeout(() => reject(new Error("timeout")), LIST_GIVEUP);
    askServer();
  }).finally(() => { clearTimeout(t1); clearTimeout(t2); });
}
let loadSeq = 0; // 새로고침을 여러 번 눌러도 마지막 것만 화면에 씁니다

// 목록은 곧바로 띄우고, 사진마다 정보와 미리보기를 따로 채웁니다.
// 미리보기는 폰이 함께 올려 둔 작은 사진(_t_로 시작)을 씁니다. 원본은 받을 때만 내려받습니다.
async function load() {
  if (!configured || !code || busy) return;
  const seq = ++loadSeq;
  $("listPanel").hidden = false;
  photos = []; // 불러오는 동안 예전 목록을 받거나 지우지 않게 비웁니다
  $("cards").innerHTML = "";
  updateBar();
  $("empty").hidden = true;
  $("resultMsg").hidden = true;
  $("zipMsg").hidden = true;
  $("count").textContent = "불러오는 중…";
  try {
    const [res, videos] = await Promise.all([
      listPhotos(code, () => { if (seq === loadSeq) $("count").textContent = "연결이 느려 다시 시도하는 중…"; }),
      listVideos()
    ]);
    if (seq !== loadSeq) return;
    const previews = new Map(), originals = [];
    res.items.forEach((r) => (r.name.startsWith("_t_") ? previews.set(r.name, r) : originals.push(r)));
    // 파일 이름이 올린 시각으로 시작하므로, 이름 순서가 곧 올린 순서입니다. (최근 것이 앞)
    originals.sort((x, y) => (x.name < y.name ? 1 : -1));
    photos = originals.map((r) => {
      const key = "_t_" + r.name + ".jpg";
      const p = { kind: "photo", ref: r, preview: previews.get(key) || null, name: r.name, size: null, time: "", checked: false, bad: "" };
      previews.delete(key);
      return p;
    });
    // 원본이 이미 지워진 미리보기는 정리합니다.
    previews.forEach((r) => deleteObject(r).catch(() => {}));
    photos = videos.concat(photos);
    render();
    photos.filter((p) => p.kind === "photo").forEach((p) => {
      p.meta = loadInfo(p);
    });
  } catch (e) {
    console.error(e);
    if (seq !== loadSeq) return;
    $("count").textContent = e.message === "timeout"
      ? "인터넷 연결이 느려 사진을 불러오지 못했습니다. 새로고침을 눌러 주세요."
      : "불러오지 못했습니다. (" + (e.code || e.message) + ")";
  }
}
// ── 동영상 (따로 둔 동영상 서버에서 옵니다) ─────────────
let videoTrouble = false;
async function listVideos() {
  videoTrouble = false;
  if (!VIDEO_API) return [];
  try {
    const res = await fetch(`${VIDEO_API}/list?code=${code}`, { signal: AbortSignal.timeout(8000) }); // 동영상 서버가 막힌 곳에서도 사진은 나오게
    if (!res.ok) throw new Error("list " + res.status);
    const { items } = await res.json();
    items.sort((a, b) => (a.id < b.id ? 1 : -1));
    return items.map((v) => ({ kind: "video", code, id: v.id, name: v.name, size: v.size, time: v.time, checked: false, bad: "" }));
  } catch (e) { // 동영상 서버가 안 돼도 사진은 받을 수 있게
    console.error(e);
    videoTrouble = true;
    return [];
  }
}
const videoUrl = (p) => `${VIDEO_API}/file?code=${p.code}&id=${p.id}`;
// 큰 파일이라 조금씩 받아 모읍니다. 16MB마다 Blob으로 넘겨, 브라우저가 메모리 대신 디스크에 둘 수 있게 합니다.
async function fetchVideo(p, onProgress) {
  // 1분 동안 아무것도 안 오면 끊고 "받지 못함"으로 알립니다 (멈춘 채 기다리지 않게)
  const stop = new AbortController();
  let idle = setTimeout(() => stop.abort(), 60000);
  const alive = () => { clearTimeout(idle); idle = setTimeout(() => stop.abort(), 60000); };
  try {
  const res = await fetch(videoUrl(p), { signal: stop.signal });
  if (!res.ok) throw new Error("video " + res.status);
  const reader = res.body.getReader(), done = [];
  let part = [], partSize = 0, total = 0;
  for (;;) {
    const { done: end, value } = await reader.read();
    if (end) break;
    alive();
    part.push(value); partSize += value.length; total += value.length;
    if (partSize >= 16 * 1048576) { done.push(new Blob(part)); part = []; partSize = 0; }
    onProgress(total / p.size);
  }
  const blob = new Blob(done.concat(part), { type: "application/octet-stream" });
  if (blob.size !== p.size) throw new Error("size-mismatch");
  return blob;
  } finally { clearTimeout(idle); }
}
function loadInfo(p) {
  return getMetadata(p.ref).then((m) => {
    p.size = Number(m.size); p.time = m.timeCreated;
    p.name = (m.customMetadata && m.customMetadata.originalName) || p.ref.name;
    if (p.size === 0) p.bad = "잘못 올라간 사진 · " + RETRY;
    if (p.el) { p.el.querySelector(".nm").textContent = p.name; paintInfo(p); }
  }).catch(() => { p.size = -1; if (p.el) paintInfo(p); });
}
function removeFromServer(p) {
  if (p.kind === "video") {
    return fetch(videoUrl(p), { method: "DELETE" }).then((r) => { if (!r.ok) throw new Error("delete " + r.status); });
  }
  return deleteObject(p.ref).then(() => { if (p.preview) deleteObject(p.preview).catch(() => {}); });
}

function paintInfo(p) {
  const mt = p.el.querySelector(".info > div:last-child");
  if (p.bad) { mt.className = "bad"; mt.textContent = p.bad; p.el.style.borderColor = "#b3261e"; }
  else if (p.size == null) { mt.className = "mt"; mt.textContent = "불러오는 중…"; }
  else if (p.size < 0) { mt.className = "mt"; mt.textContent = "정보를 불러오지 못했습니다"; }
  else { mt.className = "mt"; mt.textContent = fmtSize(p.size) + " · " + (p.noView ? "미리보기 없음(받기는 됩니다)" : fmtTime(p.time)); p.el.style.borderColor = ""; }
}
function showPicture(p, img) {
  // 미리보기가 있으면 그것을, 없으면(예전에 올린 사진) 원본을 보여줍니다.
  let usingPreview = !!p.preview;
  const show = (r) => getDownloadURL(r).then((u) => { img.src = u; });
  img.addEventListener("error", () => {
    if (usingPreview) { usingPreview = false; show(p.ref).catch(() => {}); }
    else { p.noView = true; paintInfo(p); } // 아이폰·갤럭시의 HEIC처럼 브라우저가 못 여는 사진도 받기는 됩니다
  });
  show(p.preview || p.ref).catch(() => { if (usingPreview) { usingPreview = false; show(p.ref).catch(() => {}); } });
}
function render() {
  const cards = $("cards");
  cards.innerHTML = "";
  photos.forEach((p) => {
    const el = document.createElement("div");
    el.className = "card";
    const film = p.kind === "video";
    el.innerHTML = `<div class="pic${film ? " film" : ""}">` + (film
      ? '<svg viewBox="0 0 48 48" aria-label="동영상"><rect x="4" y="12" width="28" height="24" rx="6"/><path d="M32 21l12-7v20l-12-7"/></svg>'
      : '<img alt="">') + '<input type="checkbox" aria-label="선택"></div>' +
      '<div class="info"><div class="nm"></div><div class="mt"></div></div><button type="button">받기</button>';
    if (!film) showPicture(p, el.querySelector("img"));
    el.querySelector(".nm").textContent = film ? p.name : "";
    const box = el.querySelector("input");
    p.el = el;
    p.toggle = (v) => { p.checked = v; box.checked = v; el.classList.toggle("sel", v); updateBar(); };
    box.addEventListener("click", (e) => { e.stopPropagation(); p.toggle(box.checked); });
    el.querySelector(".pic").addEventListener("click", () => p.toggle(!p.checked));
    el.querySelector("button").addEventListener("click", () => receive([p], false));
    paintInfo(p);
    cards.appendChild(el);
  });
  $("empty").hidden = photos.length > 0;
  updateBar();
}

// "사진 3장 · 동영상 1개"
function howMany(list) {
  const v = list.filter((p) => p.kind === "video").length, n = list.length - v;
  return [n || !v ? `사진 ${n}장` : "", v ? `동영상 ${v}개` : ""].filter(Boolean).join(" · ");
}
function updateBar() {
  const n = photos.filter((p) => p.checked).length;
  const films = photos.filter((p) => p.kind === "video").length;
  $("count").textContent = howMany(photos) + (n ? ` · ${n}개 선택` : "") + (videoTrouble ? " (동영상 목록은 불러오지 못했습니다)" : "");
  $("filmHint").hidden = films === 0;
  if (!busy) {
    $("dlZip").textContent = n ? `${n}개 압축파일로 받기` : "전체 압축파일로 받기";
    $("dlSel").textContent = n ? `${n}개 하나씩 받기` : "전체 하나씩 받기";
  }
  $("dlZip").disabled = busy || photos.length === 0;
  $("dlSel").disabled = busy || photos.length === 0;
  $("delSel").disabled = busy || n === 0;
  $("selAll").textContent = n === photos.length && n > 0 ? "선택 해제" : "전체 선택";
}
$("selAll").addEventListener("click", () => {
  const all = photos.length > 0 && photos.every((p) => p.checked);
  photos.forEach((p) => p.toggle(!all));
});

// 받는 중에 창을 닫으면 큰 동영상을 처음부터 다시 받아야 하므로 한 번 묻습니다
window.addEventListener("beforeunload", (e) => { if (busy) { e.preventDefault(); e.returnValue = ""; } });

// ── 받기 ──────────────────────────────────
function uniqueName(name, used) {
  let n = name, i = 2;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
  while (used.has(n.toLowerCase())) n = `${base} (${i++})${ext}`;
  used.add(n.toLowerCase());
  return n;
}
function saveBlob(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// 서버에서 읽어 온 크기가 올릴 때 크기와 같아야 "제대로 받은 것"으로 봅니다.
async function fetchPhoto(p) {
  await p.meta; // 크기 정보가 올 때까지 기다립니다
  if (p.size < 0) { p.meta = loadInfo(p); await p.meta; } // 못 불러왔으면 한 번 더 물어봅니다
  if (p.size === 0) throw new Error("empty");
  if (p.size < 0) throw new Error("no-info");
  const blob = await getBlob(p.ref);
  if (blob.size !== p.size) throw new Error("size-mismatch");
  return blob;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function receive(list, asZip) {
  if (busy || !list.length) return;
  if (CANT_SAVE) {
    notify("이 화면에서는 파일을 저장할 수 없어서 받지 않았습니다. 올린 것은 그대로 있습니다.\nPC의 크롬이나 엣지에서 jjikol.kr을 열고 코드를 넣어 받아 주세요.", "PC에서 받아 주세요");
    return;
  }
  busy = true;
  $("resultMsg").hidden = true;
  $("zipMsg").hidden = true;
  updateBar();
  const btn = asZip ? $("dlZip") : $("dlSel");
  const good = [], used = new Set(), files = [];

  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.size !== 0) p.bad = ""; // 다시 받을 때는 지난번 오류 표시를 지웁니다
    btn.textContent = `받는 중 ${i + 1} / ${list.length}`;
    try {
      const film = p.kind === "video";
      const blob = film
        ? await fetchVideo(p, (k) => { btn.textContent = `받는 중 ${i + 1} / ${list.length} · ${Math.floor(k * 100)}%`; })
        : await fetchPhoto(p);
      const name = uniqueName(p.name, used);
      if (asZip && !film) files.push({ name, data: new Uint8Array(await blob.arrayBuffer()), date: new Date(p.time) });
      else { saveBlob(blob, name); await sleep(300); }
      good.push(p);
    } catch (e) {
      console.error(e);
      p.bad = p.kind === "video" ? (e.message === "video 404" ? "이미 받았거나 지워진 동영상" : "받지 못함 · 다시 받기를 눌러 주세요")
        : e.code === "storage/object-not-found" ? "이미 받았거나 지워진 사진"
        : e.message === "empty" || e.message === "size-mismatch" ? "받지 못함 · " + RETRY
        : "받지 못함 · 잠시 뒤 다시 받아 주세요";
      paintInfo(p);
    }
  }

  let saved = true;
  if (asZip && files.length) {
    try {
      const d = new Date(), p2 = (n) => String(n).padStart(2, "0");
      saveBlob(makeZip(files), `${APP.name}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${files.length}장.zip`);
    } catch (e) {
      console.error(e);
      saved = false;
      $("zipMsg").textContent = "압축파일을 만들지 못했습니다. \"하나씩 받기\"를 이용하세요. 사진은 지우지 않았습니다.";
      $("zipMsg").hidden = false;
    }
  }

  // 압축파일을 못 만들었으면 사진은 남겨 두고, 따로 저장한 동영상만 정리합니다.
  if (!saved) good.splice(0, good.length, ...good.filter((p) => p.kind === "video"));
  // 제대로 받은 것만 서버에서 지웁니다.
  const got = howMany(good) + (good.some((p) => p.kind === "video") ? "를" : "을");
  let removed = 0;
  if (good.length) {
    btn.textContent = "서버에서 지우는 중…";
    await Promise.all(good.map((p) => removeFromServer(p).then(() => {
      removed++;
      p.el.remove();
      const at = photos.indexOf(p);
      if (at >= 0) photos.splice(at, 1);
    }).catch((e) => console.error(e))));
  }

  const failed = list.length - good.length;
  if (saved) {
    let msg = good.length ? `${got} 받았고 서버에서 지웠습니다.` : "";
    if (good.length && removed < good.length) msg = `${got} 받았습니다. ${good.length - removed}개는 서버에서 지우지 못해 남아 있습니다.`;
    if (failed) msg += ` ${failed}개는 받지 못해 남겨두었습니다. 빨간 안내를 확인해 주세요.`;
    $("resultMsg").textContent = msg.trim();
    $("resultMsg").hidden = false;
    if (good.length) toast(`${good.length}개를 저장했어요`);
  }
  busy = false;
  $("empty").hidden = true;
  updateBar();
}

$("dlZip").addEventListener("click", () => {
  const sel = photos.filter((p) => p.checked);
  receive(sel.length ? sel : photos.slice(), true);
});
$("dlSel").addEventListener("click", () => {
  const sel = photos.filter((p) => p.checked);
  receive(sel.length ? sel : photos.slice(), false);
});
$("delSel").addEventListener("click", async () => {
  const sel = photos.filter((p) => p.checked);
  if (!sel.length || !(await ask({ title: `선택한 ${sel.length}개를 지울까요?`, msg: "받지 않고 서버에서 지웁니다. 되돌릴 수 없습니다.", ok: "지우기", danger: true }))) return;
  const failed = [];
  await Promise.all(sel.map((p) => removeFromServer(p).catch(() => failed.push(p))));
  if (failed.length) await notify(`${failed.length}개는 지우지 못했습니다.`);
  load();
});

// 홈페이지에서 코드를 입력하고 넘어왔거나, 전에 기억해 둔 코드가 있으면 바로 사진을 보여줍니다.
{
  let q = clean(new URLSearchParams(location.search).get("code") || "");
  if (q.length === 8) remember(q);
  else { try { q = clean(localStorage.getItem("pcCode") || ""); } catch (e) { q = ""; } }
  if (q.length === 8) {
    $("codeInput").value = q.slice(0, 4) + "-" + q.slice(4);
    $("forget").hidden = false;
    code = q;
    load();
  }
}

// 토스트: 짧은 안내 문구가 서서히 나타났다 사라집니다
let toastTimer = 0;
function toast(msg) {
  const t = document.getElementById("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 2200);
}
