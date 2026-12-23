/**
 * Góp ý văn phong khi viết thẻ nhân vật — rút từ bộ giáo trình 7 phần (thông tin cơ bản, bảng màu, ba mặt,
 * trộn màu, tầng nhân cách cốt lõi, giải thích lần hai, hình tượng) và hướng dẫn AIRP.
 *
 * Chỉ là gợi ý (INFO), không ảnh hưởng kết luận QA. Chỉ soi các phần nhận ra chắc là hồ sơ nhân vật;
 * lore, quy tắc hệ thống, EJS, HTML đều bỏ qua.
 */
import { place } from './qa-context.js';

const SECTIONS = [
  ['mixing', /trộn màu|pha màu|hòa màu|color[_ ]?mix/i],
  ['palette', /bảng màu|palette|màu nền|màu chủ đạo|điểm xuyết|tính khí/i],
  ['faces', /(?:tính )?ba mặt|tam diện|three[_ ]?faces/i],
  ['explain', /giải thích (?:lần hai|thứ cấp|lần 2)|secondary[_ ]?explanation/i],
  ['core', /nhân cách (?:cốt lõi|tầng sâu)|tầng nhân cách|cốt lõi (?:tính|nhân) cách|personality[_ ]?core/i],
  ['basic', /thông tin (?:cơ bản|nhân vật)|basic[_ ]?info|hồ sơ nhân vật|chi tiết nhân vật/i],
  ['persona', /tính cách|personality|biểu đạt trong bối cảnh|cấu trúc cuộc sống/i],
];
const classify = (name) => SECTIONS.find(([, re]) => re.test(name))?.[0] || null;

