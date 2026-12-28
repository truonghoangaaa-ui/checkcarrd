# ST Card Studio

App web kiểm tra và sửa card SillyTavern: chỉ ra lỗi kèm đúng dòng và cách sửa, cho sửa ngay tại chỗ, xem thử giao diện rồi xuất lại. Chạy hoàn toàn trong trình duyệt, không gửi dữ liệu card ra ngoài.

## Cách dùng

1. **Mở card**: kéo thả hoặc chọn file `.json` (V2/V3), `.png`, `.charx`, Worldbook `.json` hoặc preset. Chưa có card thì bấm **Dùng thử với card mẫu**.
2. **Tổng quan** cho biết card đạt hay chưa, nên sửa gì trước, và card gồm những gì.
3. **Kiểm tra lỗi** liệt kê từng lỗi. Bấm vào đoạn code là app mở đúng chỗ và bôi chọn phần sai.
4. Sửa tay, hoặc bấm nút sửa ngay trên lỗi. Mọi thao tác sửa, xóa, dịch đều có **Hoàn tác**.
5. **Xuất** ra `.json`, ảnh `.png` hoặc riêng Worldbook.

App tự lưu tạm card đang sửa trong trình duyệt (IndexedDB). Lỡ đóng tab thì lần sau bấm **Mở lại** ở trang bắt đầu.

| Trang | Dùng để |
| --- | --- |
| Tổng quan | Kết luận, việc nên làm trước, kiến trúc card |
| Kiểm tra lỗi | Lọc theo mức độ, xếp theo mức độ / hạng mục / vị trí, tìm kiếm, sửa một chạm, bỏ qua lỗi, xuất báo cáo |
| Xem thử | Mở từng màn hình của card như trong SillyTavern (mở đầu, chiến đấu, khối giao diện, thanh trạng thái, nút script), thử hết một lượt, gửi tin cho AI giả |
| Worldbook | Đọc, sửa, lọc mục (có lỗi, đang bật, luôn gửi, có EJS…); lỗi của mục hiện ngay trên ô sửa |
| Biến | Xem `[initvar]`, thử lệnh `<UpdateVariable>` (5 phép JSON Patch), đối chiếu tên biến, chạy thử EJS và từ khóa |
| Card, regex, script | Sửa mọi phần nội dung card, lời mở đầu, regex, script Tavern Helper (code, nút, cấu hình `data`) |
| Dịch, nhập truyện | Dịch Hán → Việt bằng từ điển, tách chương truyện vào Worldbook |
| Preset | Kiểm tra và so sánh preset Chat Completion |

Phím tắt: `Ctrl+K` tìm mục Worldbook, `Ctrl+S` xuất card `.json`. Trên điện thoại, thanh điều hướng nằm ở dưới.

## Kiểm tra & so sánh preset (trang Preset)

Nạp một hoặc nhiều preset Chat Completion (`.json`) — chọn nhiều file một lúc, kéo thả, hoặc mở bằng nút **Mở card** ở đầu trang (app tự nhận ra đó là preset). Preset được lưu trong trình duyệt (IndexedDB) nên lần sau mở app vẫn còn.

