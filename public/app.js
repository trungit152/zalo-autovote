// Trang quản lý Zalo Auto-Vote (bản đơn giản):
//   trạng thái + công tắc tổng → các nhóm đang tự vote (mỗi nhóm: các bước ưu tiên + ô thử) → lịch sử → cài đặt khác.

import { pickOption } from "/pick.js"; // đúng hàm tool dùng để chọn phương án

// ───────────────────────── tiện ích ─────────────────────────

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fold = (s) =>
    String(s ?? "")
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .replace(/đ/gi, "d")
        .toLowerCase();
const cleanWord = (s) => String(s).normalize("NFC").replace(/\s+/g, " ").trim();

const S = {
    demo: false,
    online: true,
    auth: { status: "starting" },
    config: null,
    groups: { list: [], loading: false },
    logs: [],
    ui: { picker: false, pickerSearch: "", moreOpen: false, freshLog: null, freshCard: null, tryOpen: {}, tryText: {}, tryMulti: {} },
};

const LOGIN_STATES = ["logged-out", "qr", "qr-scanned", "qr-expired"];
const needsLogin = () => LOGIN_STATES.includes(S.auth.status);

async function get(path) {
    return (await fetch(path)).json();
}

async function post(path, body = {}) {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return res.json();
}

let toastTimer;
function toast(msg, kind = "", ms = 1800) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = `show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.className = kind), ms);
}

function fmtTime(t) {
    const d = new Date(t);
    const hm = d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false });
    return d.toDateString() === new Date().toDateString() ? hm : `${d.getDate()}/${d.getMonth() + 1} ${hm}`;
}

// Giữ con trỏ, chữ đang gõ và vị trí cuộn khi vẽ lại một vùng.
function withFocus(fn) {
    const a = document.activeElement;
    const key = a?.dataset?.fk;
    const val = a && "value" in a ? a.value : undefined;
    let sel = null;
    try {
        sel = key && a.selectionStart != null ? [a.selectionStart, a.selectionEnd] : null;
    } catch {}
    const scrolls = [...document.querySelectorAll("[data-scroll]")].map((el) => [el.dataset.scroll, el.scrollTop]);
    fn();
    for (const [k, top] of scrolls) {
        const el = document.querySelector(`[data-scroll="${k}"]`);
        if (el) el.scrollTop = top;
    }
    if (!key) return;
    const n = document.querySelector(`[data-fk="${CSS.escape(key)}"]`);
    if (!n || n === document.activeElement) return;
    if (val !== undefined && n.value !== val) n.value = val;
    n.focus({ preventScroll: true });
    if (sel) {
        try {
            n.setSelectionRange(...sel);
        } catch {}
    }
}

// Bấm 2 lần để xác nhận (không dùng hộp thoại của trình duyệt).
function confirmClick(el, label, action) {
    if (el.dataset.armed) {
        delete el.dataset.armed;
        action();
        return;
    }
    const original = el.innerHTML;
    el.dataset.armed = "1";
    el.innerHTML = label;
    el.classList.add("confirm");
    setTimeout(() => {
        if (!el.dataset.armed) return;
        delete el.dataset.armed;
        el.innerHTML = original;
        el.classList.remove("confirm");
    }, 5000);
}

function avatarHTML(g, size = "") {
    const name = g.name || "?";
    const initials =
        name
            .replace(/[^\p{L}\p{N}\s]/gu, " ")
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map((w) => w[0])
            .join("")
            .toUpperCase() || "?";
    const hue = [...name].reduce((h, c) => (h * 31 + c.codePointAt(0)) % 360, 7);
    if (g.avatar && /^https?:\/\//.test(g.avatar)) {
        return `<img class="avatar ${size}" src="${esc(g.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-ph="${esc(initials)}" style="--h:${hue}">`;
    }
    return `<span class="avatar ${size}" style="--h:${hue}">${esc(initials)}</span>`;
}

// ───────────────────────── dữ liệu ─────────────────────────

const zaloGroup = (id) => S.groups.list.find((g) => g.id === id);
const isOn = (id) => {
    const g = S.config.groups[id];
    return !!g && g.enabled !== false;
};
const groupName = (id) => zaloGroup(id)?.name || S.config.groups[id]?.name || id;

function activeGroups() {
    return Object.keys(S.config.groups)
        .filter(isOn)
        .map((id) => ({ id, ...S.config.groups[id], name: groupName(id), info: zaloGroup(id) }))
        .sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

let saveTimer = null;
let saveSeq = 0;
function changeConfig(mutate) {
    mutate(S.config);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 0); // lưu ngay (gộp các thay đổi trong cùng một thao tác)
}
async function flushSave() {
    saveTimer = null;
    const seq = ++saveSeq;
    try {
        const r = await post("/api/config", S.config);
        if (r.error) throw new Error(r.error);
        if (seq === saveSeq && !saveTimer) toast("Đã lưu ✓", "", 1000);
    } catch (e) {
        toast(`Lưu thất bại: ${e.message}`, "err", 4000);
    }
}

