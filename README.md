# ST Card Studio — SillyTavern Card, Worldbook & Variable Previewer

Công cụ web độc lập (100% chạy phía trình duyệt, không gửi dữ liệu card ra ngoài) giúp xem trước giao diện, đọc/sửa entry Worldbook, kiểm thử biến **MVU + Zod 4 + EJS (`getwi`/`getvar`) + TavernHelper Bridge**, kiểm định **Regex hai mặt phẳng (`markdownOnly` / `promptOnly`)**, và chạy **Kiểm toán QA 0–7** trước khi nạp vào SillyTavern.

## Tính năng chính

- **Nhập đa định dạng**: Kéo thả hoặc chọn file `.json` (`chara_card_v2` / `chara_card_v3`), ảnh `.png` (tự đọc chunk `ccv3` ưu tiên trên `chara`), gói `.charx` (ZIP), hoặc Worldbook `.json` độc lập.
- **Preview Giao diện & Tương tác trực tiếp**:
  - Chạy chuỗi `regex_scripts` (`markdownOnly`) tuần tự, tự động trích xuất block ```` ```html ``` ```` thành iframe tương tác có cầu nối giả lập `TavernHelper` (`getVariables`, `replaceVariables`, `insertOrAssignVariables`, `Mvu`, `triggerSlash`, `createChatMessages`, `setChatMessages`, `eventOn`).
  - Nhấn nút trong StarterUI / HUD sẽ cập nhật trực tiếp cây biến `stat_data` và ghi log sự kiện theo thời gian thực.
  - Hỗ trợ chế độ mô phỏng **DOMPurify** (cảnh báo `<script>` ngoài block ```` ```html ``` ````), hiển thị **Văn Sắc `§`** (16 mã + tooltip `§n text|tip §n` + tự sửa `#mã#hex`), đổi khung màn hình Desktop / Tablet / Mobile (`360px`).
- **Quản lý & Sửa Entry Worldbook mượt cho 400+ entries**:
  - Lọc nhanh theo trạng thái (`Bật`, `Tắt/getwi`, `Constant`, `EJS`, `D0-D1`, `[initvar]`, `Lỗi QA`), ước tính token từng entry và tổng ngân sách `constant`.
  - Sửa trực tiếp `enabled`, `constant`, `selectiveLogic`, `position`, `depth`, `role`, `order`, `prevent_recursion`, `exclude_recursion`, `ignoreBudget`, từ khóa, nội dung và xem thử kết quả render EJS ngay tại chỗ.
- **Phòng Test Biến (⚡ Test Biến)**:
  - Parse YAML `[initvar]` + phát hiện **YAML Colon Trap** (`: ` chưa bọc ngoặc kép).
  - **Bảng đối chiếu 4 chiều**: `[initvar]` ↔ `registerMvuSchema` (Zod 4) ↔ `[mvu_update]` ↔ `getvar()` trong EJS để biết biến nào ăn, biến nào thiếu hoặc lệch `enum`.
  - **Giả lập `<UpdateVariable><JSONPatch>`** đủ 5 phép (`replace`, `delta`, `insert`, `remove`, `move`), bắt lỗi tiền tố `/stat_data/...`, hiển thị Diff Trước → Sau.
  - **Chạy thử toàn bộ EJS & `await getwi()`**: Kiểm tra lỗi cú pháp, quên `await`, thiếu `@@always_enabled` liền kề, gộp `@@preprocessing` + `@@generate_before`, lệch hoa-thường tên entry.
  - **Giả lập kích hoạt từ khóa** theo tin nhắn mẫu.
- **Kiểm toán QA 0–7 theo đúng `card/QA.md`** (tab 🛡 QA) và **Xuất ngược file JSON** (tự đồng bộ `extensions.world === character_book.name`).

## Kiểm tra & so sánh Preset (tab 🎛 Preset)

Nạp một hoặc nhiều preset Chat Completion (`.json`) — chọn nhiều file một lúc, kéo thả, hoặc mở bằng nút Nạp ở đầu trang (app tự nhận ra đó là preset). Preset được lưu trong trình duyệt (IndexedDB) nên lần sau mở app vẫn còn.

