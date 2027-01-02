// 동영상 올리기(유료): 결제 상태와 동영상 전송을 맡습니다. 목록과 화면은 app.js가 사진과 함께 다룹니다.
//
// 앱에게 시키는 일:  JjikolApp.videoStatus() / videoBuy() / videoRestore() / videoRefund()
// 앱이 알려 주는 일: window.jjikolVideoEvent({ kind, owned, price, proof })
//   kind = status | bought | restored | nothing | cancelled | pending | refunded | refund-requested | offline | unavailable | error
//   proof = 스토어가 서명한 구매 증명. 서버가 이것을 확인해야 올리기가 열립니다.
import { notify } from "./ui.js?v=52";

const API = window.APP.videoApi;
const $ = (id) => document.getElementById(id);
const app = window.JjikolApp;
const GB = 1024 ** 3, MAX_FILE = GB;
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
let owned = false, proof = null;

export const video = {
  // 결제 기능이 없는 예전 앱과 일반 브라우저에서는 꺼져 있어, 아무것도 바뀌지 않습니다
  enabled: !!(API && app && app.videoBuy),
  owned: () => owned,
  onChange: () => {},   // 결제 상태가 바뀌면 부릅니다 (app.js가 채움)
  askBuy: () => {},
  typeOf, looksLikeFilm, refuse, size, firstFrame, upload, explain
};

// ── 파일 살피기 ─────────────────────────────
const TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", "3gp": "video/3gpp", mkv: "video/x-matroska", avi: "video/x-msvideo" };
function typeOf(f) {
  if (/^video\/[\w.+-]+$/.test(f.type)) return f.type;
  return f.type ? "" : TYPES[(f.name.split(".").pop() || "").toLowerCase()] || "";
}
// 이름이나 종류 표시를 믿지 않고 파일 첫머리를 직접 봅니다. (이름만 .jpg로 바꾼 동영상도 잡아냅니다)
async function looksLikeFilm(f) {
  if (/^video\//.test(f.type)) return true;
  let b;
  try { b = new Uint8Array(await f.slice(0, 16).arrayBuffer()); } catch (e) { return false; }
  const s = String.fromCharCode(...b);
  if (s.slice(4, 8) === "ftyp") return !/^(heic|heix|heim|heis|hevc|hevx|mif1|msf1|avif|avis|jxl )/.test(s.slice(8, 12)); // mp4, mov, 3gp (아이폰 사진 HEIC은 제외)
  if (/^(moov|mdat|wide|free|skip)$/.test(s.slice(4, 8))) return true;                 // 옛날 mov
  if (s.startsWith("RIFF")) return s.slice(8, 12) === "AVI ";
  return s.startsWith("\x1a\x45\xdf\xa3")                                              // webm, mkv
    || s.startsWith("FLV") || s.startsWith("\x30\x26\xb2\x75")                        // flv, wmv
    || s.startsWith("\x00\x00\x01\xba") || s.startsWith("\x00\x00\x01\xb3")          // mpg
    || (b[0] === 0x47 && !s.startsWith("GIF")) || (b[4] === 0x47 && b[0] === 0);        // ts, mts
}
function size(b) { return b >= GB ? (b / GB).toFixed(2) + "GB" : Math.max(0.1, b / 1048576).toFixed(1) + "MB"; }
function refuse(f) {
  if (f.size > MAX_FILE) return `${f.name}: ${size(f.size)}라서 올릴 수 없습니다. 동영상은 1개 1GB까지입니다.`;
  if (!f.size) return `${f.name}: 파일이 비어 있습니다.`;
  return "";
}
// 목록에 보일 첫 장면. 만들지 못하면 빈 칸에 동영상 표시만 나옵니다.
function firstFrame(file) {
  return new Promise((resolve) => {
    const v = document.createElement("video"), url = URL.createObjectURL(file);
    const end = (pic) => { clearTimeout(timer); v.onloadeddata = v.onseeked = v.onerror = null; v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); resolve(pic); };
    const timer = setTimeout(() => end(""), 5000);
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.onloadeddata = () => { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); };
    v.onseeked = () => {
      try {
        const c = document.createElement("canvas"), k = 240 / (v.videoWidth || 240);
        c.width = 240; c.height = Math.round(v.videoHeight * k);
        c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        end(c.toDataURL("image/jpeg", 0.6));
      } catch (e) { end(""); }
    };
    v.onerror = () => end("");
    v.src = url;
  });
}

