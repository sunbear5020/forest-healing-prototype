/* 숲결 (Soopgyeol) — engine/ensemble.js
   앙상블 확률 예보(Phase 1, Open-Meteo/ECMWF IFS ENS 0.25°)의 계산·요약을 맡는 순수 함수 모음.
   · 생성 스크립트(scripts/fetch_env_ensemble.mjs)가 이 모듈로 data/env_today.json 의 ensemble 항목을 만든다.
   · 화면(app.js)은 같은 모듈로 카드 요약 문구·주간 추이를 그린다. 계산이 한 곳에만 있도록 한 것이다.
   · 점수(W)는 engine/demo-model.js 의 weatherScore 를 그대로 넘겨받아 쓴다(모델을 복제하지 않는다).

   브라우저: window.SoopEnsemble · Node: require('./engine/ensemble.js')
   ========================================================================= */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SoopEnsemble = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '0.1.0';

  /* 판정 기준(시연값). 화면과 문서가 같은 값을 인용하도록 여기 한 곳에 둔다. */
  var DEFAULTS = {
    hourStart: 10,          // 10~16시 KST(단기예보와 같은 창)
    hourEnd: 16,
    minHours: 4,            // 이 시간 수보다 적게 값이 있는 멤버·날은 버린다
    rainMm: 1.0,            // 10~16시 강수 합계가 이 값 이상이면 '비' 시나리오
    windMs: 8.0,            // 10~16시 최대 풍속이 이 값 이상이면 '강풍' 시나리오
    heatC: 30.0,            // 표고 보정 체감기온 상한(폭염)
    coldC: -5.0,            // 표고 보정 체감기온 하한(한파·결빙)
    comfortMinC: 15.0,      // 쾌적(온열) 구간
    comfortMaxC: 24.0,
    lapseRate: 0.65,        // ℃/100 m, demo-model 기본값과 같다
    suitScore: 60,          // 참고 표기용: W 표시점수 60 이상 비율(W 분포 요약에 함께 적는다)
    comfortScore: 75
  };

  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  function isNum(v) { return v != null && typeof v === 'number' && isFinite(v); }
  function round1(v) {
    if (v == null) return null;
    var r = Math.round(v * 10) / 10;
    return r === 0 ? 0 : r;   // -0 방지
  }
  function pct(v) { return v == null ? null : Math.round(clamp(v, 0, 1) * 100); }

  function config(opts) {
    var c = {};
    Object.keys(DEFAULTS).forEach(function (k) { c[k] = DEFAULTS[k]; });
    Object.keys(opts || {}).forEach(function (k) { if (opts[k] != null) c[k] = opts[k]; });
    return c;
  }

  /* ───────── 확률분포 요약 ───────── */
  /* percentile: 선형 보간(통계 패키지 기본형과 같은 정의). 값이 없으면 null. */
  function percentile(values, p) {
    var a = (values || []).filter(isNum).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    if (p <= 0) return a[0];
    if (p >= 1) return a[a.length - 1];
    var idx = (a.length - 1) * p;
    var lo = Math.floor(idx), hi = Math.ceil(idx);
    return a[lo] + (a[hi] - a[lo]) * (idx - lo);
  }

  function summarize(values) {
    var a = (values || []).filter(isNum);
    if (!a.length) return { n: 0, p10: null, p50: null, p90: null, mean: null };
    var sum = a.reduce(function (s, v) { return s + v; }, 0);
    return {
      n: a.length,
      p10: percentile(a, 0.1),
      p50: percentile(a, 0.5),
      p90: percentile(a, 0.9),
      mean: sum / a.length
    };
  }

  /* ───────── Open-Meteo 앙상블 응답 → 날짜별 멤버 값 ─────────
     hourly: {time:[...], temperature_2m:[...], temperature_2m_member01:[...], ...}
     멤버 이름은 기온 변수의 접미사로 정한다('' = member00). */
  function memberKeys(hourly, baseVar) {
    var keys = [];
    Object.keys(hourly || {}).forEach(function (k) {
      if (k === baseVar) keys.push({ suffix: '', key: k });
      else if (k.indexOf(baseVar + '_member') === 0) {
        var n = Number(k.slice((baseVar + '_member').length));
        keys.push({ suffix: k.slice(baseVar.length), key: k, n: isFinite(n) ? n : 999 });
      }
    });
    keys.sort(function (a, b) { return (a.n || 0) - (b.n || 0); });
    return keys;
  }

  function varKey(baseVar, suffix) {
    return suffix ? baseVar + suffix : baseVar;
  }

  /* 하루(10~16시) 멤버별 요약: 기온 평균, 습도 평균, 강수 합, 풍속 최대 */
  function dailyMembers(hourly, opts) {
    var cfg = config(opts);
    if (!hourly || !hourly.time) return [];
    var times = hourly.time;
    var temps = memberKeys(hourly, 'temperature_2m');
    var byDate = {};
    var order = [];
    for (var i = 0; i < times.length; i++) {
      var t = String(times[i]);
      var h = Number(t.slice(11, 13));
      if (!(h >= cfg.hourStart && h <= cfg.hourEnd)) continue;
      var d = t.slice(0, 10);
      if (!byDate[d]) { byDate[d] = { date: d, rows: [] }; order.push(d); }
      byDate[d].rows.push(i);
    }
    order.sort();
    return order.map(function (d) {
      var rows = byDate[d].rows;
      var members = temps.map(function (m, idx) {
        var tk = m.key, rk = varKey('relative_humidity_2m', m.suffix), pk = varKey('precipitation', m.suffix), wk = varKey('wind_speed_10m', m.suffix);
        var tv = [], rv = [], pv = [], wv = [];
        rows.forEach(function (i) {
          var a = hourly[tk] ? hourly[tk][i] : null;
          if (isNum(a)) tv.push(a);
          var b = hourly[rk] ? hourly[rk][i] : null;
          if (isNum(b)) rv.push(b);
          var c = hourly[pk] ? hourly[pk][i] : null;
          if (isNum(c)) pv.push(c);
          var e = hourly[wk] ? hourly[wk][i] : null;
          if (isNum(e)) wv.push(e);
        });
        if (tv.length < cfg.minHours) return null;
        return {
          member: idx,
          t: tv.reduce(function (s, v) { return s + v; }, 0) / tv.length,
          rh: rv.length ? rv.reduce(function (s, v) { return s + v; }, 0) / rv.length : null,
          p: pv.reduce(function (s, v) { return s + v; }, 0),
          w: wv.length ? Math.max.apply(null, wv) : null
        };
      }).filter(Boolean);
      return { date: d, members: members };
    });
  }

  /* ───────── 멤버별 W 점수 → 하루 확률 요약 ─────────
     weatherScore: demo-model 의 model.weatherScore(f, {env}) 를 그대로 넘긴다.
     dT: 격자 고도와 시설 고도의 차이를 기온감률로 보정한 값(℃). 시설 표고 미확보면 0. */
  function summarizeDay(weatherScore, forest, baseEnv, dayMembers, dT, opts) {
    var cfg = config(opts);
    var base = baseEnv || {};
    var scores = [], temps = [];
    var rain = 0, wind = 0, suit = 0, comfort = 0, n = 0;
    (dayMembers.members || []).forEach(function (m) {
      if (!isNum(m.t)) return;
      var temp = m.t + (isNum(dT) ? dT : 0);
      var env = {
        temp: temp,
        humidity: isNum(m.rh) ? m.rh : (isNum(base.humidity) ? base.humidity : 55),
        pm: base.pm || 'normal',
        rain: m.p >= cfg.rainMm,
        wind: isNum(m.w) ? m.w : 0
      };
      var s = weatherScore(forest, { env: env });
      scores.push(s.score);
      temps.push(temp);
      n++;
      if (env.rain) rain++;
      if (env.wind >= cfg.windMs) wind++;
      var adverse = env.rain || env.wind >= cfg.windMs || env.pm === 'bad' || temp >= cfg.heatC || temp <= cfg.coldC;
      if (!adverse) {
        suit++;
        if (temp >= cfg.comfortMinC && temp <= cfg.comfortMaxC) comfort++;
      }
    });
    var ts = summarize(temps), ws = summarize(scores);
    return {
      d: dayMembers.date,
      n: n,
      t: ts.n ? [round1(ts.p10), round1(ts.p50), round1(ts.p90)] : null,
      w: ws.n ? [Math.round(ws.p10), Math.round(ws.p50), Math.round(ws.p90)] : null,
      suit: n ? pct(suit / n) : null,
      comfort: n ? pct(comfort / n) : null,
      rain: n ? pct(rain / n) : null,
      wind: n ? pct(wind / n) : null
    };
  }

  /* 시설 목록 × 격자 앙상블 → 저장용 자료 구조
     cells: { cellKey: { lat, lng, elevation, hourly } }
     facilities: engine/facility-profile 이 만든 시설 배열 */
  function buildFacilityDays(facilities, cellOf, cells, weatherScore, baseEnv, opts) {
    var cfg = config(opts);
    var out = {};
    (facilities || []).forEach(function (f) {
      var key = cellOf(f);
      var cell = key != null ? cells[key] : null;
      if (!cell || !cell.hourly) return;
      var elev = f.elevation && f.elevation.base;
      var dT = 0;
      if (isNum(elev) && isNum(cell.elevation)) dT = -(elev - cell.elevation) * cfg.lapseRate / 100;
      var days = dailyMembers(cell.hourly, cfg).map(function (dm) {
        return summarizeDay(weatherScore, f, baseEnv, dm, dT, cfg);
      }).filter(function (d) { return d.n > 0; });
      if (days.length) out[f.id] = { cell: key, elevAdj: round1(dT), days: days };
    });
    return out;
  }

  /* ───────── 화면용 ───────── */
  function index(json) {
    if (!json || !json.facilities) return { meta: {}, byId: {}, count: 0 };
    return { meta: json._meta || {}, byId: json.facilities, count: Object.keys(json.facilities).length };
  }

  /* 시설의 특정 날짜(없으면 첫날) 요약 */
  function dayFor(ens, id, date) {
    if (!ens || !ens.byId || !ens.byId[id]) return null;
    var days = ens.byId[id].days || [];
    if (!days.length) return null;
    if (date) {
      for (var i = 0; i < days.length; i++) if (days[i].d === date) return days[i];
    }
    return days[0];
  }

  function weekFor(ens, id) {
    if (!ens || !ens.byId || !ens.byId[id]) return [];
    return (ens.byId[id].days || []).slice(0, 7);
  }

  function mmdd(d) { return d ? String(d).slice(5) : ''; }

  /* 한국 날짜(YYYY-MM-DD). 브라우저 시간대와 무관하게 KST 기준으로 앙상블 날짜를 고른다. */
  function todayKST(now) {
    var d = now ? new Date(now) : new Date();
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    } catch (e) {
      var k = new Date(d.getTime() + 9 * 3600e3);
      return k.toISOString().slice(0, 10);
    }
  }

  /* 구간 표기: P10과 P90이 같으면 한 값으로 접는다(예: 44~44 → 44) */
  function bandText(v, unit, digits) {
    if (!v || v.length < 3) return '—';
    var d = digits == null ? 0 : digits;
    var p = Math.pow(10, d);
    var f = function (x) { return Math.round(x * p) / p; };
    var a = f(v[0]), c = f(v[2]);
    return (a === c ? String(a) : a + '~' + c) + (unit || '');
  }

  function rangeText(t) {
    if (!t) return '—';
    return bandText(t, '℃', 1);
  }

  /* 주간 적합 확률 미니 막대(SVG). 값은 0~100(%)
     80% 이상은 주무색, 50~79%는 연한 청, 50% 미만은 강조색(주의)으로 구분한다. */
  function sparklineHTML(days, opts) {
    opts = opts || {};
    var w = opts.width || 84, h = opts.height || 22, gap = 2;
    var list = (days || []).filter(function (d) { return d && d.suit != null; });
    if (!list.length) return '';
    var bw = (w - gap * (list.length - 1)) / list.length;
    var bars = list.map(function (d, i) {
      var bh = Math.max(2, Math.round((h - 1) * clamp(d.suit, 0, 100) / 100));
      var x = (bw + gap) * i;
      var y = h - bh;
      var tone = i === 0 ? ' now' : (d.suit < 50 ? ' low' : d.suit < 80 ? ' mid' : '');
      return '<rect x="' + x.toFixed(1) + '" y="' + y + '" width="' + bw.toFixed(1) + '" height="' + bh +
        '" rx="1" class="ens-bar' + tone + '"><title>' + mmdd(d.d) + ' 적합 ' + d.suit + '%</title></rect>';
    }).join('');
    var label = list.map(function (d) { return mmdd(d.d) + ' ' + d.suit + '%'; }).join(', ');
    return '<svg class="ens-spark" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h +
      '" role="img" aria-label="7일 적합 확률: ' + label + '">' + bars + '</svg>';
  }

  /* 카드 한 줄: '적합 84% · 기온 -2~3℃ · 강수 12%' */
  function cardText(day) {
    if (!day) return null;
    return {
      suit: day.suit,
      t: day.t,
      rain: day.rain,
      wind: day.wind,
      w: day.w,
      text: '적합 ' + (day.suit == null ? '—' : day.suit + '%') +
        ' · 기온 ' + rangeText(day.t) +
        ' · 강수 ' + (day.rain == null ? '—' : day.rain + '%')
    };
  }

  function metaLine(meta) {
    if (!meta || !meta.members) return '';
    var gen = meta.generated_at ? String(meta.generated_at).slice(0, 16).replace('T', ' ') : '';
    return (meta.model_label || meta.model || '앙상블') + ' ' + meta.members + '멤버 · ' + (meta.grid || '0.25°') +
      (gen ? ' · ' + gen + ' KST' : '');
  }

  /* 상세 표에 쓰는 7일 행 */
  function weekTable(ens, id) {
    return weekFor(ens, id).map(function (d) {
      return {
        date: d.d,
        t: d.t, w: d.w, suit: d.suit, comfort: d.comfort, rain: d.rain, wind: d.wind, n: d.n
      };
    });
  }

  return {
    VERSION: VERSION,
    DEFAULTS: DEFAULTS,
    config: config,
    percentile: percentile,
    summarize: summarize,
    memberKeys: memberKeys,
    dailyMembers: dailyMembers,
    summarizeDay: summarizeDay,
    buildFacilityDays: buildFacilityDays,
    index: index,
    dayFor: dayFor,
    weekFor: weekFor,
    weekTable: weekTable,
    rangeText: rangeText,
    bandText: bandText,
    todayKST: todayKST,
    sparklineHTML: sparklineHTML,
    cardText: cardText,
    metaLine: metaLine,
    mmdd: mmdd
  };
}));