/** Chia nội dung thành các khối { kind, start, end } theo thẻ <Tên_Phần> và tiêu đề #. */
function blocksOf(text, title) {
  const whole = classify(title);
  const marks = [{ pos: 0, kind: whole }];
  for (const m of text.matchAll(/^[ \t]*(?:<([^\s/<>!%][^<>\n]{0,60})>|#{1,4}[ \t]+([^\n]{2,80})|【([^】\n]{2,60})】|<\/([^<>\n]{1,60})>)[ \t]*$/gm)) {
    const name = m[1] || m[2] || m[3];
    marks.push({ pos: m.index, kind: name ? classify(name) || (m[1] ? marks[marks.length - 1].kind : whole) : whole });
  }
  return marks.map((b, i) => ({ kind: b.kind, start: b.pos, end: marks[i + 1]?.pos ?? text.length })).filter((b) => b.kind && b.end - b.start > 40);
}

const any = null;
const RULES = [
  {
    code: 'W_INTENSIFIER',
    in: ['palette', 'persona', 'core', 'mixing', 'faces'],
    re: /(?:^|[\s"“(])(cực kỳ|cực kì|tột cùng|vô cùng|hết mức)(?=[\s,.;:"”)]|$)/giu,
    title: 'Từ khuếch đại trong phần tính cách',
    detail: '"Cực kỳ", "tột cùng", "vô cùng" khiến AI kéo nhân vật về cực đoan và mất độ đàn hồi.',
    suggestion: 'Bỏ từ khuếch đại, thay bằng một hành vi cụ thể cho thấy mức độ.',
  },
  {
    code: 'W_ABSOLUTE',
    in: ['palette', 'persona', 'core', 'faces'],
    re: /(?:^|[\s"“(])(luôn luôn|lúc nào cũng|không bao giờ|tuyệt đối không|chưa bao giờ|mãi mãi)(?=[\s,.;:"”)]|$)/giu,
    title: 'Câu tuyệt đối trong phần tính cách',
    detail: 'Viết "luôn luôn / không bao giờ" thì mọi tình huống nhân vật đều phản ứng y hệt nhau.',
    suggestion: 'Viết thành khuynh hướng: "thường", "dễ", "khó mà", "trừ phi…".',
  },
  {
    code: 'W_TEMPORARY',
    in: ['basic'],
    re: /(?:^|[\s"“(])(hiện đang|dạo gần đây|chưa (?:hề )?quen biết|vẫn chưa gặp|(?<=\n[ \t]*)(?:vừa mới|mới đây|gần đây))(?=[\s,.;:"”)]|$)/giu,
    title: 'Trạng thái tạm thời trong thông tin cơ bản',
    detail: 'Thông tin cơ bản nằm trong prompt suốt cả câu chuyện. Trạng thái như "hiện đang", "vừa mới", "chưa quen biết {{user}}" sẽ sai sau vài lượt.',
    suggestion: 'Chuyển sang lời mở đầu hoặc biến MVU; ở đây chỉ giữ điều đúng lâu dài.',
  },
  {
    code: 'W_SIMILE',
    in: ['basic'],
    line: /ngoại hình|ngoại quan|dung mạo|mái tóc|tóc:|mắt:|vóc dáng|thân hình|trang phục|appearance/i,
    re: /(?:^|\s)(giống như|tựa như|hệt như|như thể|như là|tựa hồ)(?=\s)/giu,
    title: 'Ẩn dụ trong mô tả ngoại hình',
    detail: 'So sánh trong phần ngoại hình dễ bị AI lặp lại nguyên văn mỗi lần tả nhân vật.',
    suggestion: 'Chỉ ghi điều nhìn thấy được: màu, độ dài, chất liệu, dấu vết. Hình tượng để dành cho phần cuối.',
  },
  {
    code: 'W_JUDGEMENT',
    in: ['basic'],
    line: /ngoại hình|ngoại quan|dung mạo|mái tóc|tóc:|mắt:|vóc dáng|thân hình|làn da|appearance/i,
    re: /(?:^|\s)(xinh đẹp|tinh xảo|hoàn mỹ|hoàn hảo|mê người|quyến rũ|tuyệt sắc|bệnh hoạn|thanh tú)(?=[\s,.;:]|$)/giu,
    title: 'Từ đánh giá trong mô tả ngoại hình',
    detail: '"Xinh đẹp", "tinh xảo"… là kết luận của tác giả, AI không vẽ ra được gì từ đó.',
    suggestion: 'Thay bằng chi tiết khiến người đọc tự kết luận.',
  },
  {
    code: 'W_EXPLAIN',
    in: ['palette', 'mixing'],
    re: /(?:^|\s)(bởi vì|tại vì|sở dĩ|nguyên nhân là|lý do là)(?=\s)/giu,
    title: 'Giải thích lý do ngay trong bảng màu',
    detail: 'Phần phái sinh chỉ nên viết nhân vật làm gì. Câu "bởi vì" biến hành vi thành bài phân tích tâm lý.',
    suggestion: 'Chuyển phần "tại sao" sang mục Giải thích lần hai.',
  },
  {
    code: 'W_CONTRAST',
    in: ['mixing'],
    re: /(?:^|[.!?]\s+|\n\s*|,\s*)(nhưng|tuy nhiên|thế nhưng|mặc dù|tuy vậy)(?=[\s,])/giu,
    title: 'Dùng "nhưng / tuy nhiên" để trộn màu',
    detail: 'Từ chuyển ý khiến hai mặt tính cách loại trừ nhau thay vì cùng tồn tại.',
    suggestion: 'Đặt hai sự thật cạnh nhau, bỏ từ chuyển ý.',
  },
  {
    code: 'W_DEFENSE_LABEL',
    in: ['core', 'persona'],
    re: /cơ chế (?:phòng ngự|phòng vệ|tự vệ)\s*[:：]\s*([\p{L} ,]{2,28})[.\n]/giu,
    title: 'Cơ chế phòng ngự chỉ là một nhãn',
    detail: 'Viết "Trốn tránh", "Lùi bước" thì AI chỉ nhận được cái tên, không biết nhân vật làm gì.',
    suggestion: 'Viết thành hành động: khi bị dồn, nhân vật nói gì, tay làm gì, đi đâu.',
  },
  {
    code: 'W_STAGE_DIRECTION',
    in: ['basic', 'palette', 'persona', 'core', 'faces', 'mixing'],
    re: /(nên biểu hiện (?:đầy đủ|rõ)|tránh kiềm chế|cần thể hiện đầy đủ|phải diễn (?:đạt|xuất) đầy đủ|hãy thể hiện thật)/giu,
    title: 'Mệnh lệnh diễn xuất cho AI',
    detail: 'Câu kiểu "nên biểu hiện đầy đủ, tránh kiềm chế" đẩy nhân vật diễn quá tay ở mọi cảnh.',
    suggestion: 'Bỏ mệnh lệnh; để hành vi và ngữ liệu tự dẫn dắt.',
  },
];

const PLACEHOLDER = /<(?:Tên[ _]nhân vật|Tên nhân vật[^<>\n]{0,40}|điền[^<>\n]{2,60}|viết[^<>\n]{4,80} vào đây)>|\[(?:Tên nhân vật|điền[^\]\n]{2,60})\]|^[ \t]*[-*]?[ \t]*(?:[\p{L} ]{2,40}:[ \t]*)?(?:…{2,}|\.{6,})[ \t]*$|\b(?:TODO|FIXME|lorem ipsum)\b/gimu;

