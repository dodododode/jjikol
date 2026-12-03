// 공용 모달: 브라우저 기본 confirm/alert 대신 앱 디자인의 확인창을 띄웁니다.
// 사용: if (await ask({ title, msg, ok: "지우기", danger: true })) { ... }
//       await notify("안내 문구")
export function ask({ title = "", msg = "", ok = "확인", cancel = "취소", danger = false, single = false } = {}) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const ov = document.createElement("div");
    ov.className = "overlay";
    const dlg = document.createElement("div");
    dlg.className = "dialog";
    dlg.setAttribute("role", "alertdialog");
    dlg.setAttribute("aria-modal", "true");
    if (title) { const b = document.createElement("b"); b.textContent = title; dlg.appendChild(b); }
    if (msg) { const p = document.createElement("p"); p.style.whiteSpace = "pre-line"; p.textContent = msg; dlg.appendChild(p); }
    const row = document.createElement("div");
    row.className = "dialog-btns";
    const mk = (text, cls, val) => {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "btn " + cls; btn.textContent = text;
      btn.addEventListener("click", () => close(val));
      return btn;
    };
    if (!single) row.appendChild(mk(cancel, "ghost", false));
    const okBtn = mk(ok, danger ? "danger" : "go", true);
    row.appendChild(okBtn);
    dlg.appendChild(row);
    ov.appendChild(dlg);
    document.body.appendChild(ov);
    okBtn.focus();
    function close(val) {
      document.removeEventListener("keydown", onKey);
      ov.classList.add("out"); // 닫힐 때는 더 짧게 사라짐
      setTimeout(() => { ov.remove(); if (prev && prev.focus) prev.focus(); resolve(val); }, 140);
    }
    function onKey(e) { if (e.key === "Escape") close(false); }
    document.addEventListener("keydown", onKey);
  });
}
export const notify = (msg, title = "") => ask({ title, msg, single: true });
