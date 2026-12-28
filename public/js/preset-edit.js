/**
 * Chép prompt từ preset này sang preset kia (màn So sánh prompt). Module thuần, không DOM.
 *
 * Quy tắc: prompt đã có bản tương ứng ở bên kia thì ghi đè bản đó; chưa có thì chèn thêm.
 * Cặp app chỉ đoán (tên gần giống, hoặc nội dung giống chưa tới một nửa) không bị ghi đè, trừ khi người dùng chỉ đích danh.
 * Preset nguồn và đối tượng đích truyền vào không bị sửa; hàm trả về một bản JSON mới.
 */
import { pickOrder } from './preset-engine.js';

const otherSide = (side) => (side === 'a' ? 'b' : 'a');
/** Cặp ghép chưa đủ chắc để tự ghi đè. */
const isUnsure = (r) => r.match === 'fuzzy' || (r.match === 'content' && r.score < 0.5);
const idOf = (x) => String(x?.identifier ?? '');

/**
 * Việc sẽ làm với từng prompt, theo thứ tự trong preset nguồn.
 * @param {object[]} rows kết quả pairPrompts
 * @param {'a'|'b'} from bên nguồn
 * @param {string[]} ids identifier ở bên nguồn
 * @returns {{ id: string, name: string, action: 'insert'|'replace'|'skip', target?: string, targetName?: string, reason?: 'same'|'marker' }[]}
 */
export function planPromptCopy(rows, from, ids, { overwriteUnsure = false } = {}) {
  const to = otherSide(from);
  const want = new Set(ids);
  return rows
    .filter((r) => r[from] && want.has(r[from].identifier))
    .sort((x, y) => x[from].index - y[from].index)
    .map((r) => {
      const step = { id: r[from].identifier, name: r[from].name };
      if (!r[to] || (isUnsure(r) && !overwriteUnsure)) return { ...step, action: 'insert' };
      if (!r.differs) return { ...step, action: 'skip', reason: 'same' };
      if (r[from].marker !== r[to].marker) return { ...step, action: 'skip', reason: 'marker' };
      return { ...step, action: 'replace', target: r[to].identifier, targetName: r[to].name };
    });
}

/**
 * Chỗ chèn hợp lý khi không thả vào prompt cụ thể: cạnh prompt mà nó đang đứng cạnh ở preset nguồn.
 * @param {string[]} order thứ tự identifier ở preset đích
 * @param {Map<string, string>} partner identifier nguồn → identifier đích
 * @returns {{ id: string, after: boolean } | null} null: cuối danh sách
 */
function naturalPlace(source, id, order, partner) {
  const list = source.ordered.map((o) => o.identifier);
  const at = list.indexOf(id);
  const there = new Set(order);
  for (let i = at - 1; i >= 0; i--) if (there.has(partner.get(list[i]))) return { id: partner.get(list[i]), after: true };
  for (let i = at + 1; i < list.length; i++) if (there.has(partner.get(list[i]))) return { id: partner.get(list[i]), after: false };
  return null;
}

const partnersOf = (rows, from) => new Map(rows.filter((r) => r.a && r.b).map((r) => [r[from].identifier, r[otherSide(from)].identifier]));

/** Chỗ sẽ chèn prompt `id` khi không chỉ định, để báo trước cho người dùng. */
export const findNaturalPlace = ({ rows, from, source, target, id }) => naturalPlace(source, id, target.ordered.map((o) => o.identifier), partnersOf(rows, from));

/** Danh sách thứ tự đang dùng của JSON; preset chưa có thì tạo từ các prompt sẵn có. */
function orderOf(json) {
  const { order, count } = pickOrder(json);
  if (count) return order;
  const made = json.prompts.map((p) => ({ identifier: idOf(p), enabled: p?.enabled !== false }));
  json.prompt_order = [{ character_id: 100001, order: made }];
  return made;
}

/** Nhóm hiển thị (sk_groups) nhớ thành viên theo tên: đổi tên prompt thì đổi theo. */
function renameInGroups(json, oldName, newName) {
  if (oldName === newName || json.prompts.some((p) => p?.name === oldName)) return;
  for (const g of Array.isArray(json.extensions?.sk_groups) ? json.extensions.sk_groups : []) {
    if (Array.isArray(g?.m)) g.m = g.m.map((n) => (n === oldName ? newName : n));
  }
}

/**
 * @param {{ rows: object[], from: 'a'|'b', source: object, target: object, ids: string[],
 *           anchor?: { id: string, after: boolean } | null, overwriteUnsure?: boolean, newId?: () => string }} opts
 *   source, target: kết quả parsePreset; anchor: prompt ở preset đích mà người dùng thả cạnh nó
 * @returns {{ json: object, done: { id: string, name: string, to: string, replaced: boolean }[], skipped: { name: string, reason: string }[] }}
 */
export function copyPrompts({ rows, from, source, target, ids, anchor = null, overwriteUnsure = false, newId = () => crypto.randomUUID() }) {
  const json = structuredClone(target.raw);
  const order = orderOf(json);
  const partner = partnersOf(rows, from);
  const enabledIn = new Map(source.ordered.map((o) => [o.identifier, o.enabled]));
  const done = [];
  const skipped = [];
  let place = anchor;

  for (const step of planPromptCopy(rows, from, ids, { overwriteUnsure })) {
    const copy = structuredClone(source.prompts.get(step.id));
    if (step.action === 'skip' || !copy) {
      skipped.push({ name: step.name, reason: step.reason || 'missing' });
      continue;
    }
    const enabled = enabledIn.get(step.id);

    if (step.action === 'replace') {
      const at = json.prompts.findIndex((p) => idOf(p) === step.target);
      const old = json.prompts[at];
      // giữ mã và vai trò hệ thống của prompt đích, vì thứ tự prompt và SillyTavern tra theo chúng
      copy.identifier = old.identifier;
      for (const k of ['system_prompt', 'marker']) {
        if (k in old) copy[k] = old[k];
        else delete copy[k];
      }
      json.prompts[at] = copy;
      renameInGroups(json, old.name, copy.name);
      for (const o of order) if (idOf(o) === step.target) o.enabled = enabled;
      done.push({ id: step.id, name: step.name, to: step.target, replaced: true });
      continue;
    }

    const taken = json.prompts.some((p) => idOf(p) === step.id);
    if (taken && copy.marker) {
      // marker nhận diện bằng mã nên không nhân đôi được
      if (order.some((o) => idOf(o) === step.id)) {
        skipped.push({ name: step.name, reason: 'marker' });
        continue;
      }
    } else {
      if (taken) {
        copy.identifier = newId();
        if (copy.system_prompt) copy.system_prompt = false; // bản sao phải xóa được trong SillyTavern
      }
      json.prompts.push(copy);
    }
    const to = idOf(copy);
    // mã có trong thứ tự nhưng trước đó không có prompt: bỏ mục hỏng để không bị trùng
    for (let i = order.length - 1; i >= 0; i--) if (idOf(order[i]) === to) order.splice(i, 1);
    const where = place || naturalPlace(source, step.id, order.map(idOf), partner);
    const near = where ? order.findIndex((o) => idOf(o) === where.id) : -1;
    order.splice(near < 0 ? order.length : near + (where.after ? 1 : 0), 0, { identifier: copy.identifier, enabled });
    if (place) place = { id: to, after: true }; // các prompt sau nối tiếp nhau
    partner.set(step.id, to);
    done.push({ id: step.id, name: step.name, to, replaced: false });
  }
  return { json, done, skipped };
}
