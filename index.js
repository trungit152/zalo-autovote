// Zalo Auto-Vote: vote ngay khi có bình chọn (poll) mới trong các nhóm Zalo đã chọn.
// Chạy: `npm start` (hoặc nhấp đúp chay.bat) → trình duyệt tự mở trang quản lý http://localhost:5280
//
// Tuỳ chọn: --port=5280  --no-open (không tự mở trình duyệt)
// Dùng thư viện không chính thức zca-js (đăng nhập như Zalo Web).

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { exec } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Zalo, ThreadType, GroupEventType, GroupTopicType, CloseReason, LoginQRCallbackEventType } from "zca-js";
import { findPollId, findPollOptions } from "./pick.js";
import { setKeepWarm, connectionCount, isKeepWarm } from "./net.js";
import { createVoter, isGroupOn } from "./voter.js";
import { createDemoApi } from "./demo.js";
import { DEFAULT_CONFIG, normalizeConfig } from "./config.js";

const argv = process.argv.slice(2);
const argValue = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const DEMO = argv.includes("--demo"); // Zalo giả, không đăng nhập thật
const PORT = Number(argValue("port") ?? (DEMO ? 5281 : 5280));
const OPEN_BROWSER = !argv.includes("--no-open");

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const suffix = DEMO ? ".demo" : "";
const CONFIG_PATH = path.join(ROOT, `config${suffix}.json`);
const CRED_PATH = path.join(ROOT, "credentials.json");
const GROUPS_CACHE_PATH = path.join(ROOT, `groups-cache${suffix}.json`);
const ACTIVITY_PATH = path.join(ROOT, `activity${suffix}.jsonl`);
const POLL_EVENTS_PATH = path.join(ROOT, `poll-events${suffix}.jsonl`); // dữ liệu gốc tin báo poll (để đo / kiểm tra)
const APP_ID = "zalo-autovote";

const errMsg = (e) => (e && e.message) || String(e);
const KEEP_WARM_EVERY_MS = 20_000; // máy chủ poll Zalo đóng kết nối rảnh sau 30 giây (đã đo)

function parseMaybe(v) {
    if (typeof v !== "string") return v && typeof v === "object" ? v : null;
    try {
        return JSON.parse(v);
    } catch {
        return null;
    }
}

// Lưu nguyên dữ liệu tin báo poll (chỉ trên máy này) để kiểm tra Zalo gửi kèm những gì.
function savePollEvent(source, receivedAt, ev) {
    try {
        const line = JSON.stringify({ receivedAt, source, type: ev.type, threadId: ev.threadId, isSelf: ev.isSelf, data: ev.data }) + "\n";
        fs.appendFile(POLL_EVENTS_PATH, line, "utf8", () => {});
    } catch {}
}
const clock = () => new Date().toLocaleTimeString("vi-VN", { hour12: false });

function readJson(p, fallback) {
    try {
        return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
        return fallback;
    }
}

function writeJsonAtomic(p, data) {
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, p);
}

function openBrowser(url) {
    const cmd =
        process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => {});
}

// ───────────────────────── cấu hình ─────────────────────────

let config = normalizeConfig(fs.existsSync(CONFIG_PATH) ? readJson(CONFIG_PATH, DEFAULT_CONFIG) : DEFAULT_CONFIG);
writeJsonAtomic(CONFIG_PATH, config);
const getConfig = () => config;

function saveConfig(next) {
    config = normalizeConfig(next);
    writeJsonAtomic(CONFIG_PATH, config);
    broadcast("config", config);
}

// ───────────────────────── trạng thái + đẩy về giao diện ─────────────────────────

const state = {
    auth: { status: "starting", message: "Đang khởi động…", qr: null, scannedBy: null, user: null, retryAt: null },
    groups: readJson(GROUPS_CACHE_PATH, { list: [], updatedAt: null }),
    groupsLoading: false,
    logs: loadActivity(),
};

const clients = new Set();

function broadcast(type, data) {
    const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(payload);
}

function setAuth(patch) {
    state.auth = { ...state.auth, ...patch };
    broadcast("auth", state.auth);
}

function setGroups(patch) {
    Object.assign(state, patch);
    broadcast("groups", { ...state.groups, loading: state.groupsLoading });
}