- **🛡 Kiểm tra:** thứ tự prompt (`prompt_order` trỏ tới prompt không tồn tại, trùng identifier, prompt mồ côi), marker hệ thống (lịch sử chat, worldbook trước/sau, mô tả nhân vật, persona… bị thiếu hoặc tắt), EJS và macro `{{…}}` chưa đóng, chữ Hán sót, tên trong `sk_groups` không khớp, thông số API ngoài khoảng (temperature, top_p, penalty, max tokens ≥ context, prompt chiếm quá nhiều context), regex lỗi/chậm, script lỗi cú pháp. Kèm danh sách prompt theo đúng thứ tự gửi, đánh dấu prompt nằm sau lịch sử chat.
- **⚖ So sánh prompt:** đặt các preset cạnh nhau, ghép prompt theo identifier; ● bật ○ tắt, **≠** nội dung khác preset gốc ⭐, **＋** prompt chỉ có ở preset đó. Màn hình chia đôi: danh sách prompt bên trái (cuộn riêng, bấm hay đổi gì thanh cuộn cũng đứng yên), nội dung bên phải với **Diff 2 cột** (hai preset nằm hai nửa, dòng thẳng hàng, tô sáng từng từ bị sửa), **Diff gộp** hoặc **Toàn văn**. Chọn tự do preset bên trái/phải, ⇄ để đổi bên, ↑/↓ để chuyển prompt, kéo thanh giữa để đổi độ rộng.
- **⚙ Thông số / 🧩 Regex:** so temperature, context, max tokens, prefill, prompt phụ…; so regex theo tên (find, replace, placement, cờ).

## Xuất Card thành ảnh PNG (💾 Xuất ▾ → 🖼)

Biến card đang mở (kể cả card nạp từ `.json`/`.charx`) thành ảnh PNG chuẩn SillyTavern: dữ liệu được nhúng vào chunk `ccv3` (V3, ST đọc ưu tiên) và `chara` (bản V2 cho app cũ) — kéo thả PNG vào ST là nhập đủ card, Worldbook, regex, script.

- Ảnh nền: avatar sẵn có của card, ảnh bất kỳ bạn chọn (PNG/JPG/WebP…), hoặc **ảnh bìa tự tạo** theo tên nhân vật.
- Kích thước: giữ nguyên PNG gốc (không nén lại) hoặc 400×600 / 512×768 / 768×1152 / 1024×1536, khớp khung kiểu lấp đầy hoặc vừa khung.
- Xuất lại một PNG card cũ sẽ **thay** metadata cũ chứ không chồng thêm; ảnh không bị đụng tới.
- Trước khi tải, app tự đọc lại file vừa tạo để xác nhận dữ liệu card nguyên vẹn.

## Nhập truyện & Dịch card (tab 📥 Nhập · Dịch)

