/**
 * Built-in Demo CCv3 RPG Card (Vietnamese) to test UI Preview,
 * Interactive TavernHelper Bridge, MVU+Zod 4, EJS getwi, Dual-plane Regex & QA 0-7.
 */

export const DEMO_STARTER_HTML = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 18px;
    font-family: 'Be Vietnam Pro', system-ui, sans-serif;
    background: radial-gradient(circle at top, #1f1b16 0%, #12100e 100%);
    color: #efe6d5;
  }
  .card {
    max-width: 680px;
    margin: 0 auto;
    border: 1px solid rgba(212, 168, 83, 0.38);
    border-radius: 14px;
    padding: 22px;
    background: linear-gradient(180deg, rgba(32, 27, 21, 0.96), rgba(18, 16, 13, 0.98));
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  }
  .eyebrow {
    font-size: 11px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: #d4a853;
    margin-bottom: 6px;
  }
  h1 {
    margin: 0 0 6px;
    font-family: Georgia, serif;
    font-size: 24px;
    color: #f8ecd1;
  }
  p.sub {
    margin: 0 0 18px;
    font-size: 13px;
    color: #b7aa94;
    line-height: 1.5;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
    gap: 12px;
    margin-bottom: 16px;
  }
  label {
    display: block;
    font-size: 12px;
    color: #d4a853;
    margin-bottom: 5px;
    font-weight: 600;
  }
  input, select {
    width: 100%;
    padding: 9px 11px;
    border-radius: 8px;
    border: 1px solid rgba(212, 168, 83, 0.28);
    background: #141210;
    color: #f5efe4;
    font-size: 13px;
  }
  .actions {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 10px;
  }
  button {
    cursor: pointer;
    border: 0;
    border-radius: 8px;
    padding: 10px 16px;
    font-weight: 600;
    font-size: 13px;
    transition: transform .12s ease, opacity .12s ease;
  }
  button:active { transform: scale(0.98); }
  .btn-primary {
    background: linear-gradient(135deg, #d4a853, #b07d2b);
    color: #16120c;
  }
  .btn-ghost {
    background: rgba(212, 168, 83, 0.12);
    color: #e9d7b4;
    border: 1px solid rgba(212, 168, 83, 0.3);
  }
  .status {
    margin-top: 12px;
    font-size: 12px;
    color: #86efac;
    min-height: 18px;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="eyebrow">Bản Mệnh Thư · Demo StarterUI</div>
    <h1>Khởi Tạo Hành Trình Biên Giới</h1>
    <p class="sub">Thử thay đổi xuất thân hoặc niên lịch rồi bấm <strong>Cập Nhật Biến MVU</strong> — bảng biến bên phải của ST Card Studio sẽ nhảy giá trị ngay lập tức!</p>
    <div class="grid">
      <div>
        <label for="f-name">Danh xưng</label>
        <input id="f-name" type="text" value="Lữ Khách Vô Danh" />
      </div>
      <div>
        <label for="f-region">Khu vực khởi hành</label>
        <select id="f-region">
          <option value="Thương Cảng Ánh Trăng">Thương Cảng Ánh Trăng</option>
          <option value="Pháo Đài Đá Đen">Pháo Đài Đá Đen</option>
          <option value="Rừng Sương Cổ">Rừng Sương Cổ</option>
        </select>
      </div>
      <div>
        <label for="f-year">Niên lịch (AN)</label>
        <select id="f-year">
          <option value="985">985 AN — Đêm trước bão</option>
          <option value="990">990 AN — Chiến dịch Biên giới</option>
          <option value="996">996 AN — Kỷ nguyên Mới</option>
        </select>
      </div>
    </div>
    <div class="actions">
      <button class="btn-primary" id="btn-apply">⚡ Cập Nhật Biến MVU</button>
      <button class="btn-ghost" id="btn-damage">Test -15 HP</button>
      <button class="btn-ghost" id="btn-start">Gửi Slash /send</button>
    </div>
    <div class="status" id="status-msg"></div>
  </div>
  <script>
    const statusEl = document.getElementById('status-msg');
    document.getElementById('btn-apply').addEventListener('click', () => {
      const cur = (window.Mvu && window.Mvu.getMvuData().stat_data) || {};
      const next = Object.assign({}, cur, {
        Thế_giới: Object.assign({}, cur.Thế_giới || {}, {
          Năm_AN: Number(document.getElementById('f-year').value),
          Địa_điểm: document.getElementById('f-region').value
        }),
        Nhân_vật: Object.assign({}, cur.Nhân_vật || {}, {
          Tên: document.getElementById('f-name').value.trim() || 'Lữ Khách Vô Danh'
        })
      });
      window.Mvu.replaceMvuData({ stat_data: next });
      statusEl.textContent = '✓ Đã cập nhật stat_data qua Mvu.replaceMvuData()!';
    });

    document.getElementById('btn-damage').addEventListener('click', () => {
      const cur = window.Mvu.getMvuData().stat_data || {};
      const hp = Math.max(0, Number(cur.Nhân_vật?.HP ?? 100) - 15);
      cur.Nhân_vật = Object.assign({}, cur.Nhân_vật || {}, { HP: hp });
      window.Mvu.replaceMvuData({ stat_data: cur });
      statusEl.textContent = '✓ HP đã giảm còn ' + hp + '/100.';
    });

    document.getElementById('btn-start').addEventListener('click', async () => {
      await window.triggerSlash('/send Bắt đầu hành trình tại ' + document.getElementById('f-region').value + '|/trigger');
      statusEl.textContent = '✓ Đã gửi lệnh triggerSlash() về Bridge Log.';
    });
  </script>
</body>
</html>`;

export function createDemoCard() {
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'Biên Niên Sử Ánh Trăng (Demo CCv3)',
      nickname: 'Biên Niên Sử',
      description:
        'Thế giới sandbox RPG mô phỏng biên giới lục địa phía Bắc. Mọi sự kiện lịch sử, trạng thái nhân vật và địa danh được điều phối qua hệ thống MVU Zod 4 + ST-Prompt-Template (EJS) với kiến trúc Worldbook 2 lớp chống spoiler.',
      personality: 'Khách quan, giàu chi tiết cảm giác, giữ nghiêm nhân quả và không hành động thay {{user}}.',
      scenario: 'Một đêm mưa tại Thương Cảng Ánh Trăng trước khi đoàn thương thuyền phương Nam cập bến.',
      first_mes: `<DemoStarterUI></DemoStarterUI>

<thought>
Kiểm tra nhịp mở đầu: giữ bối cảnh tĩnh lặng, không viết sẵn suy nghĩ cho {{user}}.
</thought>

<content>
Ánh đèn dầu hắt xuống mặt cầu gỗ ướt mưa của §h#d4a853Thương Cảng Ánh Trăng§h. Xa phía cửa biển, tiếng chuông gác vang lên ba nhịp báo hiệu §nHải Đội Đen|Đoàn tàu tuần tra tinh nhuệ của Đế Chế phương Bắc§n vừa thả neo ngoài khơi.

Trên bến cảng chỉ còn vài bóng người thu dọn lưới, còn cánh cửa quán rượu *Mỏ Neo Gãy* vẫn he mở một vệt sáng vàng ấm.
</content>`,
      alternate_greetings: [
        `<content>
Gió lạnh quét qua bức tường thành §b#60a5faPháo Đài Đá Đen§b. Người gác cổng đặt tay lên chuôi kiếm, ánh mắt dò xét đoàn lữ hành vừa tiến vào từ con đường núi.
</content>`,
      ],
      mes_example: '',
      creator_notes:
        'Card mẫu đi kèm ST Card Studio để test đủ bộ: StarterUI iframe + TavernHelper Bridge + MVU Zod 4 + [initvar] YAML + EJS await getwi + [STAGE] slicing + Dual-plane Regex.',
      system_prompt: '',
      post_history_instructions: '',
      tags: ['demo', 'rpg', 'mvu-zod4', 'ejs', 'vietnamese'],
      creator: 'ST Card Studio',
      character_version: '1.0.0',
      extensions: {
        world: 'Biên Niên Sử Ánh Trăng WB',
        depth_prompt: {
          prompt: '',
          depth: 4,
          role: 'system',
        },
        regex_scripts: [
          {
            id: 'demo-rx-starter-ui',
            scriptName: '[Display] Render DemoStarterUI trong ```html',
            findRegex: '/<DemoStarterUI>[\\s\\S]*?<\\/DemoStarterUI>/gi',
            replaceString: `\n\`\`\`html\n${DEMO_STARTER_HTML}\n\`\`\`\n`,
            trimStrings: [],
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            runOnEdit: false,
            substituteRegex: 0,
            minDepth: 0,
            maxDepth: null,
          },
          {
            id: 'demo-rx-strip-mvu',
            scriptName: '[PromptOnly] Cắt <UpdateVariable> khỏi lịch sử gửi AI',
            findRegex: '/<UpdateVariable>[\\s\\S]*?<\\/UpdateVariable>/gi',
            replaceString: '',
            trimStrings: [],
            placement: [2],
            disabled: false,
            markdownOnly: false,
            promptOnly: true,
            runOnEdit: false,
            substituteRegex: 0,
            minDepth: 0,
            maxDepth: null,
          },
          {
            id: 'demo-rx-fold-mvu',
            scriptName: '[Display] Gập <UpdateVariable> thành <details>',
            findRegex: '/<UpdateVariable>([\\s\\S]*?)<\\/UpdateVariable>/gi',
            replaceString: '<details class="st-mvu-fold"><summary>📦 Nhật ký cập nhật biến MVU</summary><pre>$1</pre></details>',
            trimStrings: [],
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            runOnEdit: false,
            substituteRegex: 0,
            minDepth: 0,
            maxDepth: null,
          },
        ],
        tavern_helper: {
          scripts: [
            {
              id: 'demo-th-schema',
              type: 'script',
              enabled: true,
              name: '[MVU] Schema Zod 4 — Biên Niên Sử',
              info: 'Định nghĩa schema Zod 4 chuẩn không dùng z.coerce.boolean()/.strict()/.passthrough()',
              content: `// MVU Zod 4 Schema (globals z & _ injected by MagVarUpdate)
await waitGlobalInitialized('Mvu');

const WorldSchema = z.object({
  Thế_giới: z.object({
    Năm_AN: z.coerce.number().transform(v => _.clamp(v, 900, 1050)),
    Địa_điểm: z.string(),
    Thời_tiết: z.enum(['Quang đãng', 'Mưa nhẹ', 'Bão biển', 'Sương mù']),
    Ghi_chú: z.string().prefault('')
  }),
  Nhân_vật: z.object({
    Tên: z.string(),
    HP: z.coerce.number().transform(v => _.clamp(v, 0, 100)),
    Bạc: z.coerce.number().transform(v => _.clamp(v, 0, 999999)),
    Giai_đoạn_sự_kiện: z.coerce.number().transform(v => _.clamp(v, 1, 3)),
    Túi_đồ: z.array(z.string())
  }),
  _Phiên_bản: z.string().prefault('1.0.0')
});

registerMvuSchema(WorldSchema);`,
              button: { enabled: false, buttons: [] },
              data: {},
            },
          ],
          variables: {},
        },
      },
      character_book: {
        name: 'Biên Niên Sử Ánh Trăng WB',
        description: 'Worldbook mẫu chuẩn kiến trúc 2 lớp + MVU + EJS Router',
        scan_depth: 8,
        token_budget: 8192,
        recursive_scanning: false,
        extensions: {},
        entries: [
          {
            id: 500,
            comment: '500 [initvar]',
            keys: [],
            secondary_keys: [],
            content: `Thế_giới:
  Năm_AN: 985
  Địa_điểm: "Thương Cảng Ánh Trăng"
  Thời_tiết: "Mưa nhẹ"
  Ghi_chú: "Cảng biên giới: nơi giao thương phương Bắc"
Nhân_vật:
  Tên: "Lữ Khách Vô Danh"
  HP: 100
  Bạc: 250
  Giai_đoạn_sự_kiện: 1
  Túi_đồ:
    - "La bàn đồng"
    - "Áo choàng đi mưa"
_Phiên_bản: "1.0.0"`,
            constant: false,
            selective: false,
            insertion_order: 10,
            enabled: false,
            position: 'before_char',
            extensions: {
              position: 0,
              depth: 4,
              role: 0,
              selectiveLogic: 0,
              prevent_recursion: true,
              exclude_recursion: true,
              ignore_budget: false,
            },
          },
          {
            id: 501,
            comment: '501 [EJS Router] Điều phối Niên lịch & Sự kiện',
            keys: [],
            secondary_keys: [],
            content: `@@always_enabled
@@generate_before
<%_
const year = getvar('stat_data.Thế_giới.Năm_AN');
const loc = getvar('stat_data.Thế_giới.Địa_điểm') || '';
const stage = Number(getvar('stat_data.Nhân_vật.Giai_đoạn_sự_kiện') ?? 1);
let out = [];

if (loc.includes('Thương Cảng')) {
  out.push(await getwi(charLoreBook, '[Địa Danh] Thương Cảng Ánh Trăng'));
}
if (year !== null && year !== undefined && year >= 990) {
  const rawEvent = await getwi(charLoreBook, '[Sự Kiện] Chiến Dịch Biên Giới');
  // Cắt [STAGE] chống spoiler: chỉ lấy tối đa tới stage hiện tại
  const parts = rawEvent.split(/(?=\\[STAGE\\s+\\d+\\])/i);
  const allowed = parts.filter((p) => {
    const m = p.match(/^\\[STAGE\\s+(\\d+)\\]/i);
    return !m || Number(m[1]) <= stage;
  });
  out.push(allowed.join('\\n'));
}
_%>
<%- out.filter(Boolean).join('\\n\\n') -%>`,
            constant: true,
            selective: false,
            insertion_order: 50,
            enabled: true,
            position: 'after_char',
            extensions: {
              position: 1,
              depth: 4,
              role: 0,
              selectiveLogic: 0,
              prevent_recursion: true,
              exclude_recursion: true,
              ignore_budget: true,
            },
          },
          {
            id: 505,
            comment: '505 [mvu_update] Quy tắc cập nhật biến',
            keys: [],
            secondary_keys: [],
            content: `Cuối mỗi lượt, xuất thẻ <UpdateVariable><JSONPatch>[...]</JSONPatch></UpdateVariable> để cập nhật thay đổi thực tế (dùng "delta" cho HP và Bạc, không viết tiền tố "/stat_data/").
Ví dụ:
<UpdateVariable>
<JSONPatch>
[
  {"op": "delta", "path": "/Nhân_vật/HP", "value": -10},
  {"op": "replace", "path": "/Thế_giới/Địa_điểm", "value": "Pháo Đài Đá Đen"},
  {"op": "insert", "path": "/Nhân_vật/Túi_đồ/-", "value": "Thư niêm phong"}
]
</JSONPatch>
</UpdateVariable>`,
            constant: true,
            selective: false,
            insertion_order: 90,
            enabled: true,
            position: 'before_char',
            extensions: {
              position: 4,
              depth: 1,
              role: 0,
              selectiveLogic: 0,
              prevent_recursion: true,
              exclude_recursion: true,
              ignore_budget: true,
            },
          },
          {
            id: 506,
            comment: '506 Danh sách biến hiện tại',
            keys: [],
            secondary_keys: [],
            content: `<status_current_variables>
{{format_message_variable::stat_data}}
</status_current_variables>`,
            constant: true,
            selective: false,
            insertion_order: 95,
            enabled: true,
            position: 'before_char',
            extensions: {
              position: 4,
              depth: 0,
              role: 0,
              selectiveLogic: 0,
              prevent_recursion: true,
              exclude_recursion: true,
              ignore_budget: true,
            },
          },
          {
            id: 101,
            comment: '[Địa Danh] Thương Cảng Ánh Trăng',
            keys: ['Thương Cảng', 'Ánh Trăng', 'Mỏ Neo Gãy'],
            secondary_keys: [],
            content: `Thương Cảng Ánh Trăng nằm ở vịnh sâu phía Tây Bắc, nổi tiếng với đèn dầu hổ phách và quán rượu Mỏ Neo Gãy nơi thủy thủ trao đổi tin tức biên giới. Mùa mưa kéo dài từ tháng 9 đến tháng 11.`,
            constant: false,
            selective: true,
            insertion_order: 120,
            enabled: false,
            position: 'before_char',
            extensions: {
              position: 0,
              depth: 4,
              role: 0,
              selectiveLogic: 0,
              prevent_recursion: true,
              exclude_recursion: true,
              ignore_budget: false,
            },
          },
          {
            id: 102,
            comment: '[Sự Kiện] Chiến Dịch Biên Giới',
            keys: [],
            secondary_keys: [],
            content: `[STAGE 1]
Năm 990 AN: Hải Đội Đen bắt đầu kiểm soát chặt các tuyến thương thuyền ngoài khơi Thương Cảng Ánh Trăng. Giá muối và thuốc men tăng vọt.

[STAGE 2]
Lệnh giới nghiêm ban bố trên toàn bộ tuyến đường nối cảng với Pháo Đài Đá Đen. Các đoàn buôn phải có giấy thông hành dấu sáp đỏ.

[STAGE 3]
Hiệp ước đình chiến tạm thời được ký kết tại Pháo Đài Đá Đen, mở lại tuyến giao thương phương Nam.`,
            constant: false,
            selective: true,
            insertion_order: 150,
            enabled: false,
            position: 'after_char',
            extensions: {
              position: 1,
              depth: 4,
              role: 0,
              selectiveLogic: 0,
              prevent_recursion: true,
              exclude_recursion: true,
              ignore_budget: false,
            },
          },
          {
            id: 103,
            comment: '[NPC] Thuyền Trưởng Cassian',
            keys: ['Cassian', 'thuyền trưởng', 'Hải Đội Đen'],
            secondary_keys: ['biển', 'tàu', 'cảng'],
            content: `Cassian là chỉ huy trầm tĩnh của tàu tuần tra Hắc Ưng. Ông giữ kỷ luật sắt nhưng không dung thứ cho hành vi sách nhiễu dân thường ở cảng.`,
            constant: false,
            selective: true,
            insertion_order: 200,
            enabled: true,
            position: 'after_char',
            extensions: {
              position: 1,
              depth: 4,
              role: 0,
              selectiveLogic: 0,
              prevent_recursion: true,
              exclude_recursion: true,
              ignore_budget: false,
            },
          },
        ],
      },
    },
  };
}