function loadActivity() {
    try {
        const lines = fs.readFileSync(ACTIVITY_PATH, "utf8").trim().split("\n").slice(-300);
        return lines.map((l) => JSON.parse(l));
    } catch {
        return [];
    }
}

let logSeq = Date.now();
function report(entry) {
    const e = { id: ++logSeq, time: Date.now(), ...entry };
    state.logs.push(e);
    if (state.logs.length > 300) state.logs.splice(0, state.logs.length - 300);
    broadcast("log", e);
    try {
        fs.appendFileSync(ACTIVITY_PATH, JSON.stringify(e) + "\n", "utf8");
    } catch {}

    const icon = { voted: "✔", dry: "◌", skip: "–", error: "✘", info: "•" }[e.kind] ?? "•";
    const chosen = e.option ? [e.option, ...(e.extra ?? []).map((x) => x.option)] : [];
    const parts = [e.groupName && `[${e.groupName}]`, e.question && `"${e.question}"`, chosen.length && `→ "${chosen.join('", "')}"`, e.reason && `(${e.reason})`, e.text, e.ms != null && `${e.ms}ms`];
    console.log(`[${clock()}] ${icon} ${parts.filter(Boolean).join(" ")}`);
}

const info = (text) => report({ kind: "info", text });

// ───────────────────────── Zalo: đăng nhập, nhóm, nghe poll ─────────────────────────

let api = null; // phiên đang dùng
let loginToken = 0; // tăng mỗi lần bắt đầu đăng nhập mới để bỏ các luồng cũ
let reconnectTimer = null;
let reconnectDelay = 10_000;
const ZALO_OPTIONS = { selfListen: false, checkUpdate: false, logging: false };

const groupNameById = (gid) => state.groups.list.find((g) => g.id === gid)?.name ?? "";
const voter = createVoter({ getApi: () => api, getConfig, report, groupName: groupNameById, connections: connectionCount, isWarm: isKeepWarm });

// Máy chủ poll của phiên hiện tại (getPollDetail / votePoll đều gọi tới đây).
function pollOrigin() {
    try {
        return new URL(api?.zpwServiceMap?.group?.[0]).origin;
    } catch {
        return null;
    }
}

function applyNet() {
    setKeepWarm({ on: !!config.keepWarm && !!api && !DEMO, origin: pollOrigin(), everyMs: KEEP_WARM_EVERY_MS });
}

function dropSession() {
    setKeepWarm({ on: false });
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    const old = api;
    api = null;
    try {
        old?.listener.stop();
    } catch {}
}

async function loginWithSaved() {
    const token = ++loginToken;
    dropSession();
    if (DEMO) return onLoggedIn(createDemoApi());
    const cred = readJson(CRED_PATH, null);
    if (!cred) return startQR();
    setAuth({ status: "logging-in", message: "Đang đăng nhập bằng phiên đã lưu…", qr: null, retryAt: null });
    try {
        const next = await new Zalo(ZALO_OPTIONS).login(cred);
        if (token !== loginToken) return;
        await onLoggedIn(next);
    } catch (e) {
        if (token !== loginToken) return;
        info(`Phiên đăng nhập đã lưu không dùng được (${errMsg(e)}), cần quét QR lại`);
        startQR();
    }
}