- **Dịch card 1 nút**: chuyển Hán → Việt bằng từ điển kiểu QuickTranslate, ưu tiên **Names → VietPhrase → Phiên âm**, ghép cụm dài nhất. Có sẵn bảng phiên âm Hán-Việt 16.5k chữ (`public/dict/phienam.txt`); nạp thêm VietPhrase/Names `.txt` (dạng `中文=nghĩa`) để dịch theo cụm — từ điển được lưu trong IndexedDB của trình duyệt, không gửi đi đâu.
  - Giữ nguyên: code EJS `<% %>`, macro `{{ }}`, thẻ/thuộc tính HTML, khối ````html/js/json`, `<script>/<style>`, decorator `@@`, entry `[initvar]`, script TavernHelper, tên biến & enum (Schema + [initvar]) và comment entry (getwi tra theo comment).
  - Từ khóa entry: **thêm** bản dịch, không xóa từ khóa gốc. Regex `replaceString` và comment chỉ dịch khi bạn chọn.
  - **Quét & xem trước** từng mục (trước/sau, số ký tự CJK còn lại), chọn mục rồi áp dụng; **Hoàn tác** lần dịch gần nhất.
  - Chỉ có bảng phiên âm thì kết quả là âm Hán-Việt (hợp với tên riêng, thuật ngữ); muốn câu văn tự nhiên hãy nạp VietPhrase đầy đủ.
- **Nhập nội dung truyện**: dùng script lấy text chương trên trang đọc truyện như bình thường rồi bấm **📋 Dán từ clipboard** (hoặc mở nhiều file `.txt`, tự sắp theo tên). App tách chương (`第N章`, `Chương N`, `Chapter N`, `Hồi N`… hoặc chia theo độ dài), cho chọn chương, tùy chọn chuyển Hán → Việt, rồi tạo entry Worldbook (mỗi chương 1 entry hoặc gộp 1 entry; mặc định **tắt** để làm tư liệu cho `getwi`). App không tự tải trang web.

## Script Tavern Helper (tab 🧩 Card · Regex → TavernHelper Scripts)

Card dùng **Tavern Helper (JS-Slash-Runner)** được kiểm như khi chạy trong SillyTavern:

- **Đọc đủ cây script**, kể cả **thư mục** (`type: 'folder'`): script trong thư mục tắt được đánh dấu *không chạy*; QA, dịch, preset và Test Biến đều quét cả script trong thư mục.
- **Chạy thử từng script đang bật** trong iframe cách ly (`sandbox="allow-scripts"`, không đọc được dữ liệu app), mỗi script một iframe như TH, với đủ thư viện TH cấp sẵn (**zod 4, lodash, jQuery, YAML, Vue, VueRouter**) và giả lập **toàn bộ `179` hàm của Tavern Helper 4.10** (biến theo scope, `eventOn`/`eventEmit`, nút, `initializeGlobal`/`waitGlobalInitialized`, `Mvu`, `SillyTavern`, `localStorage`…). Kết quả mỗi script: lỗi (phân loại cú pháp / tên không tồn tại / mạng / runtime), sự kiện đăng ký, global khởi tạo, API đã gọi, import.
- **Bắt schema Zod thật** khi script gọi `registerMvuSchema` (import `mvu_zod.js`) hoặc `registerVariableSchema(schema, { type: 'message' })`. Schema này thay cho phân tích tĩnh — card dựng schema bằng helper/hàm/bảng tra (vd `obj()`, `table()`) giờ không còn báo nhầm "biến không có trong Schema" — và `[initvar]` được **parse bằng chính schema đó** (lỗi kiểu/enum/min-max → `ZOD_INITVAR_INVALID`).
- **Phân tích tĩnh**: API đã bỏ (deprecated) kèm gợi ý thay thế, nút hiện trên thanh công cụ mà code không xử lý, import `http://` hoặc không ghim phiên bản, thư mục tắt mà script bên trong vẫn bật.
- Script nạp khung MVU (`MagVarUpdate/bundle.js`) không chạy lại — app đã tự giả lập MVU.
- Preview UI cũng nạp sẵn thư viện TH và stub đủ hàm TH nên giao diện dùng `# ST Card Studio — SillyTavern Card, Worldbook & Variable Previewer

Công cụ web độc lập (100% chạy phía trình duyệt, không gửi dữ liệu card ra ngoài) giúp xem trước giao diện, đọc/sửa entry Worldbook, kiểm thử biến **MVU + Zod 4 + EJS (`getwi`/`getvar`) + TavernHelper Bridge**, kiểm định **Regex hai mặt phẳng (`markdownOnly` / `promptOnly`)**, và chạy **Kiểm toán QA 0–7** trước khi nạp vào SillyTavern.

## Tính năng chính

- **Nhập đa định dạng**: Kéo thả hoặc chọn file `.json` (`chara_card_v2` / `chara_card_v3`), ảnh `.png` (tự đọc chunk `ccv3` ưu tiên trên `chara`), gói `.charx` (ZIP), hoặc Worldbook `.json` độc lập.
- **Preview Giao diện & Tương tác trực tiếp**:
  - Chạy chuỗi `regex_scripts` (`markdownOnly`) tuần tự, tự động trích xuất block ```` ```html ``` ```` thành iframe tương tác có cầu nối giả lập `TavernHelper` (`getVariables`, `replaceVariables`, `insertOrAssignVariables`, `Mvu`, `triggerSlash`, `createChatMessages`, `setChatMessages`, `eventOn`).
  - Nhấn nút trong StarterUI / HUD sẽ cập nhật trực tiếp cây biến `stat_data` và ghi log sự kiện theo thời gian thực.
  - Hỗ trợ chế độ mô phỏng **DOMPurify** (cảnh báo `<script>` ngoài block ```` ```html ``` ````), hiển thị **Văn Sắc `§`** (16 mã + tooltip `§n text|tip §n` + tự sửa `#mã#hex`), đổi khung màn hình Desktop / Tablet / Mobile (`360px`).