- **Kiểm tra:** thứ tự prompt (`prompt_order` trỏ tới prompt không tồn tại, trùng identifier, prompt mồ côi), marker hệ thống (lịch sử chat, worldbook trước/sau, mô tả nhân vật, persona… bị thiếu hoặc tắt), EJS và macro `{{…}}` chưa đóng, chữ Hán sót, tên trong `sk_groups` không khớp, thông số API ngoài khoảng (temperature, top_p, penalty, max tokens ≥ context, prompt chiếm quá nhiều context), regex lỗi/chậm, script lỗi cú pháp. Kèm danh sách prompt theo đúng thứ tự gửi, đánh dấu prompt nằm sau lịch sử chat.
- **So sánh prompt:** màn hình chia đôi, **nửa trái là một preset, nửa phải là một preset** (chọn ở đầu mỗi nửa, ⇄ để đổi bên).
  - *Danh sách:* prompt có ở cả hai preset nằm cùng một hàng, ở giữa ghi giống bao nhiêu phần trăm; prompt chỉ có một bên xếp gọn trong cột của bên đó. Lọc bằng **Tất cả / Khác nhau / Chỉ có một bên / Giống hệt**, ô tìm theo tên và **Ẩn prompt đang tắt**.
  - *Đọc nội dung:* bấm một prompt thì mỗi nửa hiện nội dung của bên đó, các dòng thẳng hàng và tô từng từ khác nhau (**Tô chỗ khác**), hoặc xem **Gộp một cột**, **Nguyên văn**. Trên điện thoại, đổi bên bằng nút **Trái / Phải**.
  - *Chép prompt sang preset kia:* kéo prompt sang nửa bên kia, hoặc bấm mũi tên trên thẻ (tiện trên điện thoại). Giữ Ctrl/Shift và bấm để chọn nhiều rồi kéo cả cụm. Bên kia chưa có thì chèn vào chỗ thả, thả ra khoảng trống thì app đặt cạnh prompt hàng xóm giống như ở preset nguồn; đã có thì **ghi đè** nội dung, tên và trạng thái bật/tắt. Cặp app ghép chưa chắc thì không tự ghi đè, trừ khi thả đúng vào prompt đó. **Hoàn tác** (Ctrl+Z) lùi từng bước; **Tải bản đã sửa** để lấy file `.json` nhập vào SillyTavern. File gốc trên máy không đổi. Regex và script của preset không được chép theo.
  - *Phím tắt:* trong danh sách ↑/↓ chọn, Enter mở; khi đang đọc ←/→ đổi prompt, ↑/↓ cuộn, Esc về danh sách.
  - *Cách ghép:* kể cả khi tên và identifier khác nhau: cùng identifier → tên giống nhau (bỏ emoji, dấu câu) → nội dung gần giống (so theo cặp từ có trọng số IDF nên cụm tiếng Việt thông dụng không gây ghép nhầm) → tên gần giống (ghi "nên xem lại"). Ghép sai hoặc thiếu thì chọn lại ở ô **Ghép prompt khác…**; ghép tay được nhớ cho từng cặp preset, **Bỏ ghép tay** để ghép tự động lại.
- **Thông số / Regex:** so temperature, context, max tokens, prefill, prompt phụ…; so regex theo tên (find, replace, placement, cờ).

## Xuất card thành ảnh PNG (Xuất → Card dạng ảnh)

Biến card đang mở (kể cả card nạp từ `.json`/`.charx`) thành ảnh PNG chuẩn SillyTavern: dữ liệu được nhúng vào chunk `ccv3` (V3, ST đọc ưu tiên) và `chara` (bản V2 cho app cũ) — kéo thả PNG vào ST là nhập đủ card, Worldbook, regex, script.

- Ảnh nền: avatar sẵn có của card, ảnh bất kỳ bạn chọn (PNG/JPG/WebP…), hoặc **ảnh bìa tự tạo** theo tên nhân vật.
- Kích thước: giữ nguyên PNG gốc (không nén lại) hoặc 400×600 / 512×768 / 768×1152 / 1024×1536, khớp khung kiểu lấp đầy hoặc vừa khung.
- Xuất lại một PNG card cũ sẽ **thay** metadata cũ chứ không chồng thêm; ảnh không bị đụng tới.
- Trước khi tải, app tự đọc lại file vừa tạo để xác nhận dữ liệu card nguyên vẹn.

## Dịch card và nhập truyện (trang Dịch, nhập truyện)

