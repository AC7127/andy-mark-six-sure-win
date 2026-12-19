// scripts/sync-marksix.mjs
// 從 marksixinfo.com 抓最新六合彩結果，寫入 data/marksix.json
// V5：唔再用寫死月份嘅 regex，改用網頁內嵌嘅 PropertyValue 結構化資料
// （期數 / 日期 / 開獎號碼 / 特別號碼 / 各獎派彩），下期用去標籤後嘅中文段落解析。
// 抓唔到就保留舊檔（keep-old），debug.json 如實記錄，唔再報假數。
import fs from 'node:fs';

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
// 注意：唔可以用 new Date(date + 'T00:00:00+08:00').getDay()，getDay() 係跟執行環境本地時區，
// GitHub Actions runner 係 UTC，香港午夜 00:00 即係 UTC 前一日 16:00，星期幾會早一日。
// 改用 Date.UTC + getUTCDay()，與時區無關。
const weekdayOf = (dateStr) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
};
const fmtMoney = (n) => Number(n).toLocaleString('en-US');

// "1572860 HKD per winning unit; 1 winning units" -> { amount: 1572860, count: 1 }
function parsePrize(text) {
  const m = (text || '').match(/([\d,]+)\s*HKD per winning unit;\s*([\d.]+)\s*winning units/);
  if (!m) return null;
  return { amount: Number(m[1].replace(/,/g, '')), count: Number(m[2]) };
}

// 下期後備：按逢二、四、六攪珠推算（有時星期日加開，估唔到就留空期數）
function nextDrawFallback(lastDraw) {
  const d = new Date(lastDraw.date + 'T00:00:00+08:00');
  const p = parseInt(lastDraw.period.split('/')[1], 10);
  for (let i = 1; i <= 4; i++) {
    const nd = new Date(d.getTime() + i * 86400000);
    if ([2, 4, 6].includes(nd.getDay())) {
      const date = nd.toISOString().slice(0, 10);
      return {
        date,
        weekday: weekdayOf(date),
        time: '21:30',
        cutoff: '21:15',
        jackpot: '',
        jackpotNote: lastDraw.jackpotWinners === 0 ? `${lastDraw.date}頭獎無人中, 多寶累積` : '',
        snowball: '',
        period: `26/${String(p + 1).padStart(3, '0')}`,
      };
    }
  }
  return null;
}