- **Quản lý & Sửa Entry Worldbook mượt cho 400+ entries**:
  - Lọc nhanh theo trạng thái (`Bật`, `Tắt/getwi`, `Constant`, `EJS`, `D0-D1`, `[initvar]`, `Lỗi QA`), ước tính token từng entry và tổng ngân sách `constant`.
  - Sửa trực tiếp `enabled`, `constant`, `selectiveLogic`, `position`, `depth`, `role`, `order`, `prevent_recursion`, `exclude_recursion`, `ignoreBudget`, từ khóa, nội dung và xem thử kết quả render EJS ngay tại chỗ.
- **Phòng Test Biến (⚡ Test Biến)**:
  - Parse YAML `[initvar]` + phát hiện **YAML Colon Trap** (`: ` chưa bọc ngoặc kép).
  - **Bảng đối chiếu 4 chiều**: `[initvar]` ↔ `registerMvuSchema` (Zod 4) ↔ `[mvu_update]` ↔ `getvar()` trong EJS để biết biến nào ăn, biến nào thiếu hoặc lệch `enum`.
  - **Giả lập `<UpdateVariable><JSONPatch>`** đủ 5 phép (`replace`, `delta`, `insert`, `remove`, `move`), bắt lỗi tiền tố `/stat_data/...`, hiển thị Diff Trước → Sau.
  - **Chạy thử toàn bộ EJS & `await getwi()`**: Kiểm tra lỗi cú pháp, quên `await`, thiếu `@@always_enabled` liền kề, gộp `@@preprocessing` + `@@generate_before`, lệch hoa-thường tên entry.
  - **Giả lập kích hoạt từ khóa** theo tin nhắn mẫu.
- **Kiểm toán QA 0–7 theo đúng `card/QA.md`** (tab 🛡 QA) và **Xuất ngược file JSON** (tự đồng bộ `extensions.world === character_book.name`).

## Kiểm tra & so sánh Preset (tab 🎛 Preset)

Nạp một hoặc nhiều preset Chat Completion (`.json`) — chọn nhiều file một lúc, kéo thả, hoặc mở bằng nút Nạp ở đầu trang (app tự nhận ra đó là preset). Preset được lưu trong trình duyệt (IndexedDB) nên lần sau mở app vẫn còn.

- **🛡 Kiểm tra:** thứ tự prompt (`prompt_order` trỏ tới prompt không tồn tại, trùng identifier, prompt mồ côi), marker hệ thống (lịch sử chat, worldbook trước/sau, mô tả nhân vật, persona… bị thiếu hoặc tắt), EJS và macro `{{…}}` chưa đóng, chữ Hán sót, tên trong `sk_groups` không khớp, thông số API ngoài khoảng (temperature, top_p, penalty, max tokens ≥ context, prompt chiếm quá nhiều context), regex lỗi/chậm, script lỗi cú pháp. Kèm danh sách prompt theo đúng thứ tự gửi, đánh dấu prompt nằm sau lịch sử chat.
- **⚖ So sánh prompt:** đặt các preset cạnh nhau, ghép prompt theo identifier; ● bật ○ tắt, **≠** nội dung khác preset gốc ⭐, **＋** prompt chỉ có ở preset đó. Màn hình chia đôi: danh sách prompt bên trái (cuộn riêng, bấm hay đổi gì thanh cuộn cũng đứng yên), nội dung bên phải với **Diff 2 cột** (hai preset nằm hai nửa, dòng thẳng hàng, tô sáng từng từ bị sửa), **Diff gộp** hoặc **Toàn văn**. Chọn tự do preset bên trái/phải, ⇄ để đổi bên, ↑/↓ để chuyển prompt, kéo thanh giữa để đổi độ rộng.
- **⚙ Thông số / 🧩 Regex:** so temperature, context, max tokens, prefill, prompt phụ…; so regex theo tên (find, replace, placement, cờ).

## Xuất Card thành ảnh PNG (💾 Xuất ▾ → 🖼)

Biến card đang mở (kể cả card nạp từ `.json`/`.charx`) thành ảnh PNG chuẩn SillyTavern: dữ liệu được nhúng vào chunk `ccv3` (V3, ST đọc ưu tiên) và `chara` (bản V2 cho app cũ) — kéo thả PNG vào ST là nhập đủ card, Worldbook, regex, script.