function startQR() {
    const token = ++loginToken;
    dropSession();
    setAuth({ status: "qr", message: "Đang tạo mã QR…", qr: null, scannedBy: null, user: null, retryAt: null });
    if (DEMO) {
        setTimeout(() => token === loginToken && onLoggedIn(createDemoApi()), 1200);
        return;
    }

    new Zalo(ZALO_OPTIONS)
        .loginQR({}, (ev) => {
            if (token !== loginToken) {
                ev.actions?.abort?.();
                return;
            }
            switch (ev.type) {
                case LoginQRCallbackEventType.QRCodeGenerated:
                    setAuth({ status: "qr", qr: `data:image/png;base64,${ev.data.image}`, message: "Quét mã bằng Zalo trên điện thoại" });
                    break;
                case LoginQRCallbackEventType.QRCodeExpired:
                    setAuth({ status: "qr-expired", qr: null, message: "Mã QR đã hết hạn" });
                    ev.actions.abort();
                    break;
                case LoginQRCallbackEventType.QRCodeScanned:
                    setAuth({
                        status: "qr-scanned",
                        scannedBy: { name: ev.data.display_name, avatar: ev.data.avatar },
                        message: "Bấm xác nhận đăng nhập trên điện thoại",
                    });
                    break;
                case LoginQRCallbackEventType.QRCodeDeclined:
                    setAuth({ status: "qr-expired", qr: null, message: "Đăng nhập đã bị từ chối trên điện thoại" });
                    ev.actions.abort();
                    break;
                case LoginQRCallbackEventType.GotLoginInfo:
                    writeJsonAtomic(CRED_PATH, ev.data);
                    break;
            }
        })
        .then((next) => {
            if (token === loginToken && next) return onLoggedIn(next);
        })
        .catch((e) => {
            if (token !== loginToken || e?.name === "ZaloApiLoginQRAborted") return;
            setAuth({ status: "qr-expired", qr: null, message: `Đăng nhập lỗi: ${errMsg(e)}` });
        });
}

async function onLoggedIn(next) {
    api = next;
    reconnectDelay = 10_000;
    let user = state.auth.user;
    try {
        const { profile } = await next.fetchAccountInfo();
        user = { id: profile.userId ?? next.getOwnId(), name: profile.displayName || profile.zaloName, avatar: profile.avatar };
    } catch {
        user = user ?? { id: next.getOwnId(), name: state.auth.scannedBy?.name ?? "Tài khoản Zalo", avatar: state.auth.scannedBy?.avatar };
    }
    setAuth({ status: "connecting", message: "Đang kết nối nhận sự kiện…", qr: null, user });
    applyNet();
    wireListener(next);
    refreshGroups();
}

function scheduleReconnect(reason) {
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, 5 * 60_000);
    setAuth({ status: "reconnecting", message: reason, retryAt: Date.now() + delay });
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(loginWithSaved, delay);
}

function wireListener(session) {
    const listener = session.listener;
    const current = () => api === session; // bỏ qua sự kiện của phiên cũ

    // Đường chính: tạo poll → nhóm cập nhật "bảng tin" (board) kèm pollId.
    listener.on("group_event", (ev) => {
        if (!current() || ev.type !== GroupEventType.UPDATE_BOARD) return;
        const receivedAt = Date.now();
        const topic = ev.data?.groupTopic;
        if (!topic || topic.type !== GroupTopicType.Poll) return;
        const params = parseMaybe(topic.params);
        voter.handlePoll(ev.threadId, findPollId(topic.params) ?? findPollId(topic), "board", ev.data?.groupName, {
            receivedAt,
            serverTs: Number(topic.createTime) || null,
            options: findPollOptions(topic.params) ?? findPollOptions(ev.data),
            title: params?.title ?? params?.question,
        });
        savePollEvent("board", receivedAt, ev);
    });

    // Đường dự phòng: tin nhắn loại group.poll trong khung chat.
    listener.on("message", (msg) => {
        if (!current() || msg.type !== ThreadType.Group || msg.isSelf) return;
        const receivedAt = Date.now();
        if (msg.data?.msgType !== "group.poll") return;
        const content = parseMaybe(msg.data.content);
        const params = parseMaybe(content?.params);
        voter.handlePoll(msg.threadId, findPollId(msg.data.content), "message", undefined, {
            receivedAt,
            serverTs: Number(msg.data.ts) || null,
            options: findPollOptions(msg.data.content),
            title: params?.question ?? params?.title ?? content?.title,
        });
        savePollEvent("message", receivedAt, msg);
    });

    listener.on("connected", async () => {
        if (!current()) return;
        reconnectDelay = 10_000;
        setAuth({ status: "connected", message: "", retryAt: null });
        info("Đã kết nối, đang canh poll mới");
        if (config.scanOnStart && !config.paused) {
            const r = await voter.scanOpenPolls();
            if (r.found) info(`Quét lúc khởi động: ${r.found} poll đang mở chưa vote`);
        }
    });

    listener.on("error", (e) => {
        if (current()) console.log(`[${clock()}] Lỗi kết nối: ${errMsg(e)}`);
    });

    // Thư viện tự thử nối lại; nếu bỏ cuộc sẽ phát "closed" ở dưới.
    listener.on("disconnected", (code) => {
        if (current() && code !== CloseReason.DuplicateConnection) {
            setAuth({ status: "reconnecting", message: "Mất kết nối, đang tự nối lại", retryAt: null });
        }
    });

    listener.on("closed", (code, reason) => {
        if (!current()) return;
        if (code === CloseReason.DuplicateConnection) {
            api = null;
            setAuth({
                status: "kicked",
                message: "Tài khoản vừa mở Zalo Web ở trình duyệt/máy khác nên tool bị ngắt (Zalo chỉ cho 1 phiên web).",
            });
            info("Bị ngắt do Zalo Web mở ở nơi khác");
            return;
        }
        scheduleReconnect(`Mất kết nối (mã ${code}${reason ? `: ${reason}` : ""})`);
    });

    listener.start({ retryOnClose: true });
}