/** @returns {Array<{code,title,detail,at,group,suggestion}>} */
export function lintWriting(ctx) {
  const out = [];
  const add = (rule, at, extra = '') => out.push({ code: rule.code, title: rule.title, detail: rule.detail + extra, suggestion: rule.suggestion, at, group: rule.code });

  const sources = [
    ...ctx.entries.filter((e) => !ctx.lints.has(e)).map((e) => ({ text: String(e.content || ''), title: e.comment || '', at: (p, l) => place('entry', e, ctx.entryIndex.get(e), String(e.content || ''), p, l) })),
    ...ctx.fields.filter((f) => /description|personality/.test(f.label)).map((f) => ({ text: f.text, title: f.label === 'data.personality' ? 'personality' : 'Hồ sơ nhân vật', at: (p, l) => place('field', f, null, f.text, p, l) })),
  ];

  for (const src of sources) {
    const { text } = src;
    if (text.length < 80 || /<%|<script|<style|<html|"op"\s*:/i.test(text) || /mvu_update|\[initvar\]/i.test(src.title)) continue;
    const blocks = blocksOf(text, src.title);
    if (!blocks.length) continue;

    for (const rule of RULES) {
      let shown = 0;
      for (const b of blocks) {
        if (rule.in !== any && !rule.in.includes(b.kind)) continue;
        const body = text.slice(b.start, b.end);
        for (const m of body.matchAll(rule.re)) {
          const pos = b.start + m.index + m[0].indexOf(m[1]);
          if (rule.line) {
            const ls = text.lastIndexOf('\n', pos) + 1;
            const prev = text.lastIndexOf('\n', ls - 2) + 1;
            if (!rule.line.test(text.slice(prev, pos))) continue;
          }
          if (inQuotes(text, pos)) continue; // lời thoại mẫu của nhân vật
          add(rule, src.at(pos, m[1].length));
          if (++shown >= 3) break;
        }
        if (shown >= 3) break;
      }
    }

    const ph = [...text.matchAll(PLACEHOLDER)][0];
    if (ph) {
      out.push({ code: 'W_PLACEHOLDER', title: 'Chỗ trống của mẫu chưa điền', detail: 'Còn nguyên phần chờ điền của mẫu — AI sẽ đọc nó như nội dung thật.', suggestion: 'Điền nốt hoặc xóa dòng này.', at: src.at(ph.index, ph[0].length), group: 'W_PLACEHOLDER' });
    }

    const lines = text.split('\n').filter((l) => l.trim().length > 15);
    const withUser = lines.filter((l) => /\{\{user\}\}/i.test(l)).length;
    if (lines.length >= 12 && withUser / lines.length > 0.45) {
      out.push({ code: 'W_USER_CENTRIC', title: 'Hồ sơ xoay quanh {{user}} quá nhiều', detail: `${withUser}/${lines.length} dòng nhắc tới {{user}} — nhân vật dễ mất đời sống riêng, cảnh nào cũng hướng về người chơi.`, suggestion: 'Thêm công việc, thói quen, quan hệ và mâu thuẫn không liên quan đến {{user}}.', at: src.at(text.search(/\{\{user\}\}/i), 8), group: 'W_USER_CENTRIC' });
    }
  }

  // câu dài lặp nguyên văn giữa các mục đang bật
  const seen = new Map();
  for (const e of ctx.entries) {
    if (!e.enabled || ctx.lints.has(e)) continue;
    const text = String(e.content || '');
    if (!classify(e.comment || '') && !blocksOf(text, '').length) continue;
    let pos = 0;
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (t.length >= 70 && !/^[<#=【[]/.test(t)) {
        const old = seen.get(t);
        if (old && old.e !== e) {
          if (!old.used) out.push({ code: 'W_DUPLICATE', title: 'Câu lặp nguyên văn ở nhiều mục nhân vật', detail: 'Cùng một câu nằm ở nhiều mục đang bật: tốn token và khiến AI lặp lại chi tiết đó.', suggestion: 'Giữ câu ở một nơi.', at: place('entry', old.e, ctx.entryIndex.get(old.e), String(old.e.content), old.pos, 80), group: 'W_DUPLICATE' });
          old.used = true;
          out.push({ code: 'W_DUPLICATE', title: 'Câu lặp nguyên văn ở nhiều mục nhân vật', detail: '', suggestion: null, at: place('entry', e, ctx.entryIndex.get(e), text, pos + line.indexOf(t), 80), group: 'W_DUPLICATE' });
        } else if (!old) seen.set(t, { e, pos: pos + line.indexOf(t), used: false });
      }
      pos += line.length + 1;
    }
  }
  return out;
}

function inQuotes(text, pos) {
  const ls = text.lastIndexOf('\n', pos) + 1;
  const before = text.slice(ls, pos);
  const straight = (before.match(/"/g) || []).length % 2 === 1;
  const curly = before.lastIndexOf('“') > before.lastIndexOf('”') || before.lastIndexOf('「') > before.lastIndexOf('」');
  return straight || curly;
}
