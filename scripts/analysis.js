// scripts/analysis.js — 六合彩分析純函數（瀏覽器 + Node 共用）
// 全部統計都由 data/history.json 傳入嘅真實開獎紀錄計出嚟，唔寫死數字。
// 重要前提：每期獨立隨機，每注 6 個號碼中頭獎嘅機率都係 1 / 13,983,816。
// 呢度嘅「熱門」「遺漏」「評分」只係描述歷史，唔會提高中獎機率；
// 回測嘅作用係用真數驗證策略係咪好過隨機，唔係證明佢預測到未來。
(function (root) {
  'use strict';

  var TOTAL_COMBOS = 13983816; // C(49,6)

  function comb(n, k) {
    if (k < 0 || k > n) return 0;
    if (k > n - k) k = n - k;
    var r = 1;
    for (var i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
    return r;
  }

  // 理論機率：1 注中 k 個正選號碼（唔計特別號）
  // P(k) = C(6,k) * C(43,6-k) / C(49,6)
  function theoreticalHit(k) {
    return (comb(6, k) * comb(43, 6 - k)) / TOTAL_COMBOS;
  }

  // 可重現嘅隨機數（回測用固定種子，同一份歷史跑出嚟永遠一樣）
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seedFromString(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  function shuffled(arr, rng) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function range1to49() {
    var a = [];
    for (var i = 1; i <= 49; i++) a.push(i);
    return a;
  }

  // ---- 統計：draws 係最新排先（newest first），每項 {p, d, n:[6], x, pr:[7], jp} ----
  function windowDraws(draws, n) { return draws.slice(0, n); }

  // 每個號碼喺過去 window 期出現咗幾多次；expected = window*6/49
  function frequency(draws, windowN) {
    var w = windowDraws(draws, windowN || 100);
    var count = {};
    for (var n = 1; n <= 49; n++) count[n] = 0;
    w.forEach(function (d) { d.n.forEach(function (num) { count[num]++; }); });
    var list = range1to49().map(function (num) { return { n: num, count: count[num] }; });
    list.sort(function (a, b) { return b.count - a.count || a.n - b.n; });
    return { window: w.length, expected: (w.length * 6) / 49, list: list };
  }

  // 遺漏：由最新一期起計，幾多期冇出過（0 = 最新一期有出）
  function omission(draws) {
    var seen = {};
    draws.forEach(function (d, idx) {
      d.n.forEach(function (num) { if (seen[num] === undefined) seen[num] = idx; });
    });
    var list = range1to49().map(function (num) {
      return { n: num, miss: seen[num] === undefined ? draws.length : seen[num] };
    });
    list.sort(function (a, b) { return b.miss - a.miss || a.n - b.n; });
    return { list: list };
  }

  function zoneOddEven(draws, windowN) {
    var w = windowDraws(draws, windowN || 100);
    var zones = [0, 0, 0, 0, 0]; // 1-9, 10-19, 20-29, 30-39, 40-49
    var oddSplit = {}; // 奇數個數 -> 期數
    var consec = 0;
    w.forEach(function (d) {
      var odd = 0;
      d.n.forEach(function (num) {
        zones[Math.min(4, Math.floor((num - 1) / 10))]++;
        if (num % 2 === 1) odd++;
      });
      oddSplit[odd] = (oddSplit[odd] || 0) + 1;
      var s = d.n.slice().sort(function (a, b) { return a - b; });
      for (var i = 1; i < s.length; i++) if (s[i] === s[i - 1] + 1) { consec++; break; }
    });
    return {
      window: w.length,
      zoneAvg: zones.map(function (z) { return z / w.length; }),
      oddSplit: oddSplit,
      consecPct: consec / w.length,
    };
  }

  function sumStats(draws, windowN) {
    var w = windowDraws(draws, windowN || 100);
    var sums = w.map(function (d) { return d.n.reduce(function (a, b) { return a + b; }, 0); });
    var inRange = sums.filter(function (s) { return s >= 120 && s <= 180; }).length;
    var mean = sums.reduce(function (a, b) { return a + b; }, 0) / sums.length;
    var tails = {};
    sums.forEach(function (s) { var t = s % 10; tails[t] = (tails[t] || 0) + 1; });
    var tailList = Object.keys(tails).map(function (t) { return { tail: Number(t), count: tails[t] }; });
    tailList.sort(function (a, b) { return b.count - a.count || a.tail - b.tail; });
    var last = w[0] ? w[0].n.reduce(function (a, b) { return a + b; }, 0) : 0;
    return { window: w.length, mean: mean, inRangePct: inRange / sums.length, tailList: tailList, lastSum: last };
  }

  // 伴侶：過去 window 期，同出次數最多嘅號碼對
  function companions(draws, windowN) {
    var w = windowDraws(draws, windowN || 100);
    var pairCount = {};
    w.forEach(function (d) {
      for (var i = 0; i < d.n.length; i++) for (var j = i + 1; j < d.n.length; j++) {
        var k = d.n[i] + '-' + d.n[j];
        pairCount[k] = (pairCount[k] || 0) + 1;
      }
    });
    var list = Object.keys(pairCount).map(function (k) {
      var p = k.split('-').map(Number);
      return { a: p[0], b: p[1], count: pairCount[k], rate: pairCount[k] / w.length };
    });
    list.sort(function (x, y) { return y.count - x.count || x.a - y.a || x.b - y.b; });
    return { window: w.length, top: list.slice(0, 5) };
  }

  // 綜合評分（描述性，唔係預測）：5*(次數/最高次數) + 5*(min(遺漏,20)/20)，0-10 分
  function combinedScores(draws, windowN) {
    var f = frequency(draws, windowN || 100);
    var o = omission(draws);
    var maxCount = f.list[0].count;
    var missByNum = {};
    o.list.forEach(function (r) { missByNum[r.n] = r.miss; });
    var list = f.list.map(function (r) {
      var score = 5 * (r.count / maxCount) + 5 * (Math.min(missByNum[r.n], 20) / 20);
      return { n: r.n, count: r.count, miss: missByNum[r.n], score: Math.round(score * 10) / 10 };
    });
    list.sort(function (a, b) { return b.score - a.score || a.n - b.n; });
    return { window: f.window, list: list };
  }

  // ---- 揀號策略：全部回傳已排序嘅 6 個號碼 + 特別號 ----
  function byScoreOrder(draws, windowN, rng) {
    var s = combinedScores(draws, windowN || 100).list;
    // 加入少少隨機擾動（±0.5 分）再排序：分數高嘅仍然優先，但同分 / 接近嘅號碼次序會變，
    // 等同一策略連續生成幾注嗰陣唔會得出 4 注一模一樣嘅組合。回測用固定種子，所以結果仍然可重現。
    var jittered = s.map(function (c) {
      return { n: c.n, count: c.count, miss: c.miss, score: c.score, order: c.score + ((rng || Math.random)() - 0.5) };
    });
    jittered.sort(function (a, b) { return b.order - a.order; });
    return jittered;
  }

  function pickNumbers(cands, count) {
    return cands.slice(0, count).map(function (c) { return c.n; }).sort(function (a, b) { return a - b; });
  }

  function extraFor(pick, scored) {
    for (var i = 0; i < scored.length; i++) {
      if (pick.indexOf(scored[i].n) === -1) return scored[i].n;
    }
    return 0;
  }

  function pickByStrategy(strategy, draws, seed) {
    var rng = mulberry32(typeof seed === 'number' ? seed : seedFromString(String(seed || 'default')));
    var f = frequency(draws, 100);
    var o = omission(draws);
    var scored = byScoreOrder(draws, 100, rng);
    var pick;
    if (strategy === 'hot') {
      // 頭 12 個熱門入面隨機抽 6 個，唔係每次都出同一注
      pick = shuffled(f.list.slice(0, 12).map(function (r) { return r.n; }), rng).slice(0, 6).sort(function (a, b) { return a - b; });
    } else if (strategy === 'cold') {
      // 遺漏最久 3 個 + 出現最少 3 個（去重後補分數高嘅）
      var cold = o.list.slice(0, 3).map(function (r) { return r.n; });
      var lowFreq = f.list.slice().reverse().slice(0, 3).map(function (r) { return r.n; });
      var set = {};
      cold.concat(lowFreq).forEach(function (n) { set[n] = 1; });
      var merged = Object.keys(set).map(Number);
      var i = 0;
      while (merged.length < 8) { var n = scored[i++].n; if (set[n] === undefined) { merged.push(n); set[n] = 1; } }
      pick = shuffled(merged, rng).slice(0, 6).sort(function (a, b) { return a - b; });
    } else if (strategy === 'balanced') {
      // 每區取評分最高 1 個（5 個），再補 1 個令奇偶成 3:3
      pick = [];
      for (var z = 0; z < 5; z++) {
        var lo = z * 10 + 1, hi = Math.min(49, z * 10 + 10);
        var best = scored.filter(function (c) { return c.n >= lo && c.n <= hi; })[0];
        if (best) pick.push(best.n);
      }
      var odd = pick.filter(function (n) { return n % 2 === 1; }).length;
      var wantOdd = odd < 3;
      for (var k = 0; k < scored.length && pick.length < 6; k++) {
        var cand = scored[k].n;
        if (pick.indexOf(cand) === -1 && (cand % 2 === 1) === wantOdd) pick.push(cand);
      }
      pick.sort(function (a, b) { return a - b; });
    } else if (strategy === 'sum') {
      // 隨機抽樣，和值 130-175、奇偶 3:3，最多試 500 次
      pick = null;
      for (var t = 0; t < 500; t++) {
        var trial = shuffled(range1to49(), rng).slice(0, 6).sort(function (a, b) { return a - b; });
        var s = trial.reduce(function (a, b) { return a + b; }, 0);
        var od = trial.filter(function (n) { return n % 2 === 1; }).length;
        if (s >= 130 && s <= 175 && od === 3) { pick = trial; break; }
      }
      if (!pick) pick = shuffled(range1to49(), rng).slice(0, 6).sort(function (a, b) { return a - b; });
    } else if (strategy === 'pair') {
      var topPair = companions(draws, 100).top[0];
      pick = [topPair.a, topPair.b];
      for (var m = 0; m < scored.length && pick.length < 6; m++) {
        if (pick.indexOf(scored[m].n) === -1) pick.push(scored[m].n);
      }
      pick.sort(function (a, b) { return a - b; });
    } else if (strategy === 'random') {
      pick = shuffled(range1to49(), rng).slice(0, 6).sort(function (a, b) { return a - b; });
      return { n: pick, x: shuffled(range1to49().filter(function (n) { return pick.indexOf(n) === -1; }), rng)[0], strategy: strategy };
    } else { // combined：2 熱門 + 1 遺漏最久 + 3 評分高，奇偶盡量 3:3
      var hot2 = f.list.slice(0, 2).map(function (r) { return r.n; });
      var cold1 = o.list[0].n;
      var base = {};
      hot2.concat([cold1]).forEach(function (n) { base[n] = 1; });
      var merged2 = hot2.concat([cold1]);
      for (var q = 0; q < scored.length && merged2.length < 6; q++) {
        if (base[scored[q].n] === undefined) { merged2.push(scored[q].n); base[scored[q].n] = 1; }
      }
      pick = merged2.sort(function (a, b) { return a - b; });
    }
    return { n: pick, x: extraFor(pick, scored), strategy: strategy };
  }

  // ---- 派彩判定：div 1-7，0 = 未中 ----
  function divisionOf(pick, draw) {
    var hits = pick.n.filter(function (n) { return draw.n.indexOf(n) !== -1; }).length;
    var extraHit = pick.x === draw.x;
    if (hits === 6) return 1;
    if (hits === 5 && extraHit) return 2;
    if (hits === 5) return 3;
    if (hits === 4 && extraHit) return 4;
    if (hits === 4) return 5;
    if (hits === 3 && extraHit) return 6;
    if (hits === 3) return 7;
    return 0;
  }

  function prizeFor(div, draw) {
    if (!div) return { amount: 0, estimated: false };
    if (div === 1) {
      if (draw.pr[0] > 0) return { amount: draw.pr[0], estimated: false };
      return { amount: draw.jp || 0, estimated: true }; // 該期實際無人中頭獎，用估計頭獎基金做估算
    }
    return { amount: draw.pr[div - 1] || 0, estimated: false };
  }

  // ---- 真回測：目標係最近 100 期，每期只用之前 100 期去揀號（唔偷睇未來） ----
  function backtest(history, strategy) {
    strategy = strategy || 'combined';
    var targets = history.slice(0, 100);
    var result = {
      strategy: strategy, targets: targets.length, costPerDraw: 10,
      cost: targets.length * 10,
      strategyAgg: { hits: {}, won: 0, headEstimated: 0 },
      randomAgg: { hits: {}, won: 0, headEstimated: 0 },
    };
    function agg(a, div, prize) {
      a.hits[div] = (a.hits[div] || 0) + 1;
      a.won += prize.amount;
      if (div === 1 && prize.estimated) a.headEstimated++;
    }
    targets.forEach(function (target, idx) {
      var prior = history.slice(idx + 1, idx + 101); // 該期之前 100 期
      if (prior.length < 100) return;
      var sPick = pickByStrategy(strategy, prior, seedFromString(target.p + ':s'));
      var rPick = pickByStrategy('random', prior, seedFromString(target.p + ':r'));
      var sDiv = divisionOf(sPick, target);
      var rDiv = divisionOf(rPick, target);
      agg(result.strategyAgg, sDiv, prizeFor(sDiv, target));
      agg(result.randomAgg, rDiv, prizeFor(rDiv, target));
    });
    result.strategyAgg.roi = (result.strategyAgg.won - result.cost) / result.cost;
    result.randomAgg.roi = (result.randomAgg.won - result.cost) / result.cost;
    result.expectedHits100 = {};
    for (var k = 0; k <= 6; k++) result.expectedHits100[k] = theoreticalHit(k) * 100;
    return result;
  }

  // ---- 真模擬：隨機開獎 vs 隨機揀號，計中 k 個正選嘅次數 ----
  function simulate(trials, seed) {
    var rng = mulberry32(typeof seed === 'number' ? seed : 1234567);
    var counts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    function draw6() {
      var s = {};
      var out = [];
      while (out.length < 6) {
        var n = 1 + Math.floor(rng() * 49);
        if (!s[n]) { s[n] = 1; out.push(n); }
      }
      return out;
    }
    for (var i = 0; i < trials; i++) {
      var draw = draw6();
      var pick = draw6();
      var hits = pick.filter(function (n) { return draw.indexOf(n) !== -1; }).length;
      counts[hits]++;
    }
    var rates = {};
    for (var k = 0; k <= 6; k++) rates[k] = counts[k] / trials;
    var theory = {};
    for (var k2 = 0; k2 <= 6; k2++) theory[k2] = theoreticalHit(k2);
    return { trials: trials, counts: counts, rates: rates, theory: theory };
  }

  // ---- 資金分配：單式每注 $10；複式 7 碼 $70（7 注）、8 碼 $280（28 注）、9 碼 $840、10 碼 $2,100 ----
  // 規則（寫明，唔係最優解，分配唔會改變中獎機率）：六成預算買單式分散覆蓋，
  // 四成買複式 7 碼；餘額再補單式；剩低唔夠 $10 嘅留返下期。
  function fundPlan(budget) {
    budget = Math.floor(Number(budget) || 0);
    if (budget < 10) return { ok: false, budget: budget, message: '最少 $10 先買到一注單式。' };
    var single = Math.floor(budget * 0.6 / 10);
    var multi7 = Math.floor(budget * 0.4 / 70);
    var spent = single * 10 + multi7 * 70;
    var extra = Math.floor((budget - spent) / 10);
    single += extra;
    spent += extra * 10;
    return {
      ok: true, budget: budget,
      single: single, singleCost: single * 10,
      multi7: multi7, multi7Cost: multi7 * 70,
      combos: single + multi7 * 7, // 複式 7 碼每組 = 7 注
      spent: spent, leftover: budget - spent,
    };
  }

  // ---- 分獎風險（啟發式，唔係預測）：估計呢注如果中獎，有幾大機會撞號要同人分獎 ----
  // 常見嘅「多人揀」組合：生日號（1-31）、幸運 7/8、連號、等差直線、同行同列、
  // 全奇全偶、照抄舊獎號、熱門號偏多。分數 0-100，越高代表越多人可能揀同一注。
  function splitRisk(pick, draws) {
    var nums = pick.slice().sort(function (a, b) { return a - b; });
    var score = 0;
    var reasons = [];
    var i, j, k;
    // 生日號碼 1-31
    var bday = nums.filter(function (n) { return n <= 31; }).length;
    if (bday >= 4) { score += bday * 6; reasons.push(bday + ' 個號碼 ≤31（生日號碼，好多人用生日揀號）'); }
    // 幸運號 7 / 8
    if (nums.indexOf(7) !== -1) { score += 6; reasons.push('包含 7（幸運號）'); }
    if (nums.indexOf(8) !== -1) { score += 6; reasons.push('包含 8（幸運號）'); }
    // 連號
    var consecPairs = 0;
    for (i = 1; i < nums.length; i++) if (nums[i] === nums[i - 1] + 1) consecPairs++;
    if (consecPairs > 0) { score += consecPairs * 8; reasons.push('有 ' + consecPairs + ' 對連號'); }
    // 等差：其中 4 個或以上成等差數列（直線圖案）
    var apLen = 0;
    for (i = 0; i < nums.length; i++) for (j = i + 1; j < nums.length; j++) {
      var d = nums[j] - nums[i];
      if (d === 0) continue;
      var len = 2, next = nums[j] + d;
      while (nums.indexOf(next) !== -1) { len++; next += d; }
      if (len > apLen) apLen = len;
    }
    if (apLen >= 4) { score += 15; reasons.push('其中 ' + apLen + ' 個成等差數列（直線圖案，好多人揀）'); }
    // 同行（每 7 個一組）/ 同列（n 除 7 餘數相同）
    var rowCount = {}, colCount = {};
    nums.forEach(function (n) {
      var r = Math.floor((n - 1) / 7);
      var c = n % 7;
      rowCount[r] = (rowCount[r] || 0) + 1;
      colCount[c] = (colCount[c] || 0) + 1;
    });
    var maxRow = 0, maxCol = 0;
    Object.keys(rowCount).forEach(function (r) { if (rowCount[r] > maxRow) maxRow = rowCount[r]; });
    Object.keys(colCount).forEach(function (c) { if (colCount[c] > maxCol) maxCol = colCount[c]; });
    if (maxRow >= 4) { score += 12; reasons.push(maxRow + ' 個號碼喺同一行（彩票格直線，好多人揀）'); }
    if (maxCol >= 4) { score += 12; reasons.push(maxCol + ' 個號碼喺同一列（彩票格直線，好多人揀）'); }
    // 全奇 / 全偶
    var odd = nums.filter(function (n) { return n % 2 === 1; }).length;
    if (odd === 0 || odd === 6) { score += 10; reasons.push(odd === 6 ? '6 個全部奇數' : '6 個全部偶數'); }
    // 照抄舊獎號：同過去任何一期完全一樣
    if (draws) {
      for (i = 0; i < draws.length; i++) {
        var dn = draws[i].n.slice().sort(function (a, b) { return a - b; });
        var same = true;
        for (k = 0; k < 6; k++) if (dn[k] !== nums[k]) { same = false; break; }
        if (same) { score += 25; reasons.push('同 ' + draws[i].p + ' 期開獎組合完全一樣（有人會照抄舊獎號）'); break; }
      }
      // 熱門程度：過去 100 期 6 個號碼總出現次數，高過平均先計
      var f = frequency(draws, 100);
      var freqByNum = {};
      f.list.forEach(function (r) { freqByNum[r.n] = r.count; });
      var sum = 0;
      nums.forEach(function (n) { sum += freqByNum[n] || 0; });
      var expected = 6 * f.expected;
      if (sum > expected + 12) {
        score += Math.min(10, Math.round(sum - expected - 12));
        reasons.push('6 個號碼過去 100 期共出 ' + sum + ' 次，高過平均 ' + expected.toFixed(0) + ' 次（熱門號偏多）');
      }
    }
    if (score > 100) score = 100;
    var band = score < 35 ? '低' : score < 65 ? '中' : '高';
    if (!reasons.length) reasons.push('冇明顯多人揀嘅特徵');
    return { score: score, band: band, reasons: reasons };
  }

  var api = {
    TOTAL_COMBOS: TOTAL_COMBOS,
    theoreticalHit: theoreticalHit,
    frequency: frequency,
    omission: omission,
    zoneOddEven: zoneOddEven,
    sumStats: sumStats,
    companions: companions,
    combinedScores: combinedScores,
    pickByStrategy: pickByStrategy,
    divisionOf: divisionOf,
    prizeFor: prizeFor,
    backtest: backtest,
    simulate: simulate,
    fundPlan: fundPlan,
    splitRisk: splitRisk,
    mulberry32: mulberry32,
    seedFromString: seedFromString,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MarksixAnalysis = api;
})(typeof window !== 'undefined' ? window : globalThis);