function addGroup(id) {
    const info = zaloGroup(id);
    changeConfig((c) => {
        if (c.groups[id]) c.groups[id].enabled = true;
        else c.groups[id] = { name: info?.name ?? "", enabled: true, keywords: [], fallback: "first" };
    });
    S.ui.picker = false;
    S.ui.pickerSearch = "";
    S.ui.freshCard = id;
    renderPicker();
    renderHero();
    renderGroups();
    const input = $(`[data-fk="kw:${CSS.escape(id)}"]`);
    input?.closest(".gcard")?.scrollIntoView({ behavior: "smooth", block: "center" });
    input?.focus({ preventScroll: true });
}

function removeGroup(id) {
    changeConfig((c) => (c.groups[id].enabled = false)); // giữ từ khoá để thêm lại sau
    renderHero();
    renderGroups();
    toast(`Đã bỏ “${groupName(id)}”. Thêm lại lúc nào cũng được, từ khoá vẫn giữ nguyên.`, "", 3200);
}

function setWords(id, words) {
    changeConfig((c) => (c.groups[id].keywords = words));
    renderGroupCard(id);
}

function addWords(id, text) {
    const words = [...(S.config.groups[id].keywords ?? [])];
    const seen = new Set(words.map(fold));
    let added = 0;
    for (const part of String(text).split(/[,;\n]/)) {
        const w = cleanWord(part);
        if (w && !seen.has(fold(w))) {
            words.push(w);
            seen.add(fold(w));
            added++;
        }
    }
    if (added) setWords(id, words);
    return added;
}

// ───────────────────────── vẽ: khung ─────────────────────────

function renderHeader() {
    const u = S.auth.user;
    $("#header").innerHTML = `
        <div class="header-in">
            <div class="brand"><span class="logo"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
                Zalo Auto-Vote ${S.demo ? `<span class="demo-tag">DEMO</span>` : ""}</div>
            ${
                u && !needsLogin() && S.online
                    ? `<div class="account">${avatarHTML(u, "sm")}<span class="acc-name" title="${esc(u.name)}">${esc(u.name)}</span>
                        <button class="btn ghost sm" data-act="logout">Đăng xuất</button></div>`
                    : ""
            }
        </div>`;
}

function renderFooter() {
    $("#footer").textContent = "Author: Trungdz";
}

function renderMain() {
    const main = $("#main");
    if (needsLogin()) {
        main.dataset.view = "login";
        main.innerHTML = loginHTML();
        return;
    }
    if (main.dataset.view !== "dash") {
        main.dataset.view = "dash";
        main.innerHTML = `
            <div class="banners" id="banners"></div>
            <section class="card hero" id="hero"></section>
            <section>
                <div class="block-head"><h2>Nhóm tự vote</h2><button class="btn" data-act="open-picker">+ Thêm nhóm</button></div>
                <div class="cards" id="cards"></div>
            </section>
            <section>
                <div class="block-head"><h2 id="history-title">Lịch sử vote</h2><span id="history-actions"></span></div>
                <div class="card"><ul class="history" id="history" data-scroll="history"></ul></div>
            </section>
            <details class="card more" id="more"></details>`;
    }
    renderBanners();
    renderHero();
    renderGroups();
    renderHistory();
    renderMore();
}

function renderAll() {
    renderHeader();
    renderMain();
    renderFooter();
}

function renderBanners() {
    const el = $("#banners");
    if (!el) return;
    const b = [];
    if (S.demo) b.push(["info", "<b>Chế độ DEMO:</b> Zalo giả, không đụng tới tài khoản thật.", `<button class="btn sm" data-act="demo-poll">Giả lập có poll mới</button>`]);
    if (S.config?.dryRun) b.push(["warn", "<b>Đang chạy thử:</b> tool chỉ ghi lại sẽ vote gì, không vote thật.", `<button class="btn sm" data-act="dry-off">Tắt chạy thử</button>`]);
    el.innerHTML = b.map(([k, html, act]) => `<div class="banner b-${k}"><div>${html}</div>${act}</div>`).join("");
}

