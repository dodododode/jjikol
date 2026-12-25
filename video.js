// 동영상 올리기: 결제한 사람만 쓸 수 있습니다. 결제는 앱(아이폰·안드로이드)이 맡고, 여기서는 결과만 받습니다.
//
// 앱에게 시키는 일:  JjikolApp.videoStatus() / videoBuy() / videoRestore() / videoRefund()
// 앱이 알려 주는 일: window.jjikolVideoEvent({ kind, owned, price, proof })
//   kind = status | bought | restored | nothing | cancelled | pending | refunded | refund-requested | offline | unavailable | error
//   proof = 스토어가 서명한 구매 증명. 서버가 이것을 확인해야 올리기가 열립니다.
import { ask, notify } from "./ui.js?v=52";

const API = window.APP.videoApi;
const $ = (id) => document.getElementById(id);
const app = window.JjikolApp;
const GB = 1024 ** 3, MAX_FILE = GB;
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
// 결제 기능이 없는 예전 앱과 일반 브라우저에서는 아무것도 바뀌지 않습니다.
if (API && app && app.videoBuy) init();

function init() {
  const { toast, hold } = window.JJ;
  let owned = false, proof = null, price = "", known = false;
  let waiting = "";      // 결제 창이나 복원의 답을 기다리는 중
  let openAfter = false; // 결제가 끝나면 동영상 화면을 엽니다

  $("videoBtn").hidden = false;

  // ── 창 여닫기 ───────────────────────────
  const open = (id) => { $(id).hidden = false; };
  const close = (id) => {
    const box = $(id);
    if (box.hidden) return;
    box.classList.add("out");
    setTimeout(() => { box.hidden = true; box.classList.remove("out"); }, 140);
  };
  function say(text) {
    for (const id of ["buyMsg", "helpMsg"]) { $(id).textContent = text; $(id).hidden = !text; }
  }
  function paintBuy() {
    $("buyGo").disabled = !!waiting || (known && !price);
    $("buyGo").innerHTML = waiting === "buy" ? '<i class="spin" aria-hidden="true"></i>결제 확인 중…' : "";
    if (waiting !== "buy") $("buyGo").textContent = price ? `${price} 결제하기` : known ? "지금은 결제할 수 없어요" : "가격을 불러오는 중…";
    $("buyRestore").disabled = $("helpRestore").disabled = !!waiting;
    $("helpRestore").textContent = waiting === "restore" ? "확인하는 중…" : "구매 복원";
    $("helpRefundBtn").hidden = !owned;
  }
  function tell(what, fn) { // 앱에 부탁하고 답을 기다립니다
    if (waiting) return;
    say("");
    waiting = what;
    paintBuy();
    try { fn(); } catch (e) { onEvent({ kind: "error" }); }
  }

  // ── 앱이 알려 준 결제 결과 ─────────────────
  const WORDS = {
    nothing: "이 스토어 계정에서 산 기록을 찾지 못했어요. 살 때 쓴 계정으로 로그인돼 있는지 확인해 주세요.",
    pending: "결제가 아직 확인되지 않았어요. 결제가 끝나면 자동으로 열리니 다시 결제하지 마세요.",
    offline: "스토어에 연결하지 못했어요. 인터넷을 확인하고 다시 시도해 주세요. 돈이 빠져나갔다면 '구매 복원'을 눌러 주세요.",
    unavailable: "이 폰에서는 지금 결제할 수 없어요. 스토어 로그인과 결제 제한 설정을 확인해 주세요.",
    error: "결제를 마치지 못했어요. 돈이 빠져나갔다면 다시 결제하지 말고 '구매 복원'을 눌러 주세요."
  };
  function onEvent(ev) {
    const had = owned, was = waiting;
    // 결제 창이 떠 있는 동안 온 단순 상태 알림에는 기다림을 끝내지 않습니다
    if (ev.kind !== "status") waiting = "";
    else known = true;
    if (typeof ev.owned === "boolean") { owned = ev.owned; proof = owned ? ev.proof || null : null; }
    if (ev.price) price = ev.price;
    paintBuy();

    if (ev.kind === "bought" || ev.kind === "restored" || (ev.kind === "status" && owned && !had && !$("buyBox").hidden)) {
      if (!owned) return;
      waiting = ""; paintBuy(); say("");
      close("buyBox"); close("helpBox");
      toast(ev.kind === "restored" ? "구매를 복원했어요" : "동영상 올리기가 열렸어요");
      if (openAfter || was) showPanel();
    } else if (ev.kind === "refunded") {
      say("");
      notify("동영상 구매가 더 이상 확인되지 않아 올리기를 닫았습니다. 환불했거나 스토어 계정이 바뀌면 이렇게 됩니다.\n\n환불하지 않았다면 산 계정으로 로그인한 뒤 도움말의 구매 복원을 눌러 주세요. 사진은 그대로 무료입니다.");
      if (!videos.length) $("videoPanel").hidden = true;
    } else if (ev.kind === "refund-requested") {
      say("환불 요청을 보냈어요. 결과는 스토어가 이메일로 알려 줍니다.");
    } else if (ev.kind === "cancelled") {
      if (was === "buy") toast("결제를 취소했어요");
    } else if (WORDS[ev.kind]) {
      say(WORDS[ev.kind]);
      if ($("buyBox").hidden && $("helpBox").hidden) notify(WORDS[ev.kind]);
    }
  }
  window.jjikolVideoEvent = onEvent;

  // ── 버튼 ────────────────────────────────
  function goVideo() {
    if (owned) { showPanel(); return; }
    openAfter = true;
    say("");
    paintBuy();
    open("buyBox");
    app.videoStatus(); // 가격과 구매 상태를 새로 확인
  }
  function showPanel() {
    $("videoPanel").hidden = false;
    $("videoPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function showHelp() {
    say(""); paintBuy();
    $("helpRefund").textContent = isIos
      ? "환불은 애플이 심사하고 결정합니다. 아래 '환불 요청하기'나 reportaproblem.apple.com 에서 요청해 주세요. 보통 24~48시간 안에 답이 옵니다."
      : "산 지 48시간 안이면 구글 플레이에서 환불을 요청할 수 있습니다. 48시간이 지났으면 주문번호(GPA로 시작)와 함께 jjikol.help@gmail.com 으로 보내 주세요.";
    open("helpBox");
  }
  $("videoBtn").addEventListener("click", goVideo);
  $("buyGo").addEventListener("click", () => tell("buy", () => app.videoBuy()));
  const restore = () => tell("restore", () => app.videoRestore());
  $("buyRestore").addEventListener("click", restore);
  $("helpRestore").addEventListener("click", restore);
  $("buyHelp").addEventListener("click", showHelp);
  $("videoHelp").addEventListener("click", showHelp);
  $("helpRefundBtn").addEventListener("click", () => { say(""); app.videoRefund(); });
  $("buyClose").addEventListener("click", () => { openAfter = false; close("buyBox"); });
  $("helpClose").addEventListener("click", () => close("helpBox"));

  // ── 업데이트 소식: 처음 한 번만 ──────────────
  const NEWS = "news-video";
  let seen = false;
  try { seen = localStorage.getItem(NEWS) === "1"; } catch (e) {}
  function closeNews() { try { localStorage.setItem(NEWS, "1"); } catch (e) {} close("newsBox"); }
  if (!seen) open("newsBox");
  $("newsClose").addEventListener("click", closeNews);
  $("newsGo").addEventListener("click", () => { closeNews(); goVideo(); });

  // ── 동영상 목록 ───────────────────────────
  // state: wait(대기) → up(올리는 중) → done(완료) / fail(실패)
  const videos = [];
  let running = false;
  const TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", "3gp": "video/3gpp", mkv: "video/x-matroska", avi: "video/x-msvideo" };
  const typeOf = (f) => (/^video\/[\w.+-]+$/.test(f.type) ? f.type : TYPES[(f.name.split(".").pop() || "").toLowerCase()] || "");
  const fmt = (b) => (b >= GB ? (b / GB).toFixed(2) + "GB" : Math.max(0.1, b / 1048576).toFixed(1) + "MB");

  $("videoInput").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    const bad = [];
    for (const file of files) {
      if (!typeOf(file)) { bad.push(`${file.name}: 동영상 파일이 아닙니다`); continue; }
      if (file.size > MAX_FILE) { bad.push(`${file.name}: ${fmt(file.size)} (1GB를 넘습니다)`); continue; }
      if (!file.size) { bad.push(`${file.name}: 파일이 비어 있습니다`); continue; }
      add(file);
    }
    if (bad.length) notify(bad.join("\n"), "올릴 수 없는 동영상이 있어요");
    pump();
  });
  function add(file) {
    const el = document.createElement("div");
    el.innerHTML = '<div class="row"><div><div class="nm"></div><div class="st"></div></div><button class="linkbtn" type="button"></button></div><div class="bar"><i></i></div>';
    el.querySelector(".nm").textContent = file.name;
    const v = { file, el, state: "wait", sent: 0, err: "", stop: null };
    el.querySelector("button").addEventListener("click", () => act(v));
    videos.push(v);
    $("videos").appendChild(el);
    paint(v);
  }
  async function act(v) {
    if (v.state === "fail") { v.state = "wait"; v.sent = 0; paint(v); pump(); return; }
    if (v.state === "up") {
      if (!(await ask({ title: "올리기를 멈출까요?", msg: "여기까지 올린 부분은 지워집니다.", ok: "멈추기", cancel: "계속 올리기", danger: true }))) return;
      if (v.state !== "up") return; // 묻는 사이에 끝났으면 그대로 둡니다
      if (v.stop) v.stop();
    }
    v.gone = true;
    videos.splice(videos.indexOf(v), 1);
    v.el.remove();
    refresh();
  }
  function paint(v) {
    v.el.className = "video-row " + v.state;
    const pct = v.file.size ? Math.min(100, (v.sent / v.file.size) * 100) : 0;
    v.el.querySelector(".st").textContent =
      v.state === "up" ? `${Math.floor(pct)}% · ${fmt(v.sent)} / ${fmt(v.file.size)}`
      : v.state === "done" ? `완료 · ${fmt(v.file.size)}`
      : v.state === "fail" ? v.err : `대기 중 · ${fmt(v.file.size)}`;
    v.el.querySelector("button").textContent = { up: "멈추기", fail: "다시", wait: "빼기", done: "지우기" }[v.state];
    v.el.querySelector("button").hidden = v.state === "done";
    v.el.querySelector(".bar").hidden = v.state === "fail" || v.state === "done";
    v.el.querySelector(".bar i").style.transform = `scaleX(${pct / 100})`;
  }
  function refresh() {
    const busy = videos.some((v) => v.state === "up" || v.state === "wait");
    $("videoHint").hidden = !busy;
    hold("video", busy, videos.some((v) => v.state !== "done"));
  }
  window.addEventListener("beforeunload", (e) => {
    if (videos.some((v) => v.state === "up" || v.state === "wait")) { e.preventDefault(); e.returnValue = ""; }
  });

  // ── 올리기: 한 번에 하나씩, 10MB 조각으로 나눠서 ────────
  async function pump() {
    refresh();
    if (running) return;
    running = true;
    let done = 0, v;
    while ((v = videos.find((x) => x.state === "wait"))) {
      v.state = "up"; paint(v); refresh();
      try {
        await send(v);
        v.state = "done"; done++;
      } catch (e) {
        if (!v.gone) { v.state = "fail"; v.err = explain(e); }
      }
      if (!v.gone) paint(v);
      refresh();
    }
    running = false;
    if (done) notify(`PC에서 jjikol.kr 에 접속해 코드 ${window.JJ.pretty(window.JJ.code())} 를 입력하세요.\n받지 않으면 하루 뒤 지워집니다.`, `동영상 ${done}개를 올렸습니다.`);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const oops = (code, status = 0) => Object.assign(new Error(code), { code, status });
  async function post(path, body) {
    let res;
    try {
      res = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch (e) { throw oops("network"); }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw oops(out.error || "server-error", res.status);
    return out;
  }
  // 인터넷이 잠깐 끊기거나 서버가 바쁠 때만 다시 시도합니다
  async function retry(v, fn) {
    for (let i = 0; ; i++) {
      if (v.gone) throw oops("stopped");
      try { return await fn(); } catch (e) {
        const again = e.code === "network" || e.status >= 500;
        if (!again || i >= 5 || v.gone) throw e;
        await sleep(Math.min(15000, 1000 * 2 ** i));
      }
    }
  }
  async function send(v) {
    if (!proof) throw oops("not-purchased");
    const { token, partSize } = await retry(v, () => post("/upload/start", {
      code: window.JJ.code(), name: v.file.name, size: v.file.size, type: typeOf(v.file), proof
    }));
    const count = Math.ceil(v.file.size / partSize), parts = [], loaded = [], live = new Set();
    v.stop = () => live.forEach((x) => x.abort());
    let next = 0, failed = null, lastPaint = 0;
    const worker = async () => {
      while (next < count && !failed && !v.gone) {
        const n = next++;
        try {
          parts[n] = await retry(v, () => putPart(token, n + 1, v.file.slice(n * partSize, (n + 1) * partSize), live, (b) => {
            loaded[n] = b;
            v.sent = loaded.reduce((a, x) => a + (x || 0), 0);
            if (Date.now() - lastPaint > 200) { lastPaint = Date.now(); paint(v); }
          }));
        } catch (e) { failed = failed || e; live.forEach((x) => x.abort()); }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (failed || v.gone) {
      post("/upload/abort", { token }).catch(() => {}); // 조각을 지우고 하루 사용량을 되돌립니다
      throw failed || oops("stopped");
    }
    await retry(v, () => post("/upload/finish", { token, parts }));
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
      "network": "인터넷이 끊겨 올리지 못했습니다.",
      "not-purchased": "구매를 확인하지 못했습니다. 도움말에서 '구매 복원'을 눌러 주세요.",
      "day-limit": "하루 5GB를 다 썼습니다. 내일 다시 올려 주세요.",
      "too-big": "1GB를 넘는 동영상은 올릴 수 없습니다.",
      "not-video": "이 파일은 올릴 수 없는 형식입니다.",
      "expired": "시간이 너무 오래 걸려 멈췄습니다. 다시 올려 주세요."
    }[e.code] || `올리지 못했습니다. (${e.code || e.message})`;
  }

  // 켤 때마다 구매 상태를 확인합니다. 환불됐으면 닫히고, 늦게 확인된 결제는 이때 열립니다.
  paintBuy();
  try { app.videoStatus(); } catch (e) {}
}