- **Dịch ngay**: chuyển Hán → Việt bằng từ điển kiểu QuickTranslate, ưu tiên **Names → VietPhrase → Phiên âm**, ghép cụm dài nhất. Có sẵn bảng phiên âm Hán-Việt 16.5k chữ (`public/dict/phienam.txt`); nạp thêm VietPhrase/Names `.txt` (dạng `中文=nghĩa`) để dịch theo cụm — từ điển được lưu trong IndexedDB của trình duyệt, không gửi đi đâu.
  - Giữ nguyên: code EJS `<% %>`, macro `{{ }}`, thẻ/thuộc tính HTML, khối ````html/js/json`, `<script>/<style>`, decorator `@@`, entry `[initvar]`, script TavernHelper, tên biến & enum (Schema + [initvar]) và comment entry (getwi tra theo comment).
  - Từ khóa entry: **thêm** bản dịch, không xóa từ khóa gốc. Regex `replaceString` và comment chỉ dịch khi bạn chọn.
  - **Xem trước rồi chọn** từng mục (trước/sau, số ký tự CJK còn lại), chọn mục rồi áp dụng; **Hoàn tác** lần dịch gần nhất.
  - Chỉ có bảng phiên âm thì kết quả là âm Hán-Việt (hợp với tên riêng, thuật ngữ); muốn câu văn tự nhiên hãy nạp VietPhrase đầy đủ.
- **Đọc và lấy truyện** (không cần mở card):
  - Dán vào một ô chung: link một chương, link trang mục lục, nhiều link, hoặc thẳng nội dung truyện. Mở hoặc thả file `.txt` cũng được (nhận UTF-8, UTF-16, GBK).
  - App lọc lấy phần chữ của chương, bỏ menu, quảng cáo, bình luận, và ghép các chương bị chia nhiều trang. Trang mục lục thì hiện danh sách để bấm đọc hoặc lấy một khoảng chương (tối đa 30 chương mỗi lần).
  - Đọc bằng bản dịch, bản gốc hoặc song song; `←`/`→` đổi chương, `Esc` về danh sách. Chương sau được lấy theo link trong trang. Danh sách lưu trong IndexedDB.
  - Chép, tải `.txt`, hoặc khi đã mở card thì thêm vào Worldbook (mỗi chương một mục hoặc gộp một mục; mặc định **tắt** để làm tư liệu cho `getwi`).
  - Nội dung dán không có link được tách theo `第N章`, `Chương N`, `Chapter N`, `Hồi N`…, không có tiêu đề thì chia theo độ dài.
- **Giới hạn của việc lấy từ link**: trình duyệt không cho đọc trang của tên miền khác nên Worker tải hộ qua `/api/fetch-page` (`src/fetch-page.js`). Chỉ nhận trang chữ công khai, tối đa 3 MB, 60 lần mỗi phút cho mỗi người, không gửi cookie. Trang cần đăng nhập, chặn tải tự động hoặc chỉ hiện chữ bằng script thì phải chép tay rồi dán.

## Script Tavern Helper (trang Card, regex, script)

Card dùng **Tavern Helper (JS-Slash-Runner)** được kiểm như khi chạy trong SillyTavern:

- **Đọc đủ cây script**, kể cả **thư mục** (`type: 'folder'`): script trong thư mục tắt được đánh dấu *không chạy*; QA, dịch, preset và Test Biến đều quét cả script trong thư mục.
- **Chạy thử từng script đang bật** trong iframe cách ly (`sandbox="allow-scripts"`, không đọc được dữ liệu app), mỗi script một iframe như TH, với đủ thư viện TH cấp sẵn (**zod 4, lodash, jQuery, YAML, Vue, VueRouter**) và giả lập **toàn bộ `179` hàm của Tavern Helper 4.10** (biến theo scope, `eventOn`/`eventEmit`, nút, `initializeGlobal`/`waitGlobalInitialized`, `Mvu`, `SillyTavern`, `localStorage`…). Kết quả mỗi script: lỗi (phân loại cú pháp / tên không tồn tại / mạng / runtime), sự kiện đăng ký, global khởi tạo, API đã gọi, import.
- **Bắt schema Zod thật** khi script gọi `registerMvuSchema` (import `mvu_zod.js`) hoặc `registerVariableSchema(schema, { type: 'message' })`. Schema này thay cho phân tích tĩnh — card dựng schema bằng helper/hàm/bảng tra (vd `obj()`, `table()`) giờ không còn báo nhầm "biến không có trong Schema" — và `[initvar]` được **parse bằng chính schema đó** (lỗi kiểu/enum/min-max → `ZOD_INITVAR_INVALID`).
- **Phân tích tĩnh**: API đã bỏ (deprecated) kèm gợi ý thay thế, nút hiện trên thanh công cụ mà code không xử lý, import `http://` hoặc không ghim phiên bản, thư mục tắt mà script bên trong vẫn bật.
- Script nạp khung MVU (`MagVarUpdate/bundle.js`) không chạy lại — app đã tự giả lập MVU.
- Preview UI cũng nạp sẵn thư viện TH và stub đủ hàm TH nên giao diện dùng `$`, `_`, `z`, `Vue` hiển thị được.
- `[initvar]` giờ đọc bằng thư viện **yaml 2** (cùng thư viện MVU dùng) nên hiểu flow mapping `{ a: 1 }`, `[a, b]`, anchor…; vẫn cảnh báo YAML Colon Trap, Tab, trùng khóa.