function heroState() {
    const n = activeGroups().length;
    const st = S.auth.status;
    if (!S.online) return { cls: "err", icon: "!", title: "Tool đã tắt", sub: "Chạy lại chay.bat, trang này sẽ tự kết nối lại." };
    if (st === "kicked")
        return { cls: "err", icon: "!", title: "Đang không tự vote", sub: "Zalo Web vừa mở ở trình duyệt khác nên tool bị ngắt. Đóng Zalo Web rồi bấm Kết nối lại.", action: `<button class="btn" data-act="reconnect">Kết nối lại</button>` };
    if (st === "reconnecting") {
        const wait = S.auth.retryAt ? ` Thử lại sau <b data-countdown="${S.auth.retryAt}"></b>.` : "";
        return { cls: "warn", icon: "↻", title: "Mất kết nối Zalo", sub: `Tool đang tự kết nối lại.${wait}`, action: S.auth.retryAt ? `<button class="btn ghost" data-act="reconnect">Thử ngay</button>` : "" };
    }
    if (st !== "connected") return { cls: "", icon: `<span class="spin"></span>`, title: "Đang kết nối Zalo…", sub: "" };
    if (S.config.paused) return { cls: "", icon: "‖", title: "Đã tắt tự động vote", sub: "Poll mới sẽ không được vote. Gạt công tắc để bật lại." };
    if (n === 0) return { cls: "warn", icon: "+", title: "Chưa chọn nhóm nào", sub: "Bấm “+ Thêm nhóm” để chọn nhóm muốn tự vote." };
    return {
        cls: "ok",
        icon: `<span class="pulse"></span>`,
        title: `Đang tự vote cho ${n} nhóm`,
        sub: S.config.dryRun ? "Đang chạy thử: chỉ ghi lại, không vote thật." : "Có poll mới ở các nhóm dưới đây là tool vote ngay.",
    };
}

function renderHero() {
    const el = $("#hero");
    if (!el) return;
    const h = heroState();
    const on = !S.config.paused;
    el.innerHTML = `
        <div class="hero-icon ${h.cls ? `st-${h.cls}` : ""}">${h.icon}</div>
        <div class="hero-text"><div class="hero-title">${h.title}</div>${h.sub ? `<div class="hero-sub">${h.sub}</div>` : ""}</div>
        <div class="hero-side">
            ${h.action ?? ""}
            <label class="master ${on ? "" : "off"}" title="Bật/tắt tự động vote cho mọi nhóm">
                <span class="switch big"><input type="checkbox" data-act="master" aria-label="Tự động vote" ${on ? "checked" : ""} ${S.online ? "" : "disabled"}><span></span></span>
                <small>${on ? "ĐANG BẬT" : "ĐANG TẮT"}</small>
            </label>
        </div>`;
    tickCountdown();
}

// ───────────────────────── vẽ: đăng nhập ─────────────────────────

function loginHTML() {
    const a = S.auth;
    let box;
    if (a.status === "qr" && a.qr) {
        box = `<img class="qr" src="${esc(a.qr)}" alt="Mã QR đăng nhập Zalo"><p class="qr-cap">Mã tự đổi sau khoảng 100 giây</p>`;
    } else if (a.status === "qr") {
        box = `<div class="qr-ph"><span class="spin lg"></span><span>Đang tạo mã QR…</span></div>`;
    } else if (a.status === "qr-scanned") {
        box = `<div class="qr-ph scanned">${avatarHTML({ name: a.scannedBy?.name, avatar: a.scannedBy?.avatar }, "xl")}
            <b>${esc(a.scannedBy?.name)}</b><span>Bấm <b>Đăng nhập</b> trên điện thoại để xác nhận</span></div>`;
    } else {
        box = `<div class="qr-ph"><span>${esc(a.message || "Chưa đăng nhập")}</span>
            <button class="btn" data-act="login-qr">${a.status === "qr-expired" ? "Tạo mã mới" : "Tạo mã QR đăng nhập"}</button></div>`;
    }
    return `
        <div class="card login">
            <div>
                <h1>Đăng nhập Zalo</h1>
                <p class="sub">Đăng nhập một lần, tool sẽ tự vote poll mới trong các nhóm bạn chọn.</p>
                <ol class="steps">
                    <li><span>Mở <b>Zalo</b> trên điện thoại</span></li>
                    <li><span>Bấm biểu tượng <b>quét mã QR</b> ở góc trên, cạnh ô tìm kiếm</span></li>
                    <li><span>Quét mã bên cạnh rồi bấm <b>Đăng nhập</b></span></li>
                </ol>
                <p class="author">Author: Trungdz</p>
            </div>
            <div class="qr-box">${box}</div>
        </div>`;
}

// ───────────────────────── vẽ: thẻ nhóm ─────────────────────────

// Thẻ nhóm hiện cách chọn dưới dạng các bước, xét từ trên xuống:
//   ① có chữ "A"   ② có chữ "B"   …   ↳ không khớp bước nào thì …
// Ô "Thử" chạy đúng hàm chọn phương án của tool và tô sáng bước đã khớp.

