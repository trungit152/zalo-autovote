// Đọc / chuẩn hoá cấu hình. Tách riêng để kiểm thử được (npm test).

export const DEFAULT_CONFIG = { paused: false, scanOnStart: false, dryRun: false, keepWarm: true, fastPath: true, groups: {} };

const cleanWords = (arr) =>
    Array.isArray(arr) ? [...new Set(arr.map((k) => String(k).replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 50) : [];

// Mỗi nhóm: { name, enabled, keywords: [] (mặc định trống), fallback: "first" | "skip" }.
// Bản cũ có danh sách từ khoá chung tự điền sẵn: bỏ đi, nhóm nào chưa có từ khoá riêng thì để trống.
export function normalizeConfig(raw) {
    raw = raw && typeof raw === "object" ? raw : {};
    const legacyFallback = raw.fallbackFirstOption === false ? "skip" : "first";
    const groups = {};
    for (const [id, g] of Object.entries(raw.groups && typeof raw.groups === "object" ? raw.groups : {})) {
        if (!/^\d+$/.test(id) || !g || typeof g !== "object") continue; // bỏ ID mẫu / rác
        groups[id] = {
            name: String(g.name ?? ""),
            enabled: g.enabled !== false,
            keywords: cleanWords(g.keywords),
            fallback: g.fallback === "first" || g.fallback === "skip" ? g.fallback : legacyFallback,
        };
    }
    return {
        paused: raw.paused === true,
        scanOnStart: raw.scanOnStart === true,
        dryRun: raw.dryRun === true,
        keepWarm: raw.keepWarm !== false, // giữ kết nối sẵn tới máy chủ poll (mặc định bật)
        fastPath: raw.fastPath !== false, // tin báo có sẵn phương án thì vote luôn (mặc định bật)
        groups,
    };
}