async function refreshGroups() {
    if (!api || state.groupsLoading) return;
    setGroups({ groupsLoading: true });
    try {
        const { gridVerMap } = await api.getAllGroups();
        const ids = Object.keys(gridVerMap ?? {});
        const list = [];
        for (let i = 0; i < ids.length; i += 50) {
            const res = await api.getGroupInfo(ids.slice(i, i + 50));
            for (const g of Object.values(res.gridInfoMap ?? {})) {
                list.push({ id: String(g.groupId), name: g.name, avatar: g.avt || g.fullAvt || "", members: g.totalMember ?? null });
            }
        }
        list.sort((a, b) => a.name.localeCompare(b.name, "vi"));
        state.groups = { list, updatedAt: Date.now() };
        writeJsonAtomic(GROUPS_CACHE_PATH, state.groups);

        // cập nhật tên nhóm trong config nếu nhóm đổi tên
        let renamed = false;
        const next = structuredClone(config);
        for (const g of list) {
            if (next.groups[g.id] && next.groups[g.id].name !== g.name) {
                next.groups[g.id].name = g.name;
                renamed = true;
            }
        }
        if (renamed) saveConfig(next);
    } catch (e) {
        info(`Không tải được danh sách nhóm: ${errMsg(e)}`);
    } finally {
        setGroups({ groupsLoading: false });
    }
}

function logout() {
    loginToken++;
    dropSession();
    if (!DEMO) {
        try {
            fs.unlinkSync(CRED_PATH);
        } catch {}
    }
    setAuth({ status: "logged-out", message: "Đã đăng xuất", qr: null, scannedBy: null, user: null, retryAt: null });
    info("Đã đăng xuất");
}

// ───────────────────────── HTTP ─────────────────────────

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

function sendJson(res, code, data) {
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
}

function serveFile(res, file) {
    fs.readFile(file, (err, buf) => {
        if (err) return sendJson(res, 404, { error: "not found" });
        res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
        res.end(buf);
    });
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on("data", (c) => {
            size += c.length;
            if (size > 1_000_000) {
                reject(new Error("body too large"));
                req.destroy();
            } else chunks.push(c);
        });
        req.on("end", () => {
            try {
                resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
            } catch (e) {
                reject(e);
            }
        });
        req.on("error", reject);
    });
}

// Chỉ nhận yêu cầu từ chính trang quản lý trên máy này (chặn trang web lạ gọi vào localhost).
function isTrusted(req) {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) return false;
    const origin = req.headers.origin;
    if (origin) {
        try {
            const o = new URL(origin);
            if (!["localhost", "127.0.0.1", "[::1]"].includes(o.hostname) || Number(o.port) !== PORT) return false;
        } catch {
            return false;
        }
    }
    if (req.method === "POST" && !(req.headers["content-type"] ?? "").startsWith("application/json")) return false;
    return true;
}

