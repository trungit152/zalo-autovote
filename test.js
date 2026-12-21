// Kiểm thử logic chọn phương án và tìm pollId: `npm test`
import assert from "node:assert/strict";
import { pickOption, findPollId, findPollOptions } from "./pick.js";
import { createVoter, groupRules, isGroupOn } from "./voter.js";
import { normalizeConfig } from "./config.js";

const opts = (...names) => names.map((content, i) => ({ content, option_id: 100 + i }));
const pick = (options, kw, fb = true) => pickOption(options, kw, fb)?.option.content ?? null;

const cases = [
    ["trùng khớp hoàn toàn", pick(opts("Không", "Có"), ["có"]), "Có"],
    ["không nhầm 'Không có' với 'có'", pick(opts("Không có", "Có"), ["có"]), "Có"],
    ["bắt đầu bằng từ khoá", pick(opts("Bận", "Có, mình đi"), ["có"]), "Có, mình đi"],
    ["chứa từ khoá", pick(opts("Bận rồi", "Mình tham gia"), ["tham gia"]), "Mình tham gia"],
    ["bỏ qua phương án phủ định", pick(opts("Không tham gia", "Mình tham gia"), ["tham gia"]), "Mình tham gia"],
    ["phủ định 'chưa'", pick(opts("Mình chưa đi", "Mình đi"), ["đi"]), "Mình đi"],
    ["từ khoá theo thứ tự ưu tiên", pick(opts("OK", "Tham gia"), ["tham gia", "ok"]), "Tham gia"],
    ["không phân biệt hoa thường / dấu câu", pick(opts("ĐĂNG KÝ!!!", "Huỷ"), ["đăng ký"]), "ĐĂNG KÝ!!!"],
    ["không khớp → phương án đầu", pick(opts("Thứ 2", "Thứ 3"), ["có"]), "Thứ 2"],
    ["không khớp, tắt fallback → bỏ qua", pick(opts("Thứ 2", "Thứ 3"), ["có"], false), null],
    ["'đi' không khớp chữ 'điện'", pick(opts("Điện thoại", "Laptop"), ["đi"], false), null],
    ["Unicode tổ hợp (NFD) vẫn khớp", pick(opts("Có".normalize("NFD")), ["có"], false), "Có".normalize("NFD")],
    ["poll rỗng", pickOption([], ["có"], true), null],
    // Thứ tự ưu tiên: từ khoá đứng trước thắng, bất kể thứ tự phương án hay mức độ khớp
    ["ưu tiên theo thứ tự từ khoá [A,B]", pick(opts("B", "A"), ["A", "B"]), "A"],
    ["ưu tiên theo thứ tự từ khoá [B,A]", pick(opts("A", "B"), ["B", "A"]), "B"],
    ["từ khoá trước (chứa) thắng từ khoá sau (trùng hẳn)", pick(opts("Mình chọn A", "B"), ["A", "B"]), "Mình chọn A"],
    ["cùng khớp một từ khoá → phương án đứng trước", pick(opts("A sáng", "A chiều"), ["A"]), "A sáng"],
    [
        "trả về số thứ tự từ khoá đã khớp",
        (({ keyword, rank, tier }) => ({ keyword, rank, tier }))(pickOption(opts("Lẩu", "Có ăn"), ["có", "ăn"], true)),
        { keyword: "có", rank: 0, tier: "starts" },
    ],
    ["khớp từ khoá số 2", pickOption(opts("Không", "Ăn"), ["có", "ăn"], true).rank, 1],
    ["không khớp → rank -1, tier fallback", (({ rank, tier }) => ({ rank, tier }))(pickOption(opts("X", "Y"), ["có"], true)), { rank: -1, tier: "fallback" }],
    ["pollId trong params dạng chuỗi JSON", findPollId('{"pollId":123456,"title":"Ăn trưa?"}'), 123456],
    ["poll_id lồng sâu", findPollId({ content: { params: JSON.stringify({ data: { poll_id: "789" } }) } }), 789],
    ["không có pollId", findPollId({ title: "abc" }), null],
];

