// Kết nối HTTP tới Zalo: giữ sẵn kết nối để vote nhanh hơn, và đếm số kết nối mới (để đo).
//
// Node mặc định đóng kết nối rảnh sau 4 giây, nên poll tới sau vài phút là phải mở kết nối mới
// (TCP + TLS, khoảng 60-70 ms, có lần vài trăm ms). "Giữ kết nối sẵn" thì:
//   - kết nối rảnh được giữ lâu (không tự đóng sau 4 giây);
//   - định kỳ gửi một yêu cầu trống (không kèm tài khoản) tới máy chủ poll để máy chủ không đóng nó.
import dc from "node:diagnostics_channel";
import { Agent, setGlobalDispatcher } from "undici";

const LONG_KEEPALIVE = 10 * 60_000;

let agent = null;
let warmTimer = null;
let warmOrigin = null;
let connects = 0;

// Mỗi lần fetch phải mở kết nối mới (TCP+TLS) thì tăng 1.
dc.subscribe("undici:client:connected", () => connects++);
export const connectionCount = () => connects;

function useAgent(keepAliveMs) {
    const old = agent;
    agent = keepAliveMs ? new Agent({ keepAliveTimeout: keepAliveMs, keepAliveMaxTimeout: keepAliveMs }) : new Agent();
    setGlobalDispatcher(agent);
    old?.close().catch(() => {});
}
useAgent(0); // mặc định giống Node

// Gọi trống (không tham số, không tài khoản) đúng đường dẫn hỏi chi tiết poll: máy chủ trả 200 và giữ kết nối.
// Lưu ý (đã đo): gọi trang gốc "/" thì máy chủ trả 404 rồi ĐÓNG kết nối, không giữ được gì.
async function ping(origin) {
    try {
        const res = await fetch(`${origin}/api/poll/detail`, { headers: { "User-Agent": "Mozilla/5.0" } });
        await res.arrayBuffer();
    } catch {}
}

/**
 * Bật/tắt giữ kết nối sẵn tới `origin` (máy chủ poll, ví dụ https://tt-group-wpa.chat.zalo.me).
 * @param {{on: boolean, origin?: string, everyMs?: number}} opts
 */
export function setKeepWarm({ on, origin, everyMs = 20_000 }) {
    clearInterval(warmTimer);
    warmTimer = null;
    const want = on && origin ? origin : null;
    if (!want) {
        if (warmOrigin !== null || agent === null) useAgent(0);
        warmOrigin = null;
        return;
    }
    if (warmOrigin === null) useAgent(LONG_KEEPALIVE);
    warmOrigin = want;
    ping(want); // mở sẵn ngay
    warmTimer = setInterval(() => ping(want), everyMs);
    warmTimer.unref?.();
}

export const isKeepWarm = () => warmOrigin !== null;