const routes = {
    "GET /api/ping": () => ({ app: APP_ID }),
    "GET /api/state": () => ({
        demo: DEMO,
        auth: state.auth,
        config,
        groups: { ...state.groups, loading: state.groupsLoading },
        logs: state.logs.slice(-200),
    }),
    "POST /api/config": (body) => {
        saveConfig(body);
        applyNet();
        return { ok: true, config };
    },
    "POST /api/login/qr": () => (startQR(), { ok: true }),
    "POST /api/reconnect": () => (loginWithSaved(), { ok: true }),
    "POST /api/logout": () => (logout(), { ok: true }),
    "POST /api/groups/refresh": () => (refreshGroups(), { ok: true }),
    "POST /api/scan": async () => {
        if (!api) return { ok: false, error: "Chưa kết nối Zalo" };
        if (config.paused) return { ok: false, error: "Đang tạm dừng tự động vote" };
        const r = await voter.scanOpenPolls();
        info(`Quét thủ công ${r.groups} nhóm: ${r.found ? `${r.found} poll đang mở chưa vote` : "không có poll nào cần vote"}`);
        return { ok: true, ...r };
    },
    "POST /api/logs/clear": () => {
        state.logs = [];
        try {
            fs.writeFileSync(ACTIVITY_PATH, "", "utf8");
        } catch {}
        broadcast("logs-cleared", {});
        return { ok: true };
    },
    "POST /api/demo/poll": () => {
        if (!DEMO || !api?.createPoll) return { ok: false, error: "Chỉ dùng trong chế độ demo" };
        const on = Object.keys(config.groups).filter((gid) => isGroupOn(config, gid));
        const pool = on.length ? on : state.groups.list.map((g) => g.id);
        return { ok: true, ...api.createPoll(pool[Math.floor(Math.random() * pool.length)]) };
    },
    "POST /api/quit": () => {
        setTimeout(() => {
            dropSession();
            process.exit(0);
        }, 200);
        return { ok: true };
    },
};

const server = http.createServer(async (req, res) => {
    if (!isTrusted(req)) return sendJson(res, 403, { error: "forbidden" });
    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write(": ok\n\n");
        clients.add(res);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        req.on("close", () => {
            clearInterval(ping);
            clients.delete(res);
        });
        return;
    }

    const handler = routes[`${req.method} ${url.pathname}`];
    if (handler) {
        try {
            const body = req.method === "POST" ? await readBody(req) : null;
            return sendJson(res, 200, await handler(body));
        } catch (e) {
            return sendJson(res, 400, { error: errMsg(e) });
        }
    }

    if (req.method !== "GET") return sendJson(res, 404, { error: "not found" });
    if (url.pathname === "/" || url.pathname === "/index.html") return serveFile(res, path.join(PUBLIC_DIR, "index.html"));
    // Ô "Thử" trên giao diện dùng chung đúng hàm chọn phương án của tool.
    if (url.pathname === "/pick.js") return serveFile(res, path.join(ROOT, "pick.js"));
    const file = path.normalize(path.join(PUBLIC_DIR, url.pathname));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 404, { error: "not found" });
    serveFile(res, file);
});

const APP_URL = `http://127.0.0.1:${PORT}`;

server.on("error", async (e) => {
    if (e.code !== "EADDRINUSE") throw e;
    // Tool đã chạy sẵn → chỉ mở lại trang quản lý, không chạy bản thứ hai (2 bản sẽ đá nhau khỏi Zalo).
    try {
        const r = await fetch(`http://127.0.0.1:${PORT}/api/ping`);
        if ((await r.json()).app === APP_ID) {
            console.log(`Tool đã chạy sẵn, mở trang quản lý: ${APP_URL}`);
            if (OPEN_BROWSER) openBrowser(APP_URL);
            process.exit(0);
        }
    } catch {}
    console.error(`Cổng ${PORT} đang bị chương trình khác dùng. Chạy với cổng khác: node index.js --port=5290`);
    process.exit(1);
});

server.listen(PORT, "127.0.0.1", () => {
    console.log(`Zalo Auto-Vote${DEMO ? " (DEMO – Zalo giả)" : ""} đang chạy. Trang quản lý: ${APP_URL}`);
    console.log("Giữ cửa sổ này mở; đóng cửa sổ là tool dừng.\n");
    if (OPEN_BROWSER) openBrowser(APP_URL);
    loginWithSaved();
});

process.on("SIGINT", () => {
    dropSession();
    process.exit(0);
});