// ── Mô phỏng luồng vote với API Zalo giả ──
function fakeApi(polls, board = {}) {
    const calls = { detail: [], vote: [] };
    return {
        calls,
        async getPollDetail(id) {
            calls.detail.push(id);
            await new Promise((r) => setTimeout(r, 5));
            if (!polls[id]) throw new Error("poll không tồn tại");
            return polls[id];
        },
        async votePoll(id, optionId) {
            calls.vote.push([id, optionId]);
            if (polls[id].rejectMulti && Array.isArray(optionId)) throw new Error("Zalo từ chối vote nhiều");
            if (polls[id].failVoteOnce) {
                polls[id].failVoteOnce = false;
                throw new Error("lỗi mạng giả");
            }
        },
        async getListBoard(_opts, gid) {
            return { items: board[gid] ?? [] };
        },
    };
}
const poll = (id, names, extra = {}) => ({
    poll_id: id,
    question: `Poll ${id}`,
    closed: false,
    options: opts(...names).map((o) => ({ ...o, voted: false })),
    ...extra,
});
const baseCfg = {
    dryRun: false,
    groups: { G1: { name: "Nhóm 1", keywords: ["có"] }, G2: { name: "Nhóm 2", keywords: ["tham gia"] } },
};
function makeVoter(api, cfg = baseCfg, reports = []) {
    return createVoter({ getApi: () => api, getConfig: () => cfg, report: (r) => reports.push(r) });
}

{
    const api = fakeApi({
        1: poll(1, ["Không", "Có"]),
        2: poll(2, ["Có", "Tham gia"]),
        3: poll(3, ["Có"], { closed: true }),
        4: { ...poll(4, ["Có"]), options: [{ content: "Có", option_id: 1, voted: true }] },
        5: poll(5, ["Có"], { failVoteOnce: true }),
    });
    const v = makeVoter(api);
    cases.push(["vote đúng phương án ở nhóm được chọn", await v.handlePoll("G1", 1, "board"), "voted"]);
    cases.push(["gửi đúng option_id", api.calls.vote[0], [1, 101]]);
    cases.push(["nhóm không chọn → không đụng tới", await v.handlePoll("G9", 99, "board"), "not-watched"]);

    // Sự kiện board và tin nhắn group.poll đến cùng lúc → chỉ vote 1 lần
    const both = await Promise.all([v.handlePoll("G2", 2, "board"), v.handlePoll("G2", 2, "message")]);
    cases.push(["2 sự kiện cùng lúc chỉ vote 1 lần", both.sort(), ["duplicate", "voted"]]);
    cases.push(["mỗi nhóm dùng từ khoá của nhóm đó", api.calls.vote.at(-1), [2, 101]]);
    cases.push(["sự kiện lặp lại sau khi đã vote", await v.handlePoll("G2", 2, "board"), "duplicate"]);

    cases.push(["poll đã khoá → bỏ qua", await v.handlePoll("G1", 3, "board"), "closed"]);
    cases.push(["đã tự vote trước → không động vào", await v.handlePoll("G1", 4, "board"), "already-voted"]);
    cases.push(["lỗi mạng lần đầu → báo lỗi", await v.handlePoll("G1", 5, "board"), "error"]);
    cases.push(["sự kiện sau đó → thử lại được", await v.handlePoll("G1", 5, "board"), "voted"]);
    cases.push(["không có pollId", await v.handlePoll("G1", null, "board"), "no-poll-id"]);
    cases.push(["tổng số lần gọi vote", api.calls.vote.length, 4]);
}
{
    const api = fakeApi({ 7: poll(7, ["Có"]) });
    const v = makeVoter(api, { ...baseCfg, dryRun: true });
    cases.push(["chạy thử → không vote thật", [await v.handlePoll("G1", 7, "board"), api.calls.vote.length], ["dry-run", 0]]);
}
{
    const api = fakeApi(
        { 8: poll(8, ["Có"]), 9: poll(9, ["Có"]) },
        { G1: [{ boardType: 3, data: poll(8, ["Có"]) }, { boardType: 1, data: {} }, { boardType: 3, data: poll(9, ["Có"], { closed: true }) }] },
    );
    const r = await makeVoter(api).scanOpenPolls();
    cases.push(["quét poll đang mở: chỉ vote poll còn mở", [api.calls.vote, r.found], [[[8, 100]], 1]]);
}
{
    // Nhóm tắt (giữ từ khoá), tạm dừng toàn bộ, tuỳ chọn "không khớp" riêng từng nhóm
    const api = fakeApi({ 10: poll(10, ["Lẩu", "Nướng"]), 11: poll(11, ["Lẩu", "Nướng"]), 12: poll(12, ["Có"]), 13: poll(13, ["Thứ 2", "Thứ 3"]) });
    const cfg = {
        ...baseCfg,
        groups: {
            OFF: { name: "Tắt", enabled: false, keywords: ["có"] },
            SKIP: { name: "Bỏ qua", keywords: ["có"], fallback: "skip" },
            FIRST: { name: "Chọn đầu", keywords: [], fallback: "first" },
            EMPTY_SKIP: { name: "Trống + bỏ qua", keywords: [], fallback: "skip" },
        },
    };
    const reports = [];
    const v = makeVoter(api, cfg, reports);
    cases.push(["nhóm đã tắt → không đụng tới", await v.handlePoll("OFF", 12, "board"), "not-watched"]);
    cases.push(["không khớp + chọn 'không vote'", await v.handlePoll("SKIP", 10, "board"), "no-match"]);
    cases.push(["chưa có từ khoá + 'vote phương án đầu'", [await v.handlePoll("FIRST", 11, "board"), api.calls.vote.at(-1)], ["voted", [11, 100]]]);
    cases.push(["chưa có từ khoá + 'không vote'", await makeVoter(api, cfg).handlePoll("EMPTY_SKIP", 12, "board"), "no-match"]);
    cases.push(["groupRules: dùng đúng từ khoá của nhóm", groupRules(cfg, "SKIP"), { keywords: ["có"], fallbackFirst: false }]);
    cases.push(["groupRules: nhóm chưa có từ khoá → trống, không tự điền", groupRules({ groups: { X: { name: "x" } } }, "X"), { keywords: [], fallbackFirst: true }]);
    cases.push(["isGroupOn", [isGroupOn(cfg, "OFF"), isGroupOn(cfg, "SKIP"), isGroupOn(cfg, "NONE")], [false, true, false]]);

    let live = { ...cfg, paused: true }; // cấu hình đổi trong lúc chạy, cùng một voter
    const pv = createVoter({ getApi: () => api, getConfig: () => live, report: (r) => reports.push(r) });
    cases.push(["tạm dừng → không vote", await pv.handlePoll("FIRST", 13, "board"), "paused"]);
    live = { ...cfg, paused: false };
    cases.push(["sau khi bật lại vẫn vote được poll đó", await pv.handlePoll("FIRST", 13, "board"), "voted"]);
    cases.push(["báo cáo có tên nhóm + câu hỏi + phương án", (({ kind, groupName, question, option }) => ({ kind, groupName, question, option }))(reports.at(-1)), { kind: "voted", groupName: "Chọn đầu", question: "Poll 13", option: "Thứ 2" }]);
}