function stepsHTML(g) {
    const n = g.keywords.length;
    const rows = g.keywords.map(
        (w, i) => `
        <li class="step" data-step="${i}">
            <span class="num">${i + 1}</span>
            <span class="step-text">Phương án có chữ <b class="kw">${esc(w)}</b></span>
            <span class="step-tools">
                <button class="icon-btn" data-act="kw-up" data-i="${i}" title="Ưu tiên hơn (đưa lên)" aria-label="Đưa “${esc(w)}” lên" ${i === 0 ? "disabled" : ""}>↑</button>
                <button class="icon-btn" data-act="kw-down" data-i="${i}" title="Ưu tiên kém hơn (đưa xuống)" aria-label="Đưa “${esc(w)}” xuống" ${i === n - 1 ? "disabled" : ""}>↓</button>
                <button class="icon-btn del" data-act="kw-del" data-i="${i}" title="Xoá “${esc(w)}”" aria-label="Xoá “${esc(w)}”">✕</button>
            </span>
        </li>`,
    );
    const skipAll = !n && g.fallback === "skip";
    return `
        <ol class="steps-list">
            ${rows.join("")}
            <li class="step add">
                <span class="num">+</span>
                <input class="kw-input" data-fk="kw:${esc(g.id)}" aria-label="Thêm từ khoá"
                    placeholder="${n ? "Thêm từ khoá khác, nhấn Enter" : "Gõ từ khoá rồi nhấn Enter, ví dụ: có"}">
            </li>
            <li class="step fallback ${skipAll ? "warn" : ""}" data-step="fallback">
                <span class="num">↳</span>
                <span class="step-text">${n ? "Không khớp bước nào thì" : "Chưa có từ khoá, mọi poll sẽ"}</span>
                <span class="choice">
                    <button data-act="fallback" data-v="first" class="${g.fallback !== "skip" ? "active" : ""}">Vote phương án đầu tiên</button>
                    <button data-act="fallback" data-v="skip" class="${g.fallback === "skip" ? "active" : ""}">Không vote</button>
                </span>
            </li>
        </ol>`;
}

function cardHTML(g) {
    const meta = g.info?.members != null ? `${g.info.members} thành viên` : "";
    const fresh = S.ui.freshCard === g.id ? "fresh" : "";
    const tryOpen = !!S.ui.tryOpen[g.id];
    return `
        <article class="card gcard ${fresh}" data-gid="${esc(g.id)}">
            <div class="gc-head">
                ${avatarHTML({ name: g.name, avatar: g.info?.avatar })}
                <div class="gc-title"><div class="gc-name" title="${esc(g.name)}">${esc(g.name)}</div>${meta ? `<div class="gc-meta">${meta}</div>` : ""}</div>
                <button class="remove-btn" data-act="remove" title="Bỏ nhóm này khỏi danh sách tự vote">Bỏ nhóm ✕</button>
            </div>
            <div class="gc-how">${
                g.keywords.length > 1
                    ? "Có poll mới, tool xét <b>từ bước 1 trở xuống</b>. Bước nào có phương án khớp thì vote luôn, không xét các bước sau. Poll cho chọn nhiều thì vote hết các phương án khớp."
                    : g.keywords.length
                      ? "Có poll mới, tool vote phương án có chữ dưới đây. Poll cho chọn nhiều thì vote hết các phương án có chữ đó."
                      : "Thêm từ khoá để tool vote đúng phương án có chữ đó."
            }</div>
            ${stepsHTML(g)}
            <details class="try" data-act-toggle="try" ${tryOpen ? "open" : ""}>
                <summary>Thử xem tool sẽ chọn gì</summary>
                <div class="try-body">
                    <textarea data-fk="try:${esc(g.id)}" rows="4" spellcheck="false"
                        placeholder="Gõ các phương án của một poll, mỗi dòng một phương án. Ví dụ:&#10;Không đi&#10;Có, mình đi&#10;Để sau">${esc(S.ui.tryText[g.id] ?? "")}</textarea>
                    <label class="try-multi"><input type="checkbox" data-act="try-multi" ${S.ui.tryMulti[g.id] ? "checked" : ""}> Poll cho chọn nhiều phương án</label>
                    <div class="try-result"></div>
                </div>
            </details>
        </article>`;
}

