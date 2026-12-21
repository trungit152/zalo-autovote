// Zalo giả cho chế độ demo (`npm run demo`): xem thử giao diện và luồng vote mà không đăng nhập Zalo thật.
import { EventEmitter } from "node:events";

const GROUPS = [
    { id: "1000000000000000001", name: "Cơm trưa văn phòng", members: 42 },
    { id: "1000000000000000002", name: "Team Dự Án Alpha", members: 12 },
    { id: "1000000000000000003", name: "Hội chạy bộ cuối tuần", members: 87 },
    { id: "1000000000000000004", name: "Lớp 12A1 – Cựu học sinh", members: 46 },
    { id: "1000000000000000005", name: "Phòng Kỹ thuật", members: 23 },
    { id: "1000000000000000006", name: "Gia đình", members: 9 },
    { id: "1000000000000000007", name: "Đặt trà sữa chiều", members: 31 },
    { id: "1000000000000000008", name: "Câu lạc bộ cầu lông", members: 18 },
];

const SAMPLES = [
    { q: "Trưa nay ai ăn cơm văn phòng?", o: ["Có", "Không có"] },
    { q: "Team building thứ 7 này?", o: ["Không tham gia", "Tham gia", "Chưa chắc"] },
    { q: "Chọn món liên hoan tối thứ 6", o: ["Lẩu", "Nướng", "Hải sản"] },
    { q: "Đăng ký trực Tết (chọn nhiều ca)", o: ["Đăng ký ca sáng", "Bận", "Đăng ký ca chiều"], multi: true },
    { q: "Chiều nay order trà sữa không mọi người?", o: ["Ok luôn", "Thôi mình không uống"] },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createDemoApi() {
    const polls = new Map();
    let nextPoll = 900001;
    let sampleIdx = 0;

    const listener = new EventEmitter();
    listener.start = () => setTimeout(() => listener.emit("connected"), 400);
    listener.stop = () => {};

    return {
        listener,
        getOwnId: () => "999",
        fetchAccountInfo: async () => ({ profile: { userId: "999", displayName: "Tài khoản demo", avatar: "" } }),
        getAllGroups: async () => {
            await sleep(300);
            return { gridVerMap: Object.fromEntries(GROUPS.map((g) => [g.id, "1"])) };
        },
        getGroupInfo: async (ids) => ({
            gridInfoMap: Object.fromEntries(
                GROUPS.filter((g) => ids.includes(g.id)).map((g) => [g.id, { groupId: g.id, name: g.name, avt: "", totalMember: g.members }]),
            ),
        }),
        getPollDetail: async (id) => {
            await sleep(80);
            const p = polls.get(id);
            if (!p) throw new Error("poll không tồn tại");
            return structuredClone(p);
        },
        // Giống Zalo: danh sách gửi lên là toàn bộ lựa chọn của mình (gửi rỗng = bỏ vote).
        votePoll: async (id, optionId) => {
            await sleep(90);
            const p = polls.get(id);
            const ids = Array.isArray(optionId) ? optionId : [optionId];
            if (ids.length > 1 && !p.allow_multi_choices) throw new Error("poll chỉ cho chọn một phương án");
            for (const o of p.options) {
                const on = ids.includes(o.option_id);
                if (on !== o.voted) o.votes += on ? 1 : -1;
                o.voted = on;
            }
            return { options: p.options };
        },
        getListBoard: async (_opts, gid) => ({
            items: [...polls.values()].filter((p) => p.groupId === gid).map((p) => ({ boardType: 3, data: structuredClone(p) })),
        }),

        /** Chỉ có ở demo: giả lập một người trong nhóm vừa tạo poll. */
        createPoll(groupId) {
            const g = GROUPS.find((x) => x.id === groupId) ?? GROUPS[0];
            const s = SAMPLES[sampleIdx++ % SAMPLES.length];
            const id = nextPoll++;
            polls.set(id, {
                poll_id: id,
                groupId: g.id,
                question: s.q,
                closed: false,
                allow_multi_choices: !!s.multi,
                options: s.o.map((content, i) => ({ content, option_id: id * 10 + i, votes: 0, voted: false, voters: [] })),
            });
            listener.emit("group_event", {
                type: "update_board",
                threadId: g.id,
                isSelf: false,
                data: { groupId: g.id, groupName: g.name, groupTopic: { type: 3, params: JSON.stringify({ pollId: id, title: s.q }) } },
            });
            return { pollId: id, group: g.name, question: s.q };
        },
    };
}