// ── Tìm sẵn phương án trong tin báo (đường nhanh) ──
cases.push(
    ["tin báo có sẵn phương án (chuỗi JSON lồng)", findPollOptions({ content: { params: JSON.stringify({ pollId: 9, options: [{ content: "Có", option_id: 11 }, { content: "Không", option_id: "12" }] }) } }), [{ content: "Có", option_id: 11 }, { content: "Không", option_id: 12 }]],
    ["tin báo chỉ có pollId + title → không có", findPollOptions({ params: '{"pollId":9,"title":"Ăn trưa?"}' }), null],
    ["phương án thiếu option_id → không đoán", findPollOptions({ options: [{ content: "Có" }, { content: "Không", option_id: 2 }] }), null],
);
{
    const polls = { 70: poll(70, ["Không", "Có"]) };
    const api = fakeApi(polls);
    const reports = [];
    const v = makeVoter(api, baseCfg, reports);
    const meta = { receivedAt: Date.now(), serverTs: Date.now() - 120, options: opts("Không", "Có"), title: "Ăn?" };
    const r = await v.handlePoll("G1", 70, "message", undefined, meta);
    cases.push(["đường nhanh: vote luôn, không hỏi chi tiết", [r, api.calls.detail.length, api.calls.vote], ["voted", 0, [[70, 101]]]]);
    const t = reports.at(-1).timing;
    cases.push(["đường nhanh: ghi đo thời gian", [t.fast, t.detailMs, typeof t.voteMs, t.zaloMs >= 120], [true, null, "number", true]]);
    cases.push(["sự kiện thứ 2 của cùng poll bị bỏ qua", await v.handlePoll("G1", 70, "board"), "duplicate"]);
}
{
    const polls = { 71: poll(71, ["Không", "Có"], { failVoteOnce: true }) };
    const api = fakeApi(polls);
    const reports = [];
    const v = makeVoter(api, baseCfg, reports);
    const r = await v.handlePoll("G1", 71, "message", undefined, { options: opts("Không", "Có") });
    cases.push(["đường nhanh lỗi → tự quay về đường thường", [r, api.calls.detail.length, api.calls.vote.length, reports.at(-1).timing.fast], ["voted", 1, 2, false]]);
}
{
    const polls = { 72: poll(72, ["Không", "Có"]) };
    const api = fakeApi(polls);
    const v = makeVoter(api, { ...baseCfg, fastPath: false });
    await v.handlePoll("G1", 72, "message", undefined, { options: opts("Không", "Có") });
    cases.push(["tắt đường nhanh → vẫn hỏi chi tiết", api.calls.detail.length, 1]);
}
{
    const polls = { 73: poll(73, ["Không", "Có"]) };
    const api = fakeApi(polls);
    const reports = [];
    const v = makeVoter(api, baseCfg, reports);
    await v.handlePoll("G1", 73, "board");
    const t = reports.at(-1).timing;
    cases.push(["đường thường: đo từng bước", [t.fast, typeof t.detailMs, typeof t.voteMs, t.zaloMs, t.totalMs >= t.detailMs], [false, "number", "number", null, true]]);
}