// ── 올리기: 10MB 조각으로 나눠 세 개씩 ─────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const oops = (code, status = 0) => Object.assign(new Error(code), { code, status });
async function post(path, body) {
  let res;
  try {
    res = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  } catch (e) { throw oops("network"); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw oops(out.error || "server-error", res.status);
  return out;
}
// 인터넷이 잠깐 끊기거나 서버가 바쁠 때만 다시 시도합니다
async function retry(it, fn) {
  for (let i = 0; ; i++) {
    if (it.gone) throw oops("stopped");
    try { return await fn(); } catch (e) {
      const again = e.code === "network" || e.status >= 500;
      if (!again || i >= 5 || it.gone) throw e;
      await sleep(Math.min(15000, 1000 * 2 ** i));
    }
  }
}
// 올리던 것의 허가증을 적어 둡니다. 올리다가 앱이 꺼지면 다음에 켤 때 취소해서, 올리지도 못한 용량이 하루 한도를 차지하지 않게 합니다.
const PENDING = "videoPending";
function pending() { try { return JSON.parse(localStorage.getItem(PENDING) || "[]"); } catch (e) { return []; } }
function setPending(list) { try { localStorage.setItem(PENDING, JSON.stringify(list.slice(-20))); } catch (e) {} }
const forget = (token) => setPending(pending().filter((t) => t !== token));
// 취소하고 하루 사용량을 되돌립니다. 이미 다 올라간 것이면 "done"을 돌려줍니다.
async function cancel(token) {
  try { await post("/upload/abort", { token }); } catch (e) {
    if (e.code === "network" || e.status >= 500) return ""; // 다음에 켤 때 다시
    forget(token);
    return e.code === "already-done" ? "done" : "";
  }
  forget(token);
  return "";
}
// it = app.js의 목록 한 칸 { file, pct, gone, stop }
async function upload(it, code, onProgress) {
  if (!proof) throw oops("not-purchased");
  const file = it.file;
  const { token, partSize } = await retry(it, () => post("/upload/start", {
    code, name: file.name, size: file.size, type: typeOf(file), proof
  }));
  setPending(pending().concat(token));
  const count = Math.ceil(file.size / partSize), parts = [], loaded = [], live = new Set();
  it.stop = () => live.forEach((x) => x.abort());
  let next = 0, failed = null, last = 0;
  const worker = async () => {
    while (next < count && !failed && !it.gone) {
      const n = next++;
      try {
        parts[n] = await retry(it, () => putPart(token, n + 1, file.slice(n * partSize, (n + 1) * partSize), live, (b) => {
          loaded[n] = b;
          it.pct = Math.min(100, (loaded.reduce((a, x) => a + (x || 0), 0) / file.size) * 100);
          if (Date.now() - last > 200) { last = Date.now(); onProgress(); }
        }));
      } catch (e) { failed = failed || e; it.stop(); }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (failed || it.gone) {
    cancel(token); // 조각을 지우고 하루 사용량을 되돌립니다
    throw failed || oops("stopped");
  }
  try { await retry(it, () => post("/upload/finish", { token, parts })); } catch (e) {
    if ((await cancel(token)) === "done") return; // 답만 못 받았을 뿐 이미 다 올라간 경우
    throw e;
  }
  forget(token);
}
function putPart(token, n, blob, live, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    live.add(x);
    const end = (fn, val) => { live.delete(x); fn(val); };
    x.open("PUT", `${API}/upload/part?n=${n}`);
    x.setRequestHeader("x-upload-token", token);
    x.timeout = 180000;
    x.upload.onprogress = (e) => onProgress(Math.min(e.loaded, blob.size));
    x.onload = () => {
      let out = {};
      try { out = JSON.parse(x.responseText); } catch (e) {}
      if (x.status === 200) { onProgress(blob.size); end(resolve, out); }
      else end(reject, oops(out.error || "server-error", x.status));
    };
    x.onerror = x.ontimeout = () => { onProgress(0); end(reject, oops("network")); };
    x.onabort = () => end(reject, oops("stopped"));
    x.send(blob);
  });
}
function explain(e) {
  return {
    "network": "인터넷이 끊겨 올리지 못했습니다. 빨간 칸을 누르면 다시 올립니다.",
    "not-purchased": "구매를 확인하지 못했습니다. 화면 아래 '결제·환불 도움말'에서 '구매 복원'을 누른 뒤 다시 올려 주세요.",
    "day-limit": "하루 5GB를 다 썼습니다. 내일 다시 올려 주세요.",
    "too-big": "1GB를 넘는 동영상은 올릴 수 없습니다.",
    "not-video": "올릴 수 없는 형식입니다.",
    "expired": "시간이 너무 오래 걸려 멈췄습니다. 빨간 칸을 누르면 다시 올립니다."
  }[e.code] || `잠시 뒤 다시 올려 주세요. (${e.code || e.message})`;
}

// ── 결제와 안내 창 ────────────────────────────
if (video.enabled) init();
function init() {
  let price = "", known = false;
  let waiting = ""; // buy | restore : 앱의 답을 기다리는 중
  let restoreTimer = 0;

  $("fileInput").accept = "image/*,video/*"; // 사진과 동영상을 함께 고릅니다
  $("videoHelp").hidden = false;

  const open = (id) => { const b = $(id); b.classList.remove("out"); b.hidden = false; };
  const close = (id) => {
    const box = $(id);
    if (box.hidden) return;
    box.classList.add("out"); // 닫힐 때는 짧게 사라집니다
    setTimeout(() => { if (box.classList.contains("out")) { box.hidden = true; box.classList.remove("out"); } }, 140);
  };
  let toastTimer = 0;
  const toast = (msg) => {
    $("toast").textContent = msg; $("toast").classList.add("on");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("on"), 2600);
  };
  function say(text) {
    for (const id of ["buyMsg", "helpMsg"]) { $(id).textContent = text; $(id).hidden = !text; }
  }
  function paint() {
    $("pickSub").hidden = false;
    $("pickSub").textContent = owned ? "사진과 동영상을 함께 고르세요" : "사진은 무료 · 동영상은 한 번 결제";
    $("buyGo").disabled = !!waiting || !price;
    if (waiting === "buy") $("buyGo").innerHTML = '<i class="spin" aria-hidden="true"></i>결제 확인 중…';
    else $("buyGo").textContent = price ? `${price} 결제하기` : known ? "지금은 결제할 수 없어요" : "가격을 불러오는 중…";
    $("buyRestore").disabled = $("helpRestore").disabled = !!waiting;
    $("helpRestore").textContent = waiting === "restore" ? "확인하는 중…" : "구매 복원";
    $("helpRefundBtn").hidden = !owned;
  }
  function tell(what, fn) { // 앱에 부탁하고 답을 기다립니다
    if (waiting) return;
    say("");
    waiting = what;
    paint();
    // 구매 복원에 답이 없으면 버튼이 잠긴 채 남지 않게 풉니다. (결제는 오래 걸릴 수 있어 시간을 재지 않습니다)
    clearTimeout(restoreTimer);
    if (what === "restore") restoreTimer = setTimeout(() => { if (waiting === "restore") onEvent({ kind: "offline" }); }, 45000);
    try { fn(); } catch (e) { onEvent({ kind: "error" }); }
  }

  const WORDS = {
    nothing: "이 스토어 계정에서 산 기록을 찾지 못했어요. 살 때 쓴 계정으로 로그인돼 있는지 확인해 주세요.",
    pending: "결제가 아직 확인되지 않았어요. 결제가 끝나면 자동으로 열리니 다시 결제하지 마세요.",
    offline: "스토어에 연결하지 못했어요. 인터넷을 확인하고 다시 시도해 주세요. 돈이 빠져나갔다면 '구매 복원'을 눌러 주세요.",
    unavailable: "이 폰에서는 지금 결제할 수 없어요. 스토어 로그인과 결제 제한 설정을 확인해 주세요.",
    error: "결제를 마치지 못했어요. 돈이 빠져나갔다면 다시 결제하지 말고 '구매 복원'을 눌러 주세요."
  };
  function onEvent(ev) {
    const had = owned, was = waiting, late = known;
    known = true;
    if (ev.kind !== "status") waiting = ""; // 단순 상태 알림에는 기다림을 끝내지 않습니다
    if (typeof ev.owned === "boolean") { owned = ev.owned; proof = owned ? ev.proof || null : null; }
    if (ev.price) price = ev.price;
    if (owned && !had) { waiting = ""; say(""); close("buyBox"); }
    paint();
    if (owned !== had) video.onChange();

    // 편의점 결제처럼 나중에 확인된 결제: 앱으로 돌아왔을 때 열렸다고 알려 줍니다
    if (ev.kind === "status" && late && owned && !had) toast("이제 동영상도 올릴 수 있어요");
    if (ev.kind === "bought" || ev.kind === "restored") {
      if (!owned) return;
      close("buyBox"); close("helpBox");
      toast(ev.kind === "restored" ? "구매를 복원했어요" : "이제 동영상도 올릴 수 있어요");
    } else if (ev.kind === "refunded") {
      say("");
      notify("동영상 구매가 더 이상 확인되지 않아 동영상 올리기를 닫았습니다. 환불했거나 스토어 계정이 바뀌면 이렇게 됩니다.\n\n환불하지 않았다면 산 계정으로 로그인한 뒤 '결제·환불 도움말'에서 구매 복원을 눌러 주세요. 사진은 그대로 무료입니다.");
    } else if (ev.kind === "refund-requested") {
      say("환불 요청을 보냈어요. 결과는 애플이 이메일로 알려 줍니다.");
    } else if (ev.kind === "cancelled") {
      if (was === "buy") toast("결제를 취소했어요");
    } else if (WORDS[ev.kind]) {
      say(WORDS[ev.kind]);
      if ($("buyBox").hidden && $("helpBox").hidden) notify(WORDS[ev.kind]);
    }
  }
  window.jjikolVideoEvent = onEvent;

  video.askBuy = () => {
    if (owned) return;
    say(""); paint();
    open("buyBox");
    try { app.videoStatus(); } catch (e) {} // 가격과 구매 상태를 새로 확인
  };
  function showHelp() {
    say(""); paint();
    $("helpRefund").textContent = isIos
      ? "환불은 애플이 심사하고 결정합니다. 산 뒤에는 아래 '환불 요청하기'로, 또는 reportaproblem.apple.com 에서 요청해 주세요. 보통 24~48시간 안에 답이 옵니다."
      : "산 지 48시간 안이면 구글 플레이에서 환불을 요청할 수 있습니다. 48시간이 지났으면 주문번호(GPA로 시작)와 함께 jjikol.help@gmail.com 으로 보내 주세요.";
    open("helpBox");
  }
  const restore = () => tell("restore", () => app.videoRestore());
  $("buyGo").addEventListener("click", () => tell("buy", () => app.videoBuy()));
  $("buyRestore").addEventListener("click", restore);
  $("helpRestore").addEventListener("click", restore);
  $("buyHelp").addEventListener("click", showHelp);
  $("videoHelp").addEventListener("click", (e) => { e.preventDefault(); showHelp(); });
  $("helpRefundBtn").addEventListener("click", () => { say(""); app.videoRefund(); });
  $("buyClose").addEventListener("click", () => close("buyBox"));
  $("helpClose").addEventListener("click", () => close("helpBox"));

  // 업데이트 소식: 처음 한 번만
  const NEWS = "news-video";
  let seen = false;
  try { seen = localStorage.getItem(NEWS) === "1"; } catch (e) {}
  const closeNews = () => { try { localStorage.setItem(NEWS, "1"); } catch (e) {} close("newsBox"); };
  if (!seen) open("newsBox");
  $("newsClose").addEventListener("click", closeNews);
  $("newsGo").addEventListener("click", () => { closeNews(); if (owned) toast("사진 보관함에서 동영상도 함께 고르세요"); else video.askBuy(); });

  pending().forEach(cancel); // 지난번에 올리다 만 것 정리

  // 켤 때마다 구매 상태를 확인합니다. 환불됐으면 닫히고, 늦게 확인된 결제는 이때 열립니다.
  paint();
  try { app.videoStatus(); } catch (e) {}
}
