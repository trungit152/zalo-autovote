// Xử lý một poll: lấy chi tiết → chọn phương án → vote. Không phụ thuộc zca-js để kiểm thử được bằng API giả.
import { pickOption } from "./pick.js";

const BOARD_TYPE_POLL = 3; // BoardType.Poll trong zca-js
const errMsg = (e) => (e && e.message) || String(e);

/** Nhóm có đang bật tự vote không. */
export function isGroupOn(cfg, groupId) {
    const g = cfg.groups?.[String(groupId)];
    return !!g && g.enabled !== false;
}

/**
 * Từ khoá và cách xử lý khi không khớp của một nhóm. Mỗi nhóm có danh sách riêng (mặc định trống);
 * không khớp từ khoá nào (hoặc chưa có từ khoá) thì vote phương án đầu, trừ khi nhóm chọn "skip".
 */
export function groupRules(cfg, groupId) {
    const g = cfg.groups?.[String(groupId)] ?? {};
    return { keywords: Array.isArray(g.keywords) ? g.keywords : [], fallbackFirst: g.fallback !== "skip" };
}

/**
 * @param {object} deps
 * @param {() => object} deps.getApi     API zca-js đang dùng (đổi khi kết nối lại)
 * @param {() => object} deps.getConfig  cấu hình hiện tại
 * @param {(entry: object) => void} deps.report  ghi một dòng hoạt động
 * @param {(groupId: string) => string} [deps.groupName]
 * @param {() => number} [deps.connections]  số kết nối HTTP mới đã mở (để đo)
 * @param {() => boolean} [deps.isWarm]  đang giữ kết nối sẵn không (để đo)
 */