- Ảnh nền: avatar sẵn có của card, ảnh bất kỳ bạn chọn (PNG/JPG/WebP…), hoặc **ảnh bìa tự tạo** theo tên nhân vật.
- Kích thước: giữ nguyên PNG gốc (không nén lại) hoặc 400×600 / 512×768 / 768×1152 / 1024×1536, khớp khung kiểu lấp đầy hoặc vừa khung.
- Xuất lại một PNG card cũ sẽ **thay** metadata cũ chứ không chồng thêm; ảnh không bị đụng tới.
- Trước khi tải, app tự đọc lại file vừa tạo để xác nhận dữ liệu card nguyên vẹn.

## Nhập truyện & Dịch card (tab 📥 Nhập · Dịch)

- **Dịch card 1 nút**: chuyển Hán → Việt bằng từ điển kiểu QuickTranslate, ưu tiên **Names → VietPhrase → Phiên âm**, ghép cụm dài nhất. Có sẵn bảng phiên âm Hán-Việt 16.5k chữ (`public/dict/phienam.txt`); nạp thêm VietPhrase/Names `.txt` (dạng `中文=nghĩa`) để dịch theo cụm — từ điển được lưu trong IndexedDB của trình duyệt, không gửi đi đâu.
  - Giữ nguyên: code EJS `<% %>`, macro `{{ }}`, thẻ/thuộc tính HTML, khối ````html/js/json`, `<script>/<style>`, decorator `@@`, entry `[initvar]`, script TavernHelper, tên biến & enum (Schema + [initvar]) và comment entry (getwi tra theo comment).
  - Từ khóa entry: **thêm** bản dịch, không xóa từ khóa gốc. Regex `replaceString` và comment chỉ dịch khi bạn chọn.
  - **Quét & xem trước** từng mục (trước/sau, số ký tự CJK còn lại), chọn mục rồi áp dụng; **Hoàn tác** lần dịch gần nhất.
  - Chỉ có bảng phiên âm thì kết quả là âm Hán-Việt (hợp với tên riêng, thuật ngữ); muốn câu văn tự nhiên hãy nạp VietPhrase đầy đủ.
- **Nhập nội dung truyện**: dùng script lấy text chương trên trang đọc truyện như bình thường rồi bấm **📋 Dán từ clipboard** (hoặc mở nhiều file `.txt`, tự sắp theo tên). App tách chương (`第N章`, `Chương N`, `Chapter N`, `Hồi N`… hoặc chia theo độ dài), cho chọn chương, tùy chọn chuyển Hán → Việt, rồi tạo entry Worldbook (mỗi chương 1 entry hoặc gộp 1 entry; mặc định **tắt** để làm tư liệu cho `getwi`). App không tự tải trang web.

, `_`, `z`, `Vue` hiển thị được.
- `[initvar]` giờ đọc bằng thư viện **yaml 2** (cùng thư viện MVU dùng) nên hiểu flow mapping `{ a: 1 }`, `[a, b]`, anchor…; vẫn cảnh báo YAML Colon Trap, Tab, trùng khóa.

Danh mục API sinh từ mã nguồn extension: `npm run sync:th -- "<thư mục JS-Slash-Runner>"` → `public/js/th-api.js`. Gói thư viện: `npm run build:th` → `public/vendor/th-libs.js` và `public/vendor/yaml.js` (cần `npm install`).

## Kiểm toán QA (theo card/QA.md)

Báo cáo gom theo đúng 8 hạng mục của QA.md, hạng mục sạch ghi `[Hạng mục X] Không phát hiện lỗi.`, mỗi lỗi có **Vị trí / Mô tả / Đề xuất sửa**. Chỉ báo lỗi đã xác nhận; gợi ý không chắc chắn được hạ xuống MINOR.

| Hạng mục | Kiểm tra |
| --- | --- |
| 0 · Cắt xén | Khối ```` ``` ```` lẻ, khối `<UpdateVariable>`/`<JSONPatch>`… mở đầu dòng mà không đóng (bỏ qua chỗ chỉ *nhắc tên* thẻ trong câu), JSON/EJS/script kết thúc đột ngột |
| 1 · Ngôn ngữ | Ký tự CJK sót trong mô tả, lời chào, entry (ngoài `<% %>`), chuỗi hiển thị của script, regex |
| 2 · Tên biến | Đối chiếu **cây Schema Zod đọc tĩnh** (hiểu helper kiểu `Obj()`, hàm `buildSchema(z)` với biến cục bộ, `z.record`, `z.array`, union, `.extend`) ↔ `[mvu_update]` ↔ mọi entry `[initvar]` (MVU gộp tất cả) ↔ EJS; lệch hoa-thường = CRITICAL |
| 3 · Enum | Giá trị trong `[initvar]`, lệnh `replace` của rules, so sánh trong EJS (`===`, alias, `includes`, `switch/case`), regex/script — so với `z.enum` tại đúng đường dẫn |
| 4 · getvar/getwi | Thiếu tiền tố `stat_data.`; `getwi` tra theo **comment, phân biệt hoa-thường** (gợi ý tên đúng), uid, regex |
| 5 · EJS | Cú pháp (biên dịch thử, không chạy), `@@always_enabled` cho decorator đặc biệt, `@@preprocessing` + `@@generate_*`, quên `await`, `<%= getwi %>`, đọc biến trước khi khai báo (TDZ), điều kiện tĩnh, nhảy/chồng giai đoạn, macro `{{…}}` |
| 6 · Script | Cú pháp script TavernHelper, `this` trong arrow, ghi biến ảo ngoài Schema, quy tắc Zod của MVU (`z.coerce.boolean`, `.strict()`, `.passthrough()`, import `z`, `transform` 2 tham số…), YAML Colon Trap, `[initvar]` đang bật; **kết quả chạy thử Tavern Helper** (lỗi khi chạy, tên không tồn tại, `[initvar]` sai schema thật), API cũ, nút không xử lý, import không ghim, thư mục script tắt |
| 7 · Logic lớn | Comment trống/trùng, `getwi` tới entry tắt rỗng, biến undefined khi chạy, nhảy giai đoạn, entry tắt không ai gọi (MINOR) |
| Bổ sung | Spec, `extensions.world`, id trùng, regex lỗi/chậm (ReDoS)/không placement, `<script>` bị DOMPurify cắt, HTML lớn bơm vào prompt, ngân sách token constant |