## Thử mọi màn hình (trang Xem thử)

App tự tìm các màn hình của card và liệt kê ở tab **Màn hình**:

| Nhóm | Lấy từ đâu |
| --- | --- |
| Lời mở đầu | `first_mes` và từng `alternate_greetings`, mỗi lời dùng biến riêng của nó |
| Chiến đấu | Regex hoặc khối chiến đấu trong tin nhắn, và biến kiểu "đang giao chiến" trong Schema |
| Chính văn, khối giao diện | Mỗi regex vẽ giao diện và mỗi khối (`<tag>`, `【tag】`) mà script của card xử lý |
| Thanh trạng thái, nút script | Chỗ trống của MVU và các nút đang hiện của script |
| Regex đang tắt | Bật tạm để xem, không đổi card |

- **Mẫu tin nhắn** lấy từ ví dụ trong Worldbook, nhiều ví dụ thì chuyển qua lại được. Không có ví dụ thì app tự sinh một chuỗi khớp regex. Bấm **Sửa nội dung** để dán câu trả lời thật của AI.
- **Màn chiến đấu theo biến**: app bật cờ chiến đấu, điền đối thủ mẫu theo Schema rồi bấm hộ nút mở bảng chiến đấu. Sang màn khác thì biến trở về như cũ.
- **Thử hết màn hình** mở lần lượt từng màn và ghi kết quả: *Ổn*, *Có lỗi script*, *Cần mạng*, *Trống*, *Lỗi*. Lỗi lặp lại ở gần như mọi màn được gom lên đầu danh sách.
- **Gửi tin**: gõ vào ô chat (hoặc để giao diện gọi `/send`, `/trigger`) thì AI giả trả lời bằng mẫu đã chọn, hoặc hỏi bạn từng lần. Script gọi `generate()` cũng vậy. Lệnh `<UpdateVariable>` trong câu trả lời được áp dụng vào biến, đủ sự kiện MVU.
- App báo thêm hai lỗi chỉ thấy khi chạy thật: nút bấm không có code nào nhận, và CSS bị script khác gỡ mất.

"Ổn" nghĩa là màn đó vẽ ra được và không báo lỗi, chưa chắc đã đẹp hay đúng ý, nên vẫn cần nhìn qua. Màn tải giao diện từ mạng cần có mạng mới xem được.

### Trang SillyTavern giả

Ô **Chạy như SillyTavern** (mặc định bật) dựng một trang SillyTavern giả để thấy đúng thứ người chơi thấy, kể cả bảng mở đầu do script dựng. Tắt đi thì chỉ chạy regex và HTML:

