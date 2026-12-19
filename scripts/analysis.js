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
    mulberry32: mulberry32,
    seedFromString: seedFromString,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MarksixAnalysis = api;
})(typeof window !== 'undefined' ? window : globalThis);