Nút **🛠 Tự sửa an toàn** chỉ sửa lỗi cơ học (thêm `@@always_enabled`, đồng bộ `extensions.world`, tắt entry `[initvar]`). **📋 Copy báo cáo / ⬇ Tải .md** xuất báo cáo Markdown đúng định dạng QA.md.

### Chạy QA từ dòng lệnh

```bash
npm run qa -- "đường/dẫn/card.json" another.png         # tóm tắt
npm run qa -- card.json --md > card_QA.md                # báo cáo Markdown
npm run qa -- card.json --min=MAJOR --json               # chỉ CRITICAL/MAJOR, dạng JSON
```

Lệnh trả mã thoát 1 nếu có lỗi CRITICAL (dùng được trong CI).

### Phát triển

```bash
npm install      # một lần: zod/yaml… cho test và để build lại thư viện TH
npm test         # bộ test engine (node:test)
npm run serve    # chạy app tại http://localhost:8788 không cần wrangler
```

## Cách đẩy lên GitHub & Host trên Cloudflare Workers

### Cách 1: Kết nối GitHub trực tiếp trên Cloudflare Dashboard (Khuyên dùng)

1. Giải nén file `.zip`, khởi tạo Git và push lên GitHub:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: ST Card Studio"
   git branch -M main
   git remote add origin https://github.com/<username>/<repo-name>.git
   git push -u origin main
   ```
2. Mở **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Workers** → **Import a repository** (chọn repo GitHub vừa tạo).
3. Cấu hình build:
   - **Build command**: *(để trống — dự án không cần build step)*
   - **Deploy command**: `npx wrangler deploy`
4. Nhấn **Save and Deploy**. Cloudflare sẽ tự động cấp domain `https://st-card-studio.<subdomain>.workers.dev` và tự deploy lại mỗi khi bạn `git push`.

### Cách 2: Deploy trực tiếp bằng Wrangler CLI

```bash
npm install
npm run dev      # Chạy thử cục bộ tại http://localhost:8787
npm run deploy   # Deploy thẳng lên Cloudflare Workers
```