- Tin nhắn hiển thị theo đúng chuỗi của ST: macro → regex hiển thị → bọc `<q>` → **showdown** (tuỳ chọn như ST) → **DOMPurify** (tiền tố `custom-` cho class, CSS gắn `.mes_text`). DOM giống ST: `#chat .mes[mesid] .mes_text`, mũi tên swipe (`first_mes` + `alternate_greetings`), nút script ở thanh dưới.
- **Mỗi script chạy trong iframe riêng** như TH, `window.parent` là trang ST giả, `$` là jQuery của trang, nên script gắn sự kiện / chèn hộp thoại Vue vào `#chat` chạy như thật. Khối ````html``` trong tin nhắn cũng thành iframe có API TH dùng chung.
- API đọc dữ liệu thật của card: `getTavernRegexes` (regex card theo kiểu TH), `isCharacterTavernRegexesEnabled`, `getWorldbook`/`getWorldbookNames`/`getCharWorldbookNames`/`getLorebookEntries`, `getCharacter`/`getCharData`; chat: `getChatMessages`, `setChatMessages` (đổi swipe…), `createChatMessages`, `deleteChatMessages`, `formatAsDisplayedMessage`; sự kiện `MESSAGE_SWIPED`, `CHARACTER_MESSAGE_RENDERED`…; có `localforage`, `crypto.subtle.digest`, `fetch('/api/…')` trả 404.
- Biến hai chiều với tab **Biến**: script đổi biến → bảng bên phải nhảy theo; nút trong khối html đổi biến → script đọc thấy giá trị mới. Lỗi / cảnh báo / toast của script hiện trong tab **Nhật ký** kèm tên script.
- Trang ST giả có origin riêng (URL `data:`), không đọc được dữ liệu của app. Vì thế code kiểm tra qua **`window.top`** (vd `window.top.SillyTavern`) sẽ thấy app chứ không thấy ST giả; script cần máy chủ ST (`/api/…`) chỉ chạy tới đó.

Danh mục API sinh từ mã nguồn extension: `npm run sync:th -- "<thư mục JS-Slash-Runner>"` → `public/js/th-api.js`. Gói thư viện: `npm run build:th` → `public/vendor/th-libs.js` và `public/vendor/yaml.js` (cần `npm install`).

## Chuẩn kiểm tra lỗi

App đọc code bằng cây cú pháp (acorn) thay vì dò chuỗi, nên biết giá trị nào thật sự được so sánh, biến nào thật sự được đọc. Chỉ báo điều đã xác nhận; điều chưa chắc thì hạ xuống **Gợi ý**. Card đạt khi không còn BLOCKER và MAJOR.

| Mức độ | Nghĩa |
| --- | --- |
| BLOCKER | Hỏng: card hoặc một phần card không chạy được |
| MAJOR | Lỗi: chạy được nhưng cho kết quả sai |
| MINOR | Nhỏ: không ảnh hưởng cách chạy, nên dọn |
| Gợi ý (INFO) | Tham khảo, không tính là lỗi |

| Hạng mục | Kiểm tra |
| --- | --- |
| 0 · Cấu trúc | Ký tự hỏng mã hóa, nội dung hoặc khối EJS bị cắt giữa chừng, thẻ đóng viết nhầm, YAML `[initvar]` không đọc được, trùng id mục |
| 1 · Cú pháp | JavaScript, EJS, decorator, macro `{{…}}` và regex sai cú pháp; toán tử bị dịch gộp vào tên khóa (`act['id in done']`) |
| 2 · Liên kết UI | Lời mở đầu gọi đúng regex dựng giao diện, regex có chạy và có bị DOMPurify cắt không, nút script có code xử lý, khóa cấu hình `data` khớp với code |
| 3 · Tên biến | Đối chiếu Schema Zod ↔ `[initvar]` ↔ quy tắc cập nhật ↔ EJS ↔ script. Card không có Schema thì lấy `[initvar]` làm chuẩn |
| 4 · Giá trị enum | Giá trị khởi tạo, quy tắc cập nhật và phép so sánh có nằm trong enum không, kèm gợi ý giá trị gần đúng; regex tách chuỗi có đọc được dữ liệu của card không |
| 5 · Gọi Worldbook | `getwi` gọi mục không có thật, mục rỗng, hoặc tên trùng nhiều mục |
| 6 · Logic chạy | Biến chưa có giá trị, đọc biến trước khi khai báo, `this` trong arrow function, thiếu giai đoạn, script Schema đang tắt, lỗi khi chạy thử script |
| 7 · Sót dịch | Chữ gốc còn hiện ra cho người đọc hoặc AI. Chỉ áp dụng cho card dịch, bỏ qua từ khóa và phần kỹ thuật |
| Bổ sung | Chuẩn card, Worldbook gắn sai, regex dễ treo, ngân sách token, mục không bao giờ kích hoạt hoặc không ai gọi |
| Văn phong | Góp ý cách viết nhân vật: từ đánh giá, ẩn dụ, câu lặp, giải thích thừa… |

**Sửa nhanh** chỉ gồm lỗi có đúng một cách sửa. Lỗi phải đoán (ví dụ giá trị enum gần giống) có nút riêng để bạn quyết định. Lỗi đã **Bỏ qua** được nhớ theo từng card và không tính vào kết luận.

### Kiểm tra từ dòng lệnh

```bash
npm run qa -- "đường/dẫn/card.json" another.png         # tóm tắt
npm run qa -- card.json --md > card_QA.md                # báo cáo Markdown
npm run qa -- card.json --min=MAJOR --json               # chỉ BLOCKER/MAJOR, dạng JSON
```

`--min` nhận `INFO`, `MINOR` (mặc định), `MAJOR`, `BLOCKER`. Lệnh trả mã thoát 1 nếu có BLOCKER (dùng được trong CI).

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
