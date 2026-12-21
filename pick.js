// Logic thuần (không gọi mạng) để chọn phương án vote và tìm pollId trong dữ liệu Zalo.
// Tách riêng để kiểm thử được bằng `npm test`.

// Từ phủ định: phương án có từ này đứng trước từ khoá ("Không tham gia", "Mình chưa đi")
// sẽ không được chọn ở bước "chứa từ khoá".
const NEGATIONS = ["không", "ko", "k", "hông", "hổng", "chưa", "chẳng", "chả", "khỏi", "no", "not"];

export function norm(s) {
    return String(s ?? "")
        .normalize("NFC")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

// Tách chữ theo ký tự chữ/số Unicode (giữ dấu tiếng Việt).
function words(s) {
    return s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// Vị trí (theo từ) mà dãy từ `kw` xuất hiện trong `text`, hoặc -1.
function wordIndexOf(textWords, kwWords) {
    if (kwWords.length === 0) return -1;
    outer: for (let i = 0; i + kwWords.length <= textWords.length; i++) {
        for (let j = 0; j < kwWords.length; j++) {
            if (textWords[i + j] !== kwWords[j]) continue outer;
        }
        return i;
    }
    return -1;
}

// Mọi phương án khớp một từ khoá, xếp theo: trùng hẳn → bắt đầu bằng từ khoá → chứa từ khoá;
// cùng mức thì theo thứ tự trong poll. Mỗi phương án có mặt một lần, ở mức khớp cao nhất của nó.
function keywordHits(opts, raw, rank) {
    const kw = norm(raw);
    if (!kw) return [];
    const kwWords = words(kw);
    const hits = [];
    const add = (tier, reason, test) => {
        for (const x of opts) {
            if (test(x) && !hits.some((h) => h.option === x.o)) hits.push({ option: x.o, reason, keyword: raw, rank, tier });
        }
    };
    add("exact", `trùng từ khoá "${raw}"`, (x) => x.text === kw || (kwWords.length && x.words.join(" ") === kwWords.join(" ")));
    add("starts", `bắt đầu bằng "${raw}"`, (x) => kwWords.length && wordIndexOf(x.words, kwWords) === 0);
    add("contains", `chứa "${raw}"`, (x) => {
        const idx = wordIndexOf(x.words, kwWords);
        if (idx <= 0) return false;
        const before = x.words.slice(0, idx);
        return !before.some((w) => NEGATIONS.includes(w));
    });
    return hits;
}

/**
 * Chọn phương án để vote.
 * Duyệt từ khoá theo thứ tự ưu tiên; với mỗi từ khoá, thử lần lượt:
 *   1. phương án trùng khớp hoàn toàn ("Có")
 *   2. phương án bắt đầu bằng từ khoá ("Có, mình đi")
 *   3. phương án chứa từ khoá như một từ riêng, và không có từ phủ định đứng trước ("Mình tham gia")
 * Không khớp từ khoá nào thì chọn phương án đầu tiên (nếu fallbackFirst) hoặc bỏ qua.
 *
 * Poll cho chọn nhiều (multi): phương án chọn như trên vẫn là phương án chính (option); `extra` thêm mọi
 * phương án khác khớp bất kỳ từ khoá nào (cùng luật), xếp theo thứ tự từ khoá rồi thứ tự trong poll.
 * Không khớp từ khoá nào thì vẫn chỉ vote một phương án đầu (extra rỗng).
 *
 * @param {{content: string, option_id: number}[]} options
 * @param {string[]} keywords
 * @param {boolean} fallbackFirst
 * @param {boolean} [multi]  poll cho chọn nhiều phương án
 * @returns {{option: object, reason: string, keyword: string|null, rank: number, tier: string, extra: object[]} | null}
 *   rank: vị trí (từ 0) của từ khoá đã khớp trong danh sách; -1 khi không khớp mà chọn phương án đầu.
 *   tier: "exact" | "starts" | "contains" | "fallback".
 *   extra: các phương án vote thêm, mỗi phần tử cùng dạng {option, reason, keyword, rank, tier}.
 */
export function pickOption(options, keywords, fallbackFirst, multi = false) {
    if (!Array.isArray(options) || options.length === 0) return null;

    const opts = options.map((o) => {
        const text = norm(o.content);
        return { o, text, words: words(text) };
    });

    let first = null;
    const extra = [];
    for (const [rank, raw] of (keywords ?? []).entries()) {
        const hits = keywordHits(opts, raw, rank);
        if (!hits.length) continue;
        if (!first) {
            first = hits[0];
            if (!multi) break;
        }
        for (const h of hits) {
            if (h.option !== first.option && !extra.some((e) => e.option === h.option)) extra.push(h);
        }
    }
    if (first) return { ...first, extra };

    if (fallbackFirst) {
        return { option: options[0], reason: "không khớp từ khoá → phương án đầu", keyword: null, rank: -1, tier: "fallback", extra: [] };
    }
    return null;
}

/**
 * Tìm pollId trong một object bất kỳ (nội dung tin nhắn group.poll, params của board...).
 * Zalo hay nhét JSON dạng chuỗi lồng nhau nên tự parse khi gặp.
 */
export function findPollId(value, depth = 0) {
    if (value == null || depth > 6) return null;
    if (typeof value === "string") {
        const s = value.trim();
        if (s.startsWith("{") || s.startsWith("[")) {
            try {
                return findPollId(JSON.parse(s), depth + 1);
            } catch {
                return null;
            }
        }
        return null;
    }
    if (typeof value !== "object") return null;
    for (const key of ["pollId", "poll_id"]) {
        if (key in value) {
            const n = Number(value[key]);
            if (Number.isFinite(n) && n > 0) return n;
        }
    }
    for (const v of Object.values(value)) {
        const found = findPollId(v, depth + 1);
        if (found) return found;
    }
    return null;
}

/**
 * Tìm sẵn danh sách phương án (kèm mã option_id) ngay trong tin báo poll mới, nếu Zalo có gửi kèm.
 * Có thì vote luôn, khỏi gọi thêm getPollDetail. Chỉ nhận khi mọi phần tử đều có option_id là số
 * và content là chuỗi, để không đoán bừa.
 * @returns {{content: string, option_id: number}[] | null}
 */
export function findPollOptions(value, depth = 0) {
    if (value == null || depth > 6) return null;
    if (typeof value === "string") {
        const s = value.trim();
        if (!(s.startsWith("{") || s.startsWith("["))) return null;
        try {
            return findPollOptions(JSON.parse(s), depth + 1);
        } catch {
            return null;
        }
    }
    if (typeof value !== "object") return null;
    if (Array.isArray(value)) {
        const ok =
            value.length > 0 &&
            value.every((o) => o && typeof o === "object" && typeof o.content === "string" && Number.isFinite(Number(o.option_id ?? NaN)) && o.option_id !== "" && o.option_id !== null);
        if (ok) return value.map((o) => ({ content: o.content, option_id: Number(o.option_id) }));
    }
    for (const v of Object.values(value)) {
        const found = findPollOptions(v, depth + 1);
        if (found) return found;
    }
    return null;
}
