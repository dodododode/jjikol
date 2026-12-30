// 항상 최신 파일을 먼저 받아옵니다. (수정한 내용이 바로 반영되도록)
// 서버가 대답을 안 하고 멈춰 있으면 WAIT 만큼만 기다리고, 저장해 둔 화면을 대신 띄웁니다.
const CACHE = "app-v52";
const WAIT = 4000;        // 서버를 기다리는 시간
const SLOW_FOR = 30000;   // 한 번 멈췄으면 이 시간 동안은 기다리지 않고 저장본부터 띄웁니다
// 한 번이라도 들어왔으면 열려야 하는 화면들. (?v= 숫자는 각 html에 적힌 것과 같아야 합니다)
const CORE = [
  "index.html", "home.css?v=47", "config.js?v=4",
  "pc.html", "style.css?v=51", "config.js?v=28", "pc.js?v=52", "zip.js", "ui.js?v=51"
];
let slowUntil = 0;

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(
    CORE.map((u) => fetch(u, { cache: "no-cache" }).then((res) => { if (res.ok) return c.put(u, res); }))
  )));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// 화면(html)은 주소 뒤의 ?code= 같은 것을 떼고 저장합니다. "/"는 index.html과 같은 화면입니다.
function cacheKey(req, url) {
  if (req.mode !== "navigate") return req.url;
  return url.origin + (url.pathname === "/" ? "/index.html" : url.pathname);
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const key = cacheKey(e.request, url);
  const cached = () => caches.open(CACHE).then((c) => c.match(key));

  // 브라우저에 저장된 예전 파일을 쓰지 않고 서버에 새 파일이 있는지 매번 확인합니다.
  const net = fetch(e.request.url, { cache: "no-cache" }).then((res) => {
    slowUntil = 0;
    // /app → /app/ 처럼 주소가 바뀐 경우, 브라우저가 새 주소로 직접 가게 합니다. (그대로 주면 화면이 안 열림)
    if (res.redirected && e.request.mode === "navigate") return Response.redirect(res.url);
    if (res.ok && !res.redirected) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {}));
    }
    return res;
  });
  e.waitUntil(net.catch(() => {})); // 저장본을 먼저 띄웠어도 새 파일은 마저 받아 둡니다

  e.respondWith((async () => {
    let timer;
    const timeout = new Promise((r) => { timer = setTimeout(r, Date.now() < slowUntil ? 0 : WAIT, "slow"); });
    const first = await Promise.race([net.catch(() => "fail"), timeout]);
    clearTimeout(timer);
    if (first === "slow") slowUntil = Date.now() + SLOW_FOR;
    else if (first !== "fail" && first.status < 500) return first;
    return (await cached()) || net; // 저장본이 없으면 서버를 계속 기다립니다
  })());
});
