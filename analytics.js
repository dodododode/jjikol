// ─────────────────────────────────────────────
// 방문자 집계 (Google 애널리틱스)
// config.js 의 gaId 가 비어 있으면 아무것도 하지 않습니다.
// 광고용 신호(Google 신호, 맞춤 광고)는 끕니다.
// ─────────────────────────────────────────────
(function () {
  var id = (window.APP && APP.gaId) || "";

  // 버튼 누름 같은 일을 기록하고, 다 보냈거나 0.8초가 지나면 done 을 부릅니다.
  window.trackEvent = function (name, params, done) {
    var called = false;
    var finish = function () { if (!called) { called = true; if (done) done(); } };
    if (!id || typeof window.gtag !== "function") { finish(); return; }
    params = params || {};
    params.transport_type = "beacon";
    params.event_callback = finish;
    window.gtag("event", name, params);
    setTimeout(finish, 800); // 행정망처럼 막힌 곳에서도 기다리지 않게
  };

  if (!id) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments); };
  window.gtag("js", new Date());
  window.gtag("config", id, {
    allow_google_signals: false,
    allow_ad_personalization_signals: false
  });
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(id);
  document.head.appendChild(s);
})();