// ── Poll cho chọn nhiều: vote mọi phương án khớp, phương án chính đứng đầu ──
{
    const multi = (options, kw, fb = true) => {
        const r = pickOption(options, kw, fb, true);
        return r && [r.option.content, ...r.extra.map((h) => h.option.content)];
    };
    cases.push(
        ["chọn nhiều: mọi phương án khớp", multi(opts("Đăng ký sáng", "Bận", "Đăng ký chiều"), ["đăng ký"]), ["Đăng ký sáng", "Đăng ký chiều"]],
        ["chọn nhiều: từ khoá ưu tiên đứng đầu", multi(opts("B", "A", "C"), ["A", "B"]), ["A", "B"]],
        ["chọn nhiều: trùng hẳn đứng trước 'chứa'", multi(opts("Mình có", "Có"), ["có"]), ["Có", "Mình có"]],
        ["chọn nhiều: bỏ phương án phủ định", multi(opts("Có", "Không có", "Có chứ"), ["có"]), ["Có", "Có chứ"]],
        ["chọn nhiều: khớp 2 từ khoá chỉ tính 1 lần", multi(opts("A và B", "B"), ["A", "B"]), ["A và B", "B"]],
        ["chọn nhiều: không khớp → chỉ phương án đầu", multi(opts("X", "Y"), ["có"]), ["X"]],
        ["chọn nhiều: không khớp + không vote", multi(opts("X", "Y"), ["có"], false), null],
        ["chọn một: không có phương án thêm", pickOption(opts("Có sáng", "Có chiều"), ["có"], true).extra, []],
    );
}
{
    const cfg = { ...baseCfg, groups: { G1: { name: "Nhóm 1", keywords: ["có", "ok"] } } };
    const polls = {
        80: poll(80, ["Bận", "Có sáng", "Ok", "Có chiều"], { allow_multi_choices: true }),
        81: poll(81, ["Có sáng", "Có chiều"]), // chỉ cho chọn một
        82: poll(82, ["Có sáng", "Có chiều"], { allow_multi_choices: true, rejectMulti: true }),
        83: poll(83, ["Có sáng", "Có chiều"], { allow_multi_choices: true }),
        84: poll(84, ["Có sáng", "Có chiều"], { allow_multi_choices: true }),
        85: poll(85, ["Có sáng", "Có chiều"]),
    };
    const api = fakeApi(polls);
    const reports = [];
    const v = makeVoter(api, cfg, reports);

    await v.handlePoll("G1", 80, "board");
    cases.push(["poll chọn nhiều: 1 lần vote gửi cả bộ, phương án chính đứng đầu", api.calls.vote.at(-1), [80, [101, 103, 102]]]);
    cases.push([
        "poll chọn nhiều: lịch sử ghi phương án thêm",
        (({ option, extra, multi }) => ({ option, extra, multi }))(reports.at(-1)),
        { option: "Có sáng", extra: [{ option: "Có chiều", keyword: "có", rank: 0 }, { option: "Ok", keyword: "ok", rank: 1 }], multi: true },
    ]);

    await v.handlePoll("G1", 81, "board");
    cases.push(["poll chọn một: vẫn chỉ vote 1 phương án", [api.calls.vote.at(-1), "extra" in reports.at(-1)], [[81, 100], false]]);

    const n = api.calls.vote.length;
    const r82 = await v.handlePoll("G1", 82, "board");
    cases.push([
        "Zalo từ chối vote nhiều → vẫn vote phương án chính",
        [r82, api.calls.vote.slice(n), "extra" in reports.at(-1), typeof reports.at(-1).extraError],
        ["voted", [[82, [100, 101]], [82, 100]], false, "string"],
    ]);

    // Đường nhanh: vote phương án chính ngay, rồi mới hỏi chi tiết để vote thêm
    const m = api.calls.vote.length;
    const start = Date.now();
    await v.handlePoll("G1", 83, "message", undefined, { receivedAt: start, options: opts("Có sáng", "Có chiều") });
    const elapsed = Date.now() - start; // gồm cả lượt hỏi chi tiết (API giả mất 5 ms) + vote thêm
    const rep = reports.at(-1);
    cases.push([
        "đường nhanh + chọn nhiều: vote chính trước, vote cả bộ sau",
        [api.calls.vote.slice(m), api.calls.detail.at(-1), rep.extra?.map((e) => e.option), rep.timing.fast, typeof rep.timing.extraMs],
        [[[83, 100], [83, [100, 101]]], 83, ["Có chiều"], true, "number"],
    ]);
    cases.push(["đường nhanh + chọn nhiều: thời gian vote tính tới phương án chính, không chờ vote thêm", rep.ms < elapsed - 3, true]);

    const d = api.calls.detail.length;
    await v.handlePoll("G1", 85, "message", undefined, { options: opts("Có sáng", "Có chiều") });
    cases.push(["đường nhanh + poll chọn một: không vote thêm", [api.calls.vote.at(-1), api.calls.detail.length - d], [[85, 100], 1]]);

    const d2 = api.calls.detail.length;
    await makeVoter(api, cfg).handlePoll("G1", 84, "message", undefined, { options: opts("Có sáng", "Không") });
    cases.push(["đường nhanh, chỉ 1 phương án khớp: không hỏi thêm", api.calls.detail.length - d2, 0]);

    const dry = [];
    await makeVoter(fakeApi({ 86: poll(86, ["Có sáng", "Có chiều"], { allow_multi_choices: true }) }), { ...cfg, dryRun: true }, dry).handlePoll("G1", 86, "board");
    cases.push(["chạy thử + chọn nhiều: ghi đủ phương án", [dry.at(-1).kind, dry.at(-1).option, dry.at(-1).extra?.map((e) => e.option)], ["dry", "Có sáng", ["Có chiều"]]]);
}

