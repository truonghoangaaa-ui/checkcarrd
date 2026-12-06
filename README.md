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
- **Kiểm toán QA 0–7 tự động** và **Xuất ngược file JSON** (tự đồng bộ `extensions.world === character_book.name`).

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

### Cách 3: Tự động deploy bằng GitHub Actions

Đã có sẵn file `.github/workflows/deploy.yml`. Chỉ cần vào GitHub Repo → **Settings → Secrets and variables → Actions** → thêm secret `CLOUDFLARE_API_TOKEN` (quyền *Edit Cloudflare Workers*).