// Chạy thử chọn phương án cho một thẻ: tô sáng bước khớp + phương án được chọn.
function updateTry(id) {
    const card = $(`.gcard[data-gid="${CSS.escape(id)}"]`);
    if (!card) return;
    const g = S.config.groups[id];
    const out = card.querySelector(".try-result");
    for (const el of card.querySelectorAll(".step.hit")) el.classList.remove("hit");
    const lines = (S.ui.tryText[id] ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    if (!S.ui.tryOpen[id] || !lines.length) {
        out.innerHTML = "";
        return;
    }
    const options = lines.map((content, i) => ({ content, option_id: i }));
    const r = pickOption(options, g.keywords, g.fallback !== "skip", !!S.ui.tryMulti[id]);
    const stepEl = card.querySelector(`[data-step="${r && r.rank >= 0 ? r.rank : "fallback"}"]`);
    stepEl?.classList.add("hit");
    for (const h of r?.extra ?? []) card.querySelector(`[data-step="${h.rank}"]`)?.classList.add("hit");
    const voted = new Set(r ? [r.option, ...r.extra.map((h) => h.option)] : []);

    const none = g.keywords.length ? "Không khớp bước nào" : "Chưa có từ khoá";
    const how = !r
        ? `${none} nên <b>không vote</b>.`
        : r.rank >= 0
          ? `Khớp <b>bước ${r.rank + 1}</b> (chữ “${esc(r.keyword)}”).${r.extra.length ? ` Poll cho chọn nhiều nên vote thêm ${r.extra.length} phương án khớp khác, cùng một lần.` : ""}`
          : `${none} nên vote <b>phương án đầu tiên</b>.`;
    const list = options
        .map((o) => `<li class="${voted.has(o) ? "picked" : ""}">${voted.has(o) ? "✓ " : ""}${esc(o.content)}</li>`)
        .join("");
    out.innerHTML = `<div class="try-how ${r ? "" : "none"}">${how}</div><ul class="try-opts">${list}</ul>`;
}

function renderGroups() {
    const el = $("#cards");
    if (!el) return;
    const list = activeGroups();
    withFocus(() => {
        el.innerHTML = list.length
            ? list.map(cardHTML).join("")
            : `<div class="card empty-groups"><b>Chưa có nhóm nào</b><span>Chọn nhóm Zalo muốn tool tự vote khi có poll mới.</span>
                <button class="btn lg" data-act="open-picker">+ Thêm nhóm</button></div>`;
    });
    S.ui.freshCard = null;
    for (const g of list) updateTry(g.id);
}

function renderGroupCard(id) {
    const card = $(`.gcard[data-gid="${CSS.escape(id)}"]`);
    const g = activeGroups().find((x) => x.id === id);
    if (!card || !g) return renderGroups();
    withFocus(() => {
        card.outerHTML = cardHTML(g);
    });
    updateTry(id);
}

// ───────────────────────── vẽ: chọn nhóm ─────────────────────────

function renderPicker() {
    const root = $("#picker");
    if (!S.ui.picker) {
        root.hidden = true;
        root.innerHTML = "";
        return;
    }
    root.hidden = false;
    const q = fold(S.ui.pickerSearch.trim());
    const avail = S.groups.list.filter((g) => !isOn(g.id) && (!q || fold(g.name).includes(q)));
    let list;
    if (avail.length) {
        list = avail
            .map(
                (g) => `<li><button class="pick" data-act="pick" data-gid="${esc(g.id)}">${avatarHTML(g)}
                    <span class="pick-name"><span>${esc(g.name)}</span>${g.members != null ? `<small>${g.members} thành viên</small>` : ""}</span>
                    <span class="pick-add">+ Thêm</span></button></li>`,
            )
            .join("");
    } else if (q) list = `<li class="pick-empty">Không tìm thấy nhóm nào có tên “${esc(S.ui.pickerSearch.trim())}”.</li>`;
    else if (S.groups.loading) list = `<li class="pick-empty"><span class="spin"></span> Đang tải danh sách nhóm…</li>`;
    else if (S.groups.list.length) list = `<li class="pick-empty">Bạn đã thêm tất cả các nhóm.</li>`;
    else list = `<li class="pick-empty">Chưa có danh sách nhóm. Bấm “Tải lại danh sách nhóm” ở dưới.</li>`;

    withFocus(() => {
        root.innerHTML = `
            <div class="modal-bg" data-act="close-picker"></div>
            <div class="modal" role="dialog" aria-modal="true" aria-label="Chọn nhóm để tự vote">
                <div class="modal-head"><h3>Chọn nhóm để tự vote</h3><button class="x-btn" data-act="close-picker" aria-label="Đóng">×</button></div>
                <div class="modal-search"><input type="search" data-fk="picker-search" placeholder="Tìm theo tên nhóm (gõ không dấu cũng được)…" value="${esc(S.ui.pickerSearch)}"></div>
                <ul class="pick-list" data-scroll="picker">${list}</ul>
                <div class="modal-foot">${
                    S.groups.loading
                        ? `<span class="spin"></span> Đang tải danh sách nhóm…`
                        : `Không thấy nhóm cần tìm? <button class="linkbtn" data-act="refresh-groups">Tải lại danh sách nhóm</button>`
                }</div>
            </div>`;
    });
}

function openPicker() {
    S.ui.picker = true;
    S.ui.pickerSearch = "";
    renderPicker();
    $('[data-fk="picker-search"]')?.focus();
}

function closePicker() {
    S.ui.picker = false;
    renderPicker();
}

// ───────────────────────── vẽ: lịch sử & cài đặt khác ─────────────────────────

function historyItemHTML(e) {
    const icon = { voted: "✓", dry: "○", skip: "–", error: "!" }[e.kind] ?? "•";
    const qtext = e.question ? `“${esc(e.question)}”` : "Poll mới";
    const lower = (s) => (s ? s[0].toLowerCase() + s.slice(1) : "");
    let line;
    const more = (e.extra ?? []).map((x) => `, <b>${esc(x.option)}</b>`).join("");
    if (e.kind === "voted") line = `${qtext} → đã vote <b>${esc(e.option)}</b>${more}`;
    else if (e.kind === "dry") line = `${qtext} → sẽ vote <b>${esc(e.option)}</b>${more}<span class="tag">chạy thử</span>`;
    else if (e.kind === "skip") line = `${qtext} → không vote: ${esc(lower(e.text))}${e.option ? ` (đã chọn “${esc(e.option)}”)` : ""}`;
    else line = `${e.question ? `${qtext} → ` : ""}${esc(e.text)}`;
    // Vì sao chọn phương án này (bản ghi cũ chỉ có e.reason)
    let why = "";
    if (e.kind === "voted" || e.kind === "dry") {
        if (e.rank >= 0) why = `khớp bước ${e.rank + 1} (chữ “${esc(e.keyword)}”)`;
        else if (e.tier === "fallback") why = "không khớp bước nào → phương án đầu tiên";
        else if (e.reason) why = esc(e.reason);
        if (e.extra?.length) why += ` · poll cho chọn nhiều nên vote thêm ${e.extra.length} phương án khớp khác`;
        if (e.extraError) why += ` · chưa vote thêm được các phương án khớp khác (${esc(e.extraError)})`;
    }
    const t = e.timing;
    let tip = "";
    if (t && t.totalMs != null) {
        why = `${why ? `${why} · ` : ""}xong sau ${t.totalMs} ms`;
        tip = [
            t.zaloMs == null
                ? ""
                : t.zaloMs < 0
                  ? "Chưa đo được Zalo báo tới sau bao lâu: đồng hồ máy đang chậm hơn giờ Zalo (đồng bộ giờ Windows rồi thử lại)"
                  : `Zalo báo tới sau ${t.zaloMs} ms (theo đồng hồ máy; lệch giờ thì số này lệch theo)`,
            `Tool vote xong sau ${t.totalMs} ms kể từ lúc nhận tin báo:`,
            t.detailMs != null ? `  • hỏi chi tiết poll: ${t.detailMs} ms` : "  • bỏ qua bước hỏi chi tiết (vote ngay từ tin báo)",
            t.voteMs != null ? `  • gửi vote: ${t.voteMs} ms` : "",
            t.newConn ? "  • phải mở kết nối mới tới Zalo" : "  • dùng kết nối có sẵn",
            t.extraMs != null ? `Sau đó vote thêm các phương án khớp khác (hỏi chi tiết poll + gửi vote): ${t.extraMs} ms` : "",
        ].filter(Boolean).join("\n");
    }
    if (why) line += `<span class="h-why">${why}</span>`;
    return `
        <li class="h ${e.kind} ${e.id === S.ui.freshLog ? "fresh" : ""}" ${tip ? `title="${esc(tip)}"` : ""}>
            <span class="h-icon">${icon}</span>
            <div class="h-body">
                <div class="h-top"><span class="h-group">${esc(e.groupName || e.groupId || "")}</span><span class="h-time">${fmtTime(e.time)}</span></div>
                <div class="h-line">${line}</div>
            </div>
        </li>`;
}

function renderHistory() {
    const el = $("#history");
    if (!el) return;
    const items = S.logs.filter((e) => e.kind !== "info");
    const today = new Date().toDateString();
    const votedToday = items.filter((e) => e.kind === "voted" && new Date(e.time).toDateString() === today).length;
    $("#history-title").innerHTML = `Lịch sử vote<small>hôm nay đã vote ${votedToday} poll</small>`;
    $("#history-actions").innerHTML = items.length ? `<button class="btn ghost sm" data-act="clear-logs">Xoá lịch sử</button>` : "";
    withFocus(() => {
        el.innerHTML = items.length
            ? items.slice(-100).reverse().map(historyItemHTML).join("")
            : `<li class="history-empty">Chưa có poll nào. Khi có poll mới ở nhóm đã chọn, kết quả sẽ hiện ở đây.</li>`;
    });
}

function toggleRowHTML(key, title, desc) {
    return `
        <label class="row-toggle">
            <div><div class="t">${title}</div><div class="d">${desc}</div></div>
            <span class="switch"><input type="checkbox" data-act="set" data-key="${key}" ${S.config[key] ? "checked" : ""}><span></span></span>
        </label>`;
}

function renderMore() {
    const el = $("#more");
    if (!el) return;
    const connected = S.auth.status === "connected";
    el.open = S.ui.moreOpen;
    el.innerHTML = `
        <summary>Cài đặt khác</summary>
        <div class="more-body">
            ${toggleRowHTML("dryRun", "Chạy thử", "Chỉ ghi lại sẽ vote gì, không vote thật. Nên bật khi thử lần đầu.")}
            ${toggleRowHTML("scanOnStart", "Vote bù khi mở tool", "Khi mở tool (hoặc kết nối lại), vote luôn các poll còn mở mà bạn chưa vote ở các nhóm đã chọn.")}
            ${toggleRowHTML("keepWarm", "Giữ kết nối sẵn (vote nhanh hơn)", "Giữ đường truyền tới máy chủ poll của Zalo luôn mở, khỏi mất thời gian mở lại khi có poll. Tool gửi một yêu cầu trống mỗi 20 giây, không kèm tài khoản.")}
            ${toggleRowHTML("fastPath", "Vote ngay từ tin báo", "Nếu tin báo poll mới có sẵn danh sách phương án thì vote luôn, bỏ bước hỏi chi tiết poll. Không có thì tự làm như cũ.")}
            <div><button class="btn ghost" data-act="scan" ${connected ? "" : "disabled"}>Vote ngay các poll đang mở ở nhóm đã chọn</button></div>
            <div class="more-foot">
                <span>Đóng trang này tool vẫn tự vote. Tool chỉ dừng khi tắt cửa sổ đen hoặc bấm “Tắt tool”.</span>
                <button class="btn ghost sm" data-act="quit">Tắt tool</button>
            </div>
        </div>`;
}

function tickCountdown() {
    for (const el of document.querySelectorAll("[data-countdown]")) {
        el.textContent = `${Math.max(0, Math.round((Number(el.dataset.countdown) - Date.now()) / 1000))} giây`;
    }
}
setInterval(tickCountdown, 1000);

// ───────────────────────── thao tác ─────────────────────────

document.addEventListener("click", async (e) => {
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const gid = el.closest("[data-gid]")?.dataset.gid ?? el.dataset.gid;
    switch (el.dataset.act) {
        case "open-picker":
            openPicker();
            break;
        case "close-picker":
            closePicker();
            break;
        case "pick":
            addGroup(gid);
            break;
        case "remove":
            removeGroup(gid);
            break;
        case "kw-del":
            setWords(
                gid,
                S.config.groups[gid].keywords.filter((_, i) => i !== Number(el.dataset.i)),
            );
            break;
        case "kw-up":
        case "kw-down": {
            const i = Number(el.dataset.i);
            const j = el.dataset.act === "kw-up" ? i - 1 : i + 1;
            const words = [...S.config.groups[gid].keywords];
            if (j < 0 || j >= words.length) break;
            [words[i], words[j]] = [words[j], words[i]];
            setWords(gid, words);
            // giữ con trỏ ở nút vừa bấm để bấm tiếp được (đi theo từ khoá)
            const card = $(`.gcard[data-gid="${CSS.escape(gid)}"]`);
            const again = card?.querySelector(`[data-act="${el.dataset.act}"][data-i="${j}"]`);
            (again && !again.disabled ? again : card?.querySelector(`[data-step="${j}"] .icon-btn:not(:disabled)`))?.focus();
            card?.querySelector(`[data-step="${j}"]`)?.classList.add("moved");
            break;
        }
        case "fallback":
            changeConfig((c) => (c.groups[gid].fallback = el.dataset.v));
            renderGroupCard(gid);
            break;
        case "refresh-groups":
            post("/api/groups/refresh");
            break;
        case "scan": {
            el.disabled = true;
            el.innerHTML = `<span class="spin"></span> Đang quét…`;
            const r = await post("/api/scan");
            if (!r.ok) toast(r.error, "err", 3000);
            else toast(r.found ? `Tìm thấy ${r.found} poll chưa vote, xem Lịch sử vote` : "Không có poll đang mở nào cần vote", "", 2600);
            renderMore();
            break;
        }
        case "demo-poll": {
            const r = await post("/api/demo/poll");
            if (r.ok) toast(`Có poll mới ở “${r.group}”`, "", 1800);
            break;
        }
        case "dry-off":
            changeConfig((c) => (c.dryRun = false));
            renderBanners();
            renderHero();
            renderMore();
            break;
        case "login-qr":
            post("/api/login/qr");
            break;
        case "reconnect":
            post("/api/reconnect");
            break;
        case "logout":
            confirmClick(el, "Bấm lần nữa để đăng xuất", () => post("/api/logout"));
            break;
        case "clear-logs":
            confirmClick(el, "Bấm lần nữa để xoá", () => post("/api/logs/clear"));
            break;
        case "quit":
            confirmClick(el, "Bấm lần nữa để tắt tool", () => post("/api/quit"));
            break;
    }
});

document.addEventListener("change", (e) => {
    const el = e.target;
    if (el.dataset.act === "master") {
        changeConfig((c) => (c.paused = !el.checked));
        renderHero();
    } else if (el.dataset.act === "try-multi") {
        const gid = el.closest("[data-gid]").dataset.gid;
        S.ui.tryMulti[gid] = el.checked;
        updateTry(gid);
    } else if (el.dataset.act === "set") {
        changeConfig((c) => (c[el.dataset.key] = el.checked));
        renderBanners();
        renderHero();
    }
});

document.addEventListener("input", (e) => {
    const el = e.target;
    if (el.dataset.fk === "picker-search") {
        S.ui.pickerSearch = el.value;
        renderPicker();
    } else if (el.dataset.fk?.startsWith("try:")) {
        const gid = el.closest("[data-gid]").dataset.gid;
        S.ui.tryText[gid] = el.value;
        updateTry(gid);
    } else if (el.classList.contains("kw-input") && /[,;]/.test(el.value)) {
        // dán "có, tham gia" → thêm cả hai
        const gid = el.closest("[data-gid]").dataset.gid;
        const parts = el.value.split(/[,;]/);
        el.value = parts.pop();
        addWords(gid, parts.join(","));
    }
});

document.addEventListener("keydown", (e) => {
    const el = e.target;
    if (e.key === "Escape" && S.ui.picker) {
        closePicker();
        return;
    }
    if (el.dataset?.fk === "picker-search" && e.key === "Enter") {
        e.preventDefault();
        const first = $(".pick[data-act='pick']");
        if (first) addGroup(first.dataset.gid);
        return;
    }
    if (el.classList?.contains("kw-input") && e.key === "Enter") {
        e.preventDefault();
        const gid = el.closest("[data-gid]").dataset.gid;
        const text = el.value;
        el.value = "";
        if (!addWords(gid, text) && text.trim()) toast("Từ khoá này đã có", "", 1200);
    }
});

// Rời ô nhập mà còn chữ chưa thêm → thêm luôn (bỏ qua trường hợp ô bị vẽ lại).
document.addEventListener("focusout", (e) => {
    const el = e.target;
    if (!el.classList?.contains("kw-input")) return;
    setTimeout(() => {
        if (!el.isConnected || document.activeElement === el || !el.value.trim()) return;
        const gid = el.closest("[data-gid]")?.dataset.gid;
        const text = el.value;
        el.value = "";
        if (gid) addWords(gid, text);
    }, 0);
});

document.addEventListener(
    "toggle",
    (e) => {
        if (e.target.id === "more") S.ui.moreOpen = e.target.open;
        if (e.target.classList?.contains("try")) {
            const gid = e.target.closest("[data-gid]").dataset.gid;
            if (!!S.ui.tryOpen[gid] === e.target.open) return; // thẻ vừa được vẽ lại, không phải người bấm
            S.ui.tryOpen[gid] = e.target.open;
            updateTry(gid);
            if (e.target.open) e.target.querySelector("textarea")?.focus({ preventScroll: true });
        }
    },
    true,
);

// Ảnh đại diện lỗi → chữ cái đầu
document.addEventListener(
    "error",
    (e) => {
        const img = e.target;
        if (img.tagName !== "IMG" || !img.classList.contains("avatar")) return;
        const span = document.createElement("span");
        span.className = img.className;
        span.style.cssText = img.style.cssText;
        span.textContent = img.dataset.ph || "?";
        img.replaceWith(span);
    },
    true,
);

// ───────────────────────── nhận dữ liệu từ tool ─────────────────────────

async function loadState() {
    const st = await get("/api/state");
    S.demo = st.demo;
    S.auth = st.auth;
    S.config = st.config;
    S.groups = st.groups;
    S.logs = st.logs;
    S.online = true;
    renderAll();
}

function connectEvents() {
    const es = new EventSource("/api/events");
    let hadError = false;
    let offlineTimer = null;

    es.onopen = () => {
        clearTimeout(offlineTimer);
        if (hadError) {
            hadError = false;
            loadState().catch(() => {});
        }
    };
    es.onerror = () => {
        hadError = true;
        clearTimeout(offlineTimer);
        offlineTimer = setTimeout(() => {
            S.online = false;
            renderHeader();
            renderHero();
        }, 1500);
    };

    es.addEventListener("auth", (e) => {
        const wasLogin = needsLogin();
        const prev = S.auth.status;
        S.auth = JSON.parse(e.data);
        renderHeader();
        if (wasLogin !== needsLogin() || needsLogin()) renderMain();
        else {
            renderHero();
            if ((prev === "connected") !== (S.auth.status === "connected")) renderMore();
        }
    });
    es.addEventListener("config", (e) => {
        const cfg = JSON.parse(e.data);
        if (saveTimer || JSON.stringify(cfg) === JSON.stringify(S.config)) return;
        S.config = cfg;
        renderBanners();
        renderHero();
        renderGroups();
        renderMore();
    });
    es.addEventListener("groups", (e) => {
        S.groups = JSON.parse(e.data);
        renderGroups();
        renderPicker();
    });
    es.addEventListener("log", (e) => {
        const entry = JSON.parse(e.data);
        S.logs.push(entry);
        if (S.logs.length > 300) S.logs.shift();
        S.ui.freshLog = entry.id;
        renderHistory();
    });
    es.addEventListener("logs-cleared", () => {
        S.logs = [];
        renderHistory();
    });
}

loadState()
    .catch(() => {
        S.online = false;
        renderHeader();
    })
    .finally(connectEvents);