export function createVoter({ getApi, getConfig, report, groupName = () => "", connections = () => 0, isWarm = () => false }) {
    const handledPolls = new Set(); // poll đã xử lý xong (đã vote / bỏ qua có chủ đích)
    const inFlight = new Set();

    const nameOf = (cfg, gid, hint) => cfg.groups?.[gid]?.name || groupName(gid) || hint || gid;

    /**
     * @param {object} [meta]  thông tin kèm theo tin báo:
     *   receivedAt  lúc tool nhận tin báo (ms), serverTs  giờ máy chủ Zalo trong tin báo (ms),
     *   options     danh sách phương án có sẵn trong tin báo (nếu có) → vote luôn, khỏi hỏi chi tiết,
     *   title       câu hỏi trong tin báo.
     */
    async function handlePoll(groupId, pollId, source, groupNameHint, meta = {}) {
        const receivedAt = meta.receivedAt ?? Date.now();
        groupId = String(groupId);
        const cfg = getConfig();
        if (!isGroupOn(cfg, groupId)) return "not-watched";
        if (!pollId) return "no-poll-id";
        if (handledPolls.has(pollId) || inFlight.has(pollId)) return "duplicate";

        const base = { groupId, groupName: nameOf(cfg, groupId, groupNameHint), pollId, source };
        if (cfg.paused) {
            if (source !== "scan") report({ ...base, kind: "skip", text: "Tự động vote đang tắt" });
            return "paused";
        }

        inFlight.add(pollId);
        const c0 = connections();
        // Đo: Zalo mất bao lâu để báo tới tool, tool mất bao lâu từng bước.
        const timing = { zaloMs: meta.serverTs ? receivedAt - meta.serverTs : null, detailMs: null, voteMs: null, totalMs: null, fast: false, newConn: false, warm: !!isWarm() };
        const finish = () => {
            timing.totalMs = Date.now() - receivedAt;
            timing.newConn = connections() > c0;
            return timing;
        };
        const api = getApi();
        const { keywords, fallbackFirst } = groupRules(cfg, groupId);
        const picked = (choice, extra = choice.extra ?? []) => ({
            option: choice.option.content,
            reason: choice.reason,
            keyword: choice.keyword,
            rank: choice.rank,
            tier: choice.tier,
            ...(extra.length ? { extra: extra.map((h) => ({ option: h.option.content, keyword: h.keyword, rank: h.rank })) } : {}),
        });

        // Đường nhanh đã vote phương án chính; tin báo không cho biết poll có cho chọn nhiều không,
        // nên hỏi chi tiết poll rồi vote lại cả bộ (phương án chính + các phương án khớp khác).
        async function voteExtra(firstId) {
            const t0 = Date.now();
            try {
                const poll = await api.getPollDetail(pollId);
                if (poll.allow_multi_choices !== true || poll.closed) return { extra: [] };
                const all = pickOption(poll.options, keywords, false, true);
                const extra = all ? [all, ...all.extra].filter((h) => h.option.option_id !== firstId) : [];
                if (!extra.length) return { extra: [] };
                // Gửi cả bộ, kể cả phương án đã vote: Zalo nhận danh sách này là toàn bộ lựa chọn của mình.
                await api.votePoll(pollId, [firstId, ...extra.map((h) => h.option.option_id)]);
                timing.extraMs = Date.now() - t0;
                return { extra };
            } catch (e) {
                return { extra: [], error: errMsg(e) };
            }
        }

        try {
            // Đường nhanh: tin báo đã có sẵn phương án kèm mã → chọn và vote luôn.
            if (cfg.fastPath !== false && !cfg.dryRun && Array.isArray(meta.options) && meta.options.length && source !== "scan") {
                const choice = pickOption(meta.options, keywords, fallbackFirst);
                if (choice) {
                    const info = { ...base, question: meta.title ?? "", options: meta.options.map((o) => o.content) };
                    try {
                        const tv = Date.now();
                        await api.votePoll(pollId, choice.option.option_id);
                        timing.voteMs = Date.now() - tv;
                        timing.fast = true;
                        handledPolls.add(pollId);
                    } catch (e) {
                        timing.fastError = errMsg(e); // không sao: đi tiếp đường thường bên dưới
                    }
                    if (timing.fast) {
                        const ms = Date.now() - receivedAt;
                        finish();
                        // Còn phương án khác khớp từ khoá thì xem poll có cho chọn nhiều không để vote thêm.
                        const more = choice.tier !== "fallback" && pickOption(meta.options, keywords, false, true).extra.length > 0;
                        const add = more ? await voteExtra(choice.option.option_id) : { extra: [] };
                        report({
                            ...info,
                            kind: "voted",
                            ...picked(choice, add.extra),
                            ...(add.extra.length ? { multi: true } : {}),
                            ...(add.error ? { extraError: add.error } : {}),
                            ms,
                            timing,
                        });
                        return "voted";
                    }
                }
            }

            const td = Date.now();
            const poll = await api.getPollDetail(pollId);
            timing.detailMs = Date.now() - td;
            const info = { ...base, question: poll.question, options: (poll.options ?? []).map((o) => o.content) };
            const multi = poll.allow_multi_choices === true;

            if (poll.closed) {
                report({ ...info, kind: "skip", text: "Poll đã khoá" });
                handledPolls.add(pollId);
                return "closed";
            }
            const mine = poll.options?.find((o) => o.voted);
            if (mine) {
                if (source !== "scan") report({ ...info, kind: "skip", option: mine.content, text: "Bạn đã tự vote từ trước" });
                handledPolls.add(pollId);
                return "already-voted";
            }

            const choice = pickOption(poll.options, keywords, fallbackFirst, multi);
            if (!choice) {
                report({ ...info, kind: "skip", text: "Không khớp bước nào (đã chọn Không vote)" });
                handledPolls.add(pollId);
                return "no-match";
            }
            const multiInfo = choice.extra.length ? { multi: true } : {};

            if (cfg.dryRun) {
                report({ ...info, kind: "dry", ...picked(choice), ...multiInfo, text: "Chạy thử: không vote thật", timing: finish() });
                handledPolls.add(pollId);
                return "dry-run";
            }

            // Poll cho chọn nhiều: gửi mọi phương án khớp trong MỘT lần vote, phương án chính đứng đầu,
            // nên phương án chính vẫn được vote nhanh như khi chỉ chọn một.
            const tv = Date.now();
            let extra = choice.extra;
            let extraError = null;
            if (extra.length) {
                try {
                    await api.votePoll(pollId, [choice.option.option_id, ...extra.map((h) => h.option.option_id)]);
                } catch (e) {
                    // Không vote được cả bộ thì ít nhất vote phương án chính.
                    extraError = errMsg(e);
                    extra = [];
                    await api.votePoll(pollId, choice.option.option_id);
                }
            } else {
                await api.votePoll(pollId, choice.option.option_id);
            }
            timing.voteMs = Date.now() - tv;
            handledPolls.add(pollId);
            report({
                ...info,
                kind: "voted",
                ...picked(choice, extra),
                ...multiInfo,
                ...(extraError ? { extraError } : {}),
                ms: Date.now() - receivedAt,
                timing: finish(),
            });
            return "voted";
        } catch (e) {
            // Không đánh dấu handled: lần sau có sự kiện của poll này sẽ thử lại.
            report({ ...base, kind: "error", text: `Không vote được: ${errMsg(e)}` });
            return "error";
        } finally {
            inFlight.delete(pollId);
        }
    }

    /** Vote các poll đang mở mà mình chưa vote ở các nhóm đang bật. Trả về số poll đã xử lý. */
    async function scanOpenPolls() {
        const cfg = getConfig();
        const ids = Object.keys(cfg.groups ?? {}).filter((gid) => isGroupOn(cfg, gid));
        let found = 0;
        for (const gid of ids) {
            try {
                const res = await getApi().getListBoard({ count: 20 }, gid);
                for (const item of res?.items ?? []) {
                    if (item.boardType !== BOARD_TYPE_POLL) continue;
                    const p = item.data;
                    if (!p || p.closed || p.options?.some((o) => o.voted)) continue;
                    found++;
                    await handlePoll(gid, p.poll_id, "scan");
                }
            } catch (e) {
                report({ kind: "error", groupId: gid, groupName: nameOf(cfg, gid), text: `Không quét được nhóm: ${errMsg(e)}` });
            }
        }
        return { groups: ids.length, found };
    }

    return { handlePoll, scanOpenPolls };
}
