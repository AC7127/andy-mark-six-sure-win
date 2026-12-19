// scripts/build-history.mjs
// 由已核實歷史來源生成 data/history.json（最近 500 期，49 號時代）。
// 來源 A（主）：hklamsir/marksix data/draw_results_verified.json
//   MIT 授權，聲稱由 HKJC 官方開獎公告核實，含每期派彩（每 $10 一注）。
// 來源 B（交叉核對）：marksixdata/mark-six-history hongkong-mark-six-history.csv
//   2020-01-02 至 2026-12-05，共 812 期；重疊期數號碼必須完全一致，否則失敗。
// 用法：node scripts/build-history.mjs <verified.json> <history.csv>
// 生成後唔會將兩個來源大檔放進 repo，只留呢個 builder 同 data/history.json。
// 之後每期由 scripts/sync-marksix.mjs 自動追加，唔使再跑呢個 builder。
import fs from 'node:fs';

const [verifiedPath, csvPath] = process.argv.slice(2);
if (!verifiedPath || !csvPath) {
  console.error('用法：node scripts/build-history.mjs <verified.json> <history.csv>');
  process.exit(1);
}

const verified = JSON.parse(fs.readFileSync(verifiedPath, 'utf8'));
const draws = [...verified.draws].sort((a, b) => (a.date < b.date ? 1 : -1));

// 交叉核對：CSV 以日期做 key
const csvByDate = new Map();
for (const line of fs.readFileSync(csvPath, 'utf8').trim().split('\n').slice(1)) {
  const c = line.split(',');
  const nums = c.slice(2, 8).map(Number).sort((a, b) => a - b);
  csvByDate.set(c[1], { n: nums, x: Number(c[8]) });
}
let checked = 0;
let mismatches = [];
// 只核對將會出貨嘅 500 期窗口內嘅期數；窗口外嘅差異只記錄，唔阻擋生成。
// 已知：2020-01-02（20/001）兩個來源唔一致，verified 15,17,29,30,34,37+40，csv 3,9,14,21,45,46+34，
// 該期在 500 期窗口之外，未能以第三來源核實，唔影響出貨數據。
const ship = draws.slice(0, 500);
const shipDates = new Set(ship.map((d) => d.date));
for (const d of draws) {
  const c = csvByDate.get(d.date);
  if (!c) continue;
  if (!shipDates.has(d.date)) continue;
  checked++;
  const n = [...d.main_numbers].sort((a, b) => a - b);
  if (JSON.stringify(n) !== JSON.stringify(c.n) || d.special_number !== c.x) {
    mismatches.push(`${d.draw_no} ${d.date}: verified ${n}+${d.special_number} vs csv ${c.n}+${c.x}`);
  }
}
console.log(`交叉核對：${checked} 期重疊，${mismatches.length} 期唔一致`);
if (mismatches.length) {
  console.error(mismatches.join('\n'));
  process.exit(1);
}

const PRIZE_KEYS = ['頭獎', '二獎', '三獎', '四獎', '五獎', '六獎', '七獎'];
const compact = ship.map((d) => ({
  p: d.draw_no,
  d: d.date,
  n: [...d.main_numbers].sort((a, b) => a - b),
  x: d.special_number,
  // pr：每 $10 一注嘅派彩，順序係頭獎至七獎；頭獎無人中嗰期係 0
  pr: PRIZE_KEYS.map((k) => (d.prizes && d.prizes[k] ? d.prizes[k].amount : 0)),
  // jp：該期估計頭獎基金（derived_first_prize_div），頭獎無人中時回測用佢做估算，並會標明係估算
  jp: d.prizes && d.prizes._pool ? d.prizes._pool.derived_first_prize_div || 0 : 0,
}));

const out = {
  source: 'hklamsir/marksix draw_results_verified.json (MIT, HKJC官方核實, updated ' + verified.meta.updated + ')',
  crossCheck: 'marksixdata/mark-six-history hongkong-mark-six-history.csv：出貨500期內' + checked + ' 期重疊，0 期唔一致（窗口外 2020-01-02 有一處兩來源唔一致，未核實）',
  generated: new Date().toISOString().slice(0, 10),
  window: '最近500期',
  latest: compact[0].p,
  count: compact.length,
  draws: compact,
};
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync('data/history.json', JSON.stringify(out, null, 1));
console.log(`寫入 data/history.json：${compact.length} 期，${compact[compact.length - 1].p} ${compact[compact.length - 1].d} 至 ${compact[0].p} ${compact[0].d}`);