cases.push(["cấu hình: mặc định bật giữ kết nối + đường nhanh", (({ keepWarm, fastPath }) => ({ keepWarm, fastPath }))(normalizeConfig({})), { keepWarm: true, fastPath: true }]);
cases.push(["cấu hình: tắt được", (({ keepWarm, fastPath }) => ({ keepWarm, fastPath }))(normalizeConfig({ keepWarm: false, fastPath: false })), { keepWarm: false, fastPath: false }]);

// ── Chuyển cấu hình bản cũ (có danh sách từ khoá chung tự điền) sang bản mới ──
{
    const old = {
        keywords: ["có", "tham gia", "đăng ký", "đi", "ok", "yes"],
        fallbackFirstOption: true,
        groups: {
            "2371317687638218529": { name: "Nhóm A", enabled: false },
            "7119710137948549895": { name: "Nhóm B", enabled: true, keywords: ["ăn", " ăn ", "có"], fallback: "skip" },
            DIEN_ID_NHOM_VAO_DAY: { name: "Ví dụ" },
        },
    };
    const cfg = normalizeConfig(old);
    cases.push(["bỏ danh sách từ khoá chung cũ", "keywords" in cfg || "fallbackFirstOption" in cfg, false]);
    cases.push(["nhóm chưa có từ khoá riêng → trống (không tự điền)", cfg.groups["2371317687638218529"], { name: "Nhóm A", enabled: false, keywords: [], fallback: "first" }]);
    cases.push(["nhóm có từ khoá riêng → giữ nguyên, bỏ trùng", cfg.groups["7119710137948549895"], { name: "Nhóm B", enabled: true, keywords: ["ăn", "có"], fallback: "skip" }]);
    cases.push(["bỏ ID nhóm mẫu", "DIEN_ID_NHOM_VAO_DAY" in cfg.groups, false]);
    cases.push(["cũ 'không khớp thì bỏ qua' → nhóm 'skip'", normalizeConfig({ fallbackFirstOption: false, groups: { 1: {} } }).groups[1].fallback, "skip"]);
    cases.push(["chuẩn hoá 2 lần không đổi", normalizeConfig(cfg), cfg]);
}

let failed = 0;
for (const [name, actual, expected] of cases) {
    try {
        assert.deepEqual(actual, expected);
        console.log(`  ✔ ${name}`);
    } catch {
        failed++;
        console.log(`  ✘ ${name}: nhận ${JSON.stringify(actual)}, mong đợi ${JSON.stringify(expected)}`);
    }
}
console.log(failed ? `\n${failed} ca lỗi` : `\nTất cả ${cases.length} ca đều đạt`);
process.exit(failed ? 1 : 0);
