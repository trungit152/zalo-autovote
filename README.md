# Zalo Auto-Vote

Tự vote ngay khi có bình chọn (poll) mới trong các nhóm Zalo đã chọn, thường chưa tới 1 giây.

Dùng thư viện **không chính thức** [zca-js](https://github.com/RFS-ADRENO/zca-js), đăng nhập giống Zalo Web (quét QR).

## Dùng thế nào

1. **Nhấp đúp `chay.bat`**. Trình duyệt tự mở trang quản lý (`http://127.0.0.1:5280`). Giữ cửa sổ đen mở.
   Lần đầu, máy chưa có Node.js thì tool tự tải về (khoảng 40 MB, cần mạng, chừng 1 phút) rồi tự cài thư viện. Không cần cài gì trước, không cần quyền quản trị.
2. Lần đầu: quét mã QR bằng Zalo trên điện thoại.
3. Bấm **+ Thêm nhóm**, chọn nhóm (gõ tên để tìm, không dấu cũng được).
4. Ở thẻ của nhóm, gõ từ khoá rồi nhấn Enter, ví dụ `có`. Chọn khi không có phương án nào khớp thì **vote phương án đầu tiên** hay **không vote**.
   Chưa chắc tool sẽ chọn gì thì mở **Thử xem tool sẽ chọn gì** ngay dưới thẻ.

Xong. Có poll mới ở nhóm đó là tool vote ngay; kết quả hiện ở **Lịch sử vote**.

- Công tắc lớn trên cùng: bật/tắt tự động vote cho mọi nhóm.
- **Bỏ nhóm ✕**: ngừng vote nhóm đó. Thêm lại lúc nào cũng được, từ khoá vẫn giữ.
- **Cài đặt khác**: chạy thử (chỉ ghi lại, không vote thật), vote bù khi mở tool, vote ngay các poll đang mở, tắt tool.
- Đóng trang web thì tool **vẫn tự vote**. Tool chỉ dừng khi tắt cửa sổ đen hoặc bấm "Tắt tool".
- Muốn xem thử mà không đăng nhập Zalo: nhấp đúp `chay-demo.bat` (Zalo giả, có nút giả lập poll mới).

## Cách chọn phương án

Mỗi nhóm có danh sách từ khoá riêng, **mặc định trống**. Trên thẻ nhóm, từ khoá hiện thành các bước đánh số:

```
1  Phương án có chữ  [A]      ↑ ↓ ✕
2  Phương án có chữ  [B]      ↑ ↓ ✕
+  Thêm từ khoá…
↳  Không khớp bước nào thì  [Vote phương án đầu tiên | Không vote]
```

- Tool xét **từ bước 1 trở xuống**. Bước nào có phương án khớp thì vote luôn, không xét các bước sau.
  Ví dụ từ khoá A rồi B: poll có cả phương án A và B thì vote A, kể cả khi B đứng trước trong poll.
- Muốn đổi ưu tiên thì bấm ↑ ↓.
- Trong một bước, tool tìm phương án trùng hẳn, rồi bắt đầu bằng từ khoá, rồi có chứa từ khoá. Nhiều phương án cùng khớp thì chọn cái đứng trước trong poll.
- Phương án có từ phủ định đứng trước từ khoá ("không", "chưa", "ko"…) bị bỏ qua, nên từ khoá `có` chọn "Có" chứ không chọn "Không có".
- **Thử xem tool sẽ chọn gì** (dưới mỗi thẻ): gõ các phương án của một poll, mỗi dòng một phương án. Bước khớp sẽ sáng xanh và phương án được chọn có dấu ✓. Ô này dùng đúng hàm chọn của tool.
- Lịch sử vote ghi rõ vì sao chọn, ví dụ "khớp bước 2 (chữ "có")".
- **Poll cho chọn nhiều phương án:** tool vote hết các phương án khớp bất kỳ bước nào (cùng luật ở trên, vẫn bỏ phương án phủ định).
  Tất cả gửi chung trong một lần vote, phương án của bước cao nhất đứng đầu, nên nó vẫn được vote nhanh như poll thường.
  Không khớp bước nào thì làm như poll thường (vote phương án đầu tiên hoặc không vote). Zalo không nhận vote nhiều phương án thì tool vote riêng phương án của bước cao nhất.
  Muốn xem trước thì tích **Poll cho chọn nhiều phương án** trong ô Thử.

Tool **không** vote khi: poll đã khoá, bạn đã tự vote rồi, hoặc poll do chính bạn tạo.

## Tốc độ

Mỗi dòng lịch sử ghi tool vote xong sau bao nhiêu ms kể từ lúc nhận tin báo. Rê chuột vào dòng đó để xem chi tiết: hỏi chi tiết poll, gửi vote, có phải mở kết nối mới không, Zalo báo tới sau bao lâu.

Hai công tắc trong **Cài đặt khác** (mặc định bật):
- **Giữ kết nối sẵn:** giữ đường truyền tới máy chủ poll luôn mở. Cứ 20 giây tool gửi một yêu cầu trống, không kèm tài khoản (máy chủ Zalo tự đóng kết nối rảnh sau 30 giây). Bớt khoảng 50 ms mỗi lần vote.
- **Vote ngay từ tin báo:** nếu tin báo poll mới có sẵn danh sách phương án thì vote luôn, bỏ bước hỏi chi tiết. Không có thì tự làm như cũ. Vote nhanh bị lỗi thì cũng tự làm lại như cũ.
  Tin báo không cho biết poll có cho chọn nhiều không, nên khi còn phương án khác khớp, tool vote phương án chính trước rồi mới hỏi chi tiết poll để vote thêm.

`poll-events.jsonl` lưu nguyên dữ liệu các tin báo poll (chỉ trên máy này) để kiểm tra Zalo gửi kèm những gì.
"Zalo báo tới sau" tính theo đồng hồ máy, nên máy lệch giờ thì số này lệch theo. Muốn đo chuẩn thì vào Cài đặt Windows → Thời gian → **Đồng bộ ngay**.

## Lưu ý

- **Rủi ro tài khoản:** zca-js không phải API chính thức của Zalo. Zalo có thể khoá hoặc hạn chế tài khoản dùng công cụ tự động.
- **Không mở Zalo Web (chat.zalo.me) khi tool đang chạy.** Zalo chỉ cho một phiên web nên tool sẽ bị ngắt. Trang quản lý sẽ báo và có nút **Kết nối lại**. Zalo trên điện thoại vẫn dùng bình thường.
- Máy ngủ/tắt thì tool không vote được. Bật "Vote bù khi mở tool" để vote các poll bị lỡ khi tool kết nối lại.
- `credentials.json` là phiên đăng nhập Zalo: ai có file này là vào được tài khoản, đừng gửi cho ai. **Đăng xuất** trên trang quản lý sẽ xoá file này.
- Trang quản lý chỉ mở được trên máy này và từ chối yêu cầu từ trang web khác.

## File

| File | Nội dung |
|---|---|
| `index.js` | Tool + máy chủ trang quản lý |
| `voter.js`, `pick.js`, `config.js` | Logic vote, chọn phương án, đọc cấu hình (`npm test` để kiểm thử) |
| `public/` | Giao diện |
| `demo.js` | Zalo giả cho chế độ demo |
| `config.json` | Cấu hình (trang quản lý tự ghi) |
| `activity.jsonl`, `groups-cache.json` | Lịch sử vote, danh sách nhóm lưu tạm |
| `poll-events.jsonl` | Dữ liệu gốc tin báo poll (để đo / kiểm tra) |
| `net.js` | Giữ kết nối sẵn tới Zalo, đếm kết nối mới |
| `setup/` | Chuẩn bị máy khi chạy `chay.bat`: kiểm tra Node.js + thư viện, thiếu thì tự cài |
| `nodejs/` | Node.js tool tự tải về (chỉ có khi máy chưa có Node.js đủ mới). Xoá đi thì lần chạy sau tải lại |