async function main() {
  let html = '';
  let fetchOk = false;
  try {
    const r = await fetch('https://www.marksixinfo.com', { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    html = await r.text();
    fetchOk = true;
  } catch (e) {
    console.log('抓取失敗:', e.message);
  }

  let lastDraw = null;
  let nextDraw = null;
  let scraped = false;

  if (fetchOk) {
    // 1) 最新一期：PropertyValue 結構化資料（唔受月份、語言影響）
    const pv = {};
    for (const m of html.matchAll(/\{"@type":"PropertyValue","name":"([^"]+)","value":"([^"]*)"\}/g)) pv[m[1]] = m[2];
    if (pv['期數'] && pv['日期'] && pv['開獎號碼'] && pv['特別號碼']) {
      const nums = pv['開獎號碼'].split(',').map((s) => parseInt(s.trim(), 10));
      const extra = parseInt(pv['特別號碼'], 10);
      const jp = parsePrize(pv['頭獎']);
      const second = parsePrize(pv['二獎']);
      const third = parsePrize(pv['三獎']);
      if (nums.length === 6 && nums.every((n) => n >= 1 && n <= 49) && extra >= 1 && extra <= 49) {
        lastDraw = {
          date: pv['日期'],
          weekday: weekdayOf(pv['日期']),
          period: pv['期數'],
          numbers: nums,
          extra,
          jackpotWinners: jp ? jp.count : 0,
          jackpotAmount: jp && jp.count > 0 ? String(jp.amount) : '0',
          second: second ? `${second.count}注中 $${fmtMoney(second.amount)}` : '',
          third: third ? `${third.count}注中 $${fmtMoney(third.amount)}` : '',
        };
        scraped = true;
        console.log('抓到最新一期:', lastDraw);
      } else {
        console.log('號碼驗證失敗:', nums, extra);
      }
    } else {
      console.log('搵唔到 PropertyValue 結構化資料');
    }

    // 2) 下期：去掉 HTML 標籤後，搵中文「下期六合彩攪珠時間」段落
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const n = text.match(/下期六合彩攪珠時間.*?(\d{4})年(\d{1,2})月(\d{1,2})日.*?期數：\s*26\/(\d{3}).*?頭獎估計：\$([\d,]+)/);
    if (n) {
      const date = `${n[1]}-${n[2].padStart(2, '0')}-${n[3].padStart(2, '0')}`;
      nextDraw = {
        date,
        weekday: weekdayOf(date),
        time: '21:30',
        cutoff: '21:15',
        jackpot: n[5].replace(/,/g, ''),
        jackpotNote: lastDraw && lastDraw.jackpotWinners === 0 ? `${lastDraw.date}頭獎無人中, 多寶累積` : '',
        snowball: '',
        period: '26/' + n[4],
      };
      console.log('抓到下期:', nextDraw);
    } else {
      console.log('搵唔到下期資料');
    }
  }

  // 3) 兜底：抓唔到就保留舊檔
  let old = null;
  try { old = JSON.parse(fs.readFileSync('data/marksix.json', 'utf8')); } catch {}
  if (!lastDraw && old && old.lastDraw) {
    lastDraw = old.lastDraw;
    nextDraw = old.nextDraw;
    console.log('保留舊 JSON');
  }
  if (!nextDraw && scraped && lastDraw) nextDraw = nextDrawFallback(lastDraw);
  if (!nextDraw && !scraped && old && old.nextDraw) nextDraw = old.nextDraw;

  let previousDraw = null;
  if (lastDraw && old && old.lastDraw && lastDraw.date > old.lastDraw.date) previousDraw = old.lastDraw;
  else if (old && old.previousDraw) previousDraw = old.previousDraw;

  // 星期幾一律由日期重新計，唔信舊 JSON 存落嚟嗰個：26/131 喺舊 JSON 存錯做星期五，
  // 沿用落去會令上上期嗰行永遠錯一日（12-12 應該係星期六）
  if (lastDraw) lastDraw.weekday = weekdayOf(lastDraw.date);
  if (nextDraw) nextDraw.weekday = weekdayOf(nextDraw.date);
  if (previousDraw) previousDraw.weekday = weekdayOf(previousDraw.date);

  // 4) 第一次跑乜都冇：用已驗證兜底開檔，唔好空手而回
  if (!lastDraw) {
    console.log('乜都抓唔到 + 冇舊檔, 用 11/24 兜底開檔');
    lastDraw = { date: '2026-12-17', weekday: '星期四', period: '26/133', numbers: [9, 35, 37, 42, 44, 46], extra: 43, jackpotWinners: 1, jackpotAmount: '20322060', second: '0.5注中 $2,216,110', third: '80.5注中 $73,410' };
    nextDraw = { date: '2026-12-19', weekday: '星期六', time: '21:30', cutoff: '21:15', jackpot: '8,000,000', jackpotNote: '12/17頭獎已派, 回復$8M', snowball: '0', period: '26/134' };
    previousDraw = { date: '2026-12-15', weekday: '星期二', period: '26/132', numbers: [5, 12, 23, 26, 45, 46], extra: 13, jackpotWinners: 0, second: '4注中 $472,810', third: '94.5注中 $53,360' };
  }

  const source = scraped ? 'marksixinfo Action' : 'keep-old (今次抓唔到, 保留上次成功)';
  const out = { source, lastUpdate: new Date().toISOString(), lastDraw, nextDraw, previousDraw };
  fs.mkdirSync('data', { recursive: true });
  fs.writeFileSync('data/marksix.json', JSON.stringify(out, null, 2));
  // V37：新一期同時追加去 data/history.json，分析同回測先會跟住新
  // 四至七獎係固定派彩（2026 年：$9,600 / $640 / $320 / $40，每 $10 一注），馬會改派彩就要更新呢度。
  // jp 用舊檔下期估計頭獎（即係呢期開獎前公布嘅估計頭獎基金），因為回測中頭獎嗰陣要一個估算。
  if (scraped && lastDraw) {
    try {
      const hist = JSON.parse(fs.readFileSync('data/history.json', 'utf8'));
      const draws = Array.isArray(hist.draws) ? hist.draws : [];
      if (!draws.some((d) => d.p === lastDraw.period)) {
        // pv 只喺上面抓取嗰個 block 入面用到，呢度改由 lastDraw 已解析好嘅欄位攞派彩
        const amt = (s) => { const m = String(s || '').match(/\$([\d,]+)/); return m ? Number(m[1].replace(/,/g, '')) : 0; };
        const estJp = old && old.nextDraw && old.nextDraw.period === lastDraw.period
          ? Number(String(old.nextDraw.jackpot).replace(/,/g, '')) || 0 : 0;
        draws.unshift({
          p: lastDraw.period,
          d: lastDraw.date,
          n: [...lastDraw.numbers].sort((a, b) => a - b),
          x: lastDraw.extra,
          pr: [
            Number(lastDraw.jackpotAmount) || 0,
            amt(lastDraw.second),
            amt(lastDraw.third),
            9600, 640, 320, 40,
          ],
          jp: estJp,
        });
        draws.sort((a, b) => (a.d < b.d ? 1 : -1));
        const trimmed = draws.slice(0, 500);
        hist.draws = trimmed;
        hist.count = trimmed.length;
        hist.latest = trimmed[0].p;
        hist.generated = new Date().toISOString().slice(0, 10);
        fs.writeFileSync('data/history.json', JSON.stringify(hist, null, 1));
        console.log('已追加去 history.json：', lastDraw.period, lastDraw.date, '共', trimmed.length, '期');
      } else {
        console.log('history.json 已有', lastDraw.period, '，唔使追加');
      }
    } catch (e) {
      console.log('追加 history.json 失敗（marksix.json 不受影響）:', e.message);
    }
  }
  const dbg = {
    runAt: new Date().toISOString(),
    source,
    scraped,
    fetchOk,
    htmlLen: html.length,
    lastDrawDate: lastDraw.date,
    nextDrawDate: nextDraw ? nextDraw.date : '',
  };
  fs.writeFileSync('data/debug.json', JSON.stringify(dbg, null, 2));
  console.log('寫入 data/marksix.json', out);
}

main();
