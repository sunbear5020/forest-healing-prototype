/* 숲결 (Soopgyeol) — engine/demo-model.js
   4축(W 기상적합도 · R 지역환경 · S 임상도 · P 목적 적합도) 가중합 시연 엔진.
   화면(app.js)과 시험(tests/demo-model.test.mjs)이 같은 계산을 쓰도록 순수 함수로 분리했다.
   모든 계수는 문헌·모형 근거 전의 '시연값'이다.

   브라우저: window.SoopDemo · Node: require('./engine/demo-model.js')
   ========================================================================= */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SoopDemo = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '0.3.0-demo';

  /* ───────── 축 정의와 기본 가중치 ───────── */
  var AXES = [
    { key: 'weather', letter: 'W', label: '기상적합도', short: '기상', formula: 'W', color: '#2B6A8E' },
    { key: 'region', letter: 'R', label: '지역환경', short: '지역', formula: 'R', color: '#4E6E85' },
    { key: 'stand', letter: 'S', label: '임상도 매칭', short: '임상', formula: 'S<sub>stand</sub>', color: '#706CA2' },
    { key: 'purpose', letter: 'P', label: '목적 적합도', short: '목적', formula: 'P', color: '#E0904A' }
  ];
  var DEFAULT_WEIGHTS = { weather: 32, region: 18, stand: 22, purpose: 28 };
  var WEIGHT_PRESETS = [
    { key: 'default', label: '기본형', weights: { weather: 32, region: 18, stand: 22, purpose: 28 } },
    { key: 'weather', label: '기상민감형', weights: { weather: 55, region: 10, stand: 10, purpose: 25 } },
    { key: 'purpose', label: '목적중심형', weights: { weather: 20, region: 10, stand: 10, purpose: 60 } },
    { key: 'even', label: '균등형', weights: { weather: 25, region: 25, stand: 25, purpose: 25 } }
  ];

  /* 두 시설의 종합점수가 이 폭 안이면 등급을 같게 묶는다(시연값, 근거 없는 고정 폭) */
  var GRADE_GAP = 5;

  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var round = function (v) { return Math.round(v); };

  /* ───────── 가중치 정규화 ───────── */
  function normalizeWeights(w) {
    w = w || DEFAULT_WEIGHTS;
    var sum = (+w.weather || 0) + (+w.region || 0) + (+w.stand || 0) + (+w.purpose || 0);
    if (!(sum > 0)) sum = 1;
    return {
      weather: (+w.weather || 0) / sum,
      region: (+w.region || 0) / sum,
      stand: (+w.stand || 0) / sum,
      purpose: (+w.purpose || 0) / sum,
      sum: sum
    };
  }

  /* 축별 기여도: 정규화 가중치 × 축 점수. 합이 종합점수가 된다(누적 막대용). */
  function contributions(result, weights) {
    var n = normalizeWeights(weights);
    var total = 0;
    var rows = AXES.map(function (a) {
      var score = result[a.key] && result[a.key].score != null ? result[a.key].score : 0;
      var value = score * n[a.key];
      total += value;
      return {
        key: a.key, letter: a.letter, label: a.label, short: a.short, color: a.color,
        weight: n[a.key], score: score, value: value
      };
    });
    rows.forEach(function (r) { r.share = total > 0 ? r.value / total : 0; });
    return { rows: rows, total: total };
  }

  /* ───────── 기상·대기 시나리오 ─────────
     '오늘 기준'은 쾌적(기준선)과 실시간(env_today) 두 가지로 체험한다. */
  var SCENARIO_PRESETS = [
    {
      key: 'comfort', group: '오늘 기준', label: '쾌적', icon: '☀️',
      sub: '19℃ · 습도 50% · PM2.5 좋음',
      env: { temp: 19, humidity: 50, pm: 'good', rain: false, wind: 2 }
    },
    {
      key: 'live', group: '오늘 기준', label: '실시간', icon: '🛰️', live: true,
      sub: 'env_today 예보·대기 실황'
    },
    {
      key: 'dust', group: '대기 악화', label: '미세먼지 나쁨', icon: '😷',
      sub: 'PM2.5 68㎍/㎥ · 건조',
      env: { temp: 14, humidity: 28, pm: 'bad', pmValue: 68, rain: false, wind: 3 }
    },
    {
      key: 'storm', group: '기상 악화', label: '폭염·우천', icon: '🌧️',
      sub: '31℃ · 강수 · 강풍',
      env: { temp: 31, humidity: 85, pm: 'normal', rain: true, wind: 9 }
    }
  ];
  function scenarioByKey(key) {
    for (var i = 0; i < SCENARIO_PRESETS.length; i++) if (SCENARIO_PRESETS[i].key === key) return SCENARIO_PRESETS[i];
    return null;
  }

  /* PM2.5 ㎍/㎥ → 등급(환경부 기준 15/35) */
  function pmLevelFromValue(v) {
    if (v == null || !isFinite(v)) return null;
    if (v <= 15) return 'good';
    if (v <= 35) return 'normal';
    return 'bad';
  }

  function median(arr) {
    var a = arr.filter(function (v) { return v != null && isFinite(v); }).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  /* data/env_today.json(시설별 예보·대기 스냅샷) → 전국 대표 환경값.
     시설별 값의 중앙값을 쓴다(특정 시설이 아니라 '오늘 전국을 한 값으로 체험'하는 용도). */
  function envFromToday(json) {
    if (!json || !json.sites) return null;
    var temps = [], hums = [], pms = [], pops = [], winds = [], dates = [], pmTimes = [];
    Object.keys(json.sites).forEach(function (k) {
      var s = json.sites[k];
      if (!s || s.error) return;
      var day = (s.days || [])[0] || {};
      if (day.tmp_day != null) temps.push(day.tmp_day);
      if (day.reh != null) hums.push(day.reh);
      if (day.pop_max != null) pops.push(day.pop_max);
      if (day.wsd_max != null) winds.push(day.wsd_max);
      if (day.date) dates.push(day.date);
      var p = s.pm25 && s.pm25.pm25_median;
      if (p != null) pms.push(p);
      if (s.pm25 && s.pm25.time) pmTimes.push(s.pm25.time);
    });
    if (!temps.length && !pms.length) return null;
    var temp = median(temps), hum = median(hums), pm = median(pms), pop = median(pops), wind = median(winds);
    var pmLevel = pmLevelFromValue(pm);
    /* 강수: 예보 강수확률 중앙값이 50% 이상일 때만 '강수'로 본다 */
    var rain = pop != null && pop >= 50;
    return {
      temp: temp == null ? 19 : Math.round(temp),
      tempRaw: temp,
      humidity: hum == null ? 50 : Math.round(hum),
      pm: pmLevel || 'normal',
      pmValue: pm,
      rain: rain,
      pop: pop,
      wind: wind == null ? 2 : Math.max(2, Math.round(wind)),
      generatedAt: json.generated_at || null,
      forecastBase: json.forecast_base || null,
      pmTime: median(pmTimes.map(function (t) { return t; })) ? pmTimes[0] : null,
      date: dates.length ? dates.sort()[0] : null,
      sites: temps.length || pms.length
    };
  }

  /* KST 표기: 2026-12-05T11:39+09:00 → 2026-12-05 11:39 */
  function stamp(iso) {
    if (!iso) return '';
    var m = String(iso).match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
    return m ? m[1] + ' ' + m[2] : String(iso);
  }

  /* ───────── 기상 악화 감지 → 실내 전환 ───────── */
  function weatherMode(env) {
    var triggers = [];
    var pmLabel = 'PM2.5 나쁨' + (env.pmValue != null && env.pm === 'bad' ? '(' + env.pmValue + '㎍/㎥)' : '');
    if (env.pm === 'bad') triggers.push({ key: 'pm', label: pmLabel, detail: '실외 노출을 줄이고 실내·저강도 프로그램으로 전환합니다.' });
    if (env.rain) triggers.push({ key: 'rain', label: '강수', detail: '숲길 통제 가능성이 있어 실내 대체 프로그램을 우선 편성합니다.' });
    if (env.wind >= 8) triggers.push({ key: 'wind', label: '강풍', detail: '낙엽·낙지 위험이 커 데크·실내 동선을 권합니다.' });
    if (env.temp >= 30) triggers.push({ key: 'heat', label: '폭염', detail: '한낮(12~15시) 장거리 코스를 피하고 그늘·실내 휴식을 섞습니다.' });
    var indoor = triggers.length > 0;
    return {
      mode: indoor ? 'indoor' : 'outdoor',
      indoor: indoor,
      badge: indoor ? '🏠 실내 전환' : '🌲 야외 숲길',
      triggers: triggers,
      headline: indoor
        ? triggers.map(function (t) { return t.label; }).join(' · ') + ' 조건 — 실내 프로그램을 우선 편성했습니다.'
        : '실외 숲길을 온전히 활용할 수 있는 조건입니다.',
      detail: indoor ? triggers.map(function (t) { return t.detail; }).join(' ') : '기온·습도·대기·강수 모두 숲길 활동에 무리가 없는 범위입니다.'
    };
  }

  /* ───────── 모델 ───────── */
  function createModel(cfg) {
    cfg = cfg || {};
    var forests = cfg.forests || [];
    var travelHours = cfg.travelHours || {};
    var purposes = cfg.purposes || {};
    var lapseRate = cfg.lapseRate == null ? 0.65 : cfg.lapseRate;

    /* 표고 미확보 시설(v0.9 확대분 일부)은 보정 없이 입력 기온을 그대로 쓴다 */
    function effectiveTemp(f, env) {
      var base = f.elevation && f.elevation.base;
      if (base == null || !isFinite(base)) return env.temp;
      return env.temp - (base / 100) * lapseRate;
    }

    /* 1-1 기상적합도 */
    function weatherScore(f, state) {
      var env = state.env;
      var effTemp = effectiveTemp(f, env);

      var comfort = 100 - Math.abs(effTemp - 21) * 4.2;
      if (effTemp > 26) comfort -= (effTemp - 26) * 3.0;
      if (effTemp < 5) comfort -= (5 - effTemp) * 2.2;
      comfort = clamp(comfort, 5, 100);

      var humid = 100 - Math.abs(env.humidity - 55) * 1.2;
      if (env.humidity >= 78) humid -= (env.humidity - 78) * 2.5;
      humid = clamp(humid, 8, 100);

      var dust = { good: 100, normal: 72, bad: 28 }[env.pm];
      if (dust == null) dust = 72;
      if (env.pm === 'bad') {
        var indoorCount = f.programs.filter(function (p) { return p.setting !== '실외'; }).length;
        dust += indoorCount >= 2 ? 10 : 4;
        if (f.canopy === '상') dust += 4;
        dust = clamp(dust, 10, 70);
      }

      var rain = 100;
      if (env.rain) {
        rain = f.shelter;
        rain -= Math.min(24, Math.max(0, env.wind - 4) * 3);
        rain = clamp(rain, 5, 100);
      } else if (env.wind >= 8) {
        rain = clamp(100 - (env.wind - 7) * 5, 40, 100);
      }

      var raw = comfort * 0.40 + humid * 0.14 + dust * 0.26 + rain * 0.20;
      return { score: expand(raw, 1.6), raw: raw, comfort: comfort, humid: humid, dust: dust, rain: rain, effTemp: effTemp };
    }

    /* 1-2 지역환경 */
    var TERRAIN_FIT = {
      barrier: { '완만': 96, '보통': 74, '산악': 46 },
      normal: { '완만': 88, '보통': 94, '산악': 72 },
      trek: { '완만': 68, '보통': 90, '산악': 97 }
    };
    function regionScore(f, state) {
      var hours = (travelHours[state.region] || {})[f.region];
      if (hours == null) hours = 3.0;
      var dist = 100 - Math.max(0, hours - 0.5) * 15.5;
      if (f.access === '근교형') dist += 2;
      if (f.access === '도심형') dist += 4;
      dist = clamp(dist, 8, 100);

      var terrain = TERRAIN_FIT[state.walk] ? TERRAIN_FIT[state.walk][f.terrain] : null;
      if (terrain == null) terrain = 80;
      if (state.walk === 'barrier' && f.barrierFree) terrain += 6;
      if (state.walk === 'barrier' && f.barrierFree === false) terrain -= 10;   // null(미확보)은 감점하지 않음
      terrain = clamp(terrain, 5, 100);

      var elev;
      var eb = f.elevation && f.elevation.base;
      if (eb == null || !isFinite(eb)) {
        elev = 80;   // 표고 미확보: 중립값(시연값)
      } else if (state.walk === 'barrier') {
        elev = 100 - Math.max(0, f.elevation.base - 250) / 5;
        if (f.elevation.base > 700) elev -= 12;
      } else if (state.walk === 'trek') {
        elev = 70 + Math.min(28, f.elevation.base / 35);
      } else {
        elev = 96 - Math.abs(f.elevation.base - 350) / 12;
      }
      elev = clamp(elev, 8, 100);

      var raw = clamp(dist * 0.60 + terrain * 0.25 + elev * 0.15, 0, 100);
      return { score: expand(raw, 1.25), raw: raw, dist: dist, terrain: terrain, elev: elev, hours: hours };
    }

    /* 1-3 임상도 매칭 */
    var TYPE_AFFINITY = {
      stress: { '활엽수림': 90, '혼효림': 94, '침엽수림': 84 },
      sleep: { '활엽수림': 82, '혼효림': 88, '침엽수림': 92 },
      respiratory: { '활엽수림': 76, '혼효림': 88, '침엽수림': 96 },
      family: { '활엽수림': 86, '혼효림': 90, '침엽수림': 84 },
      vitality: { '활엽수림': 84, '혼효림': 90, '침엽수림': 86 }
    };
    function standScore(f, state) {
      var aff = (TYPE_AFFINITY[state.purpose] || {})[f.forestType];
      if (aff == null) aff = 85;
      var s = 45 + (aff - 76) * 2.0;

      var pw = (purposes[state.purpose] || {}).factors || {};
      var factorBonus = 0;
      (f.factors || []).forEach(function (fac) { factorBonus += pw[fac] || 0; });
      factorBonus = Math.min(12, factorBonus * 0.35);
      s += factorBonus;

      var age = f.ageClass || '';
      if (/VI|90년|60년|70년/.test(age)) s += 4;
      else if (/V/.test(age)) s += 2;
      else if (/III/.test(age)) s -= 3;

      if (f.canopy === '상') s += 2;
      if (state.env.temp >= 27 && (f.factors || []).indexOf('차광') >= 0) s += 3;

      return { score: clamp(s, 25, 97), aff: aff, factorBonus: factorBonus };
    }

    /* 1-4 목적 적합도 */
    function purposeScore(f, state) {
      var curated = (f.purpose || {})[state.purpose];
      if (curated == null) curated = 80;
      var base = 40 + (curated - 78) * 2.5;
      var tagCount = f.programs.filter(function (p) { return p.tags.indexOf(state.purpose) >= 0; }).length;
      var bonus = Math.min(8, tagCount * 3);
      var walkBonus = 0;
      if (state.walk === 'barrier') walkBonus = f.programs.some(function (p) { return p.difficulty === '낮음'; }) ? 2 : -2;
      if (state.walk === 'trek') walkBonus = f.programs.some(function (p) { return p.difficulty === '보통'; }) ? 2 : 0;
      return { score: clamp(base + bonus + walkBonus, 25, 96), curated: curated, tagCount: tagCount, bonus: bonus };
    }

    /* 1-5 종합 */
    function evaluate(f, state) {
      var w = weatherScore(f, state);
      var r = regionScore(f, state);
      var s = standScore(f, state);
      var p = purposeScore(f, state);
      var n = normalizeWeights(state.weights);
      var total = w.score * n.weather + r.score * n.region + s.score * n.stand + p.score * n.purpose;

      /* 정규화 가중치를 곱하는 식이라 가중치 합이 1이면 자동으로 0~100이 된다 */
      return {
        forest: f, weather: w, region: r, stand: s, purpose: p,
        total: clamp(total, 0, 100),
        graded: false
      };
    }

    function gradeOf(total, best) {
      return best - total <= GRADE_GAP
        ? { key: 'g1', mark: '◎', label: '비슷하게 잘 맞음' }
        : { key: 'g2', mark: '○', label: '조건에 맞음' };
    }

    /* 시설 유형 필터: state.types(배열)가 있으면 그 유형만 평가한다. 없으면 전체. */
    function inScope(f, state) {
      if (state && state.curatedOnly && f.profileLevel === 'type') return false;
      var types = state && state.types;
      if (!types || !types.length) return true;
      return types.indexOf(f.type) >= 0;
    }

    /* 순위(1~n)와 등급을 함께 매긴다. ◎ 안에서는 순서 차이를 구분하지 않는다.
       동점이면 상세 프로필 시설 → 수관 피복률이 높은 시설 순으로 놓는다(표시 순서일 뿐 점수는 같음). */
    function byScore(a, b) {
      if (b.total !== a.total) return b.total - a.total;
      var ca = a.forest.profileLevel === 'type' ? 0 : 1, cb = b.forest.profileLevel === 'type' ? 0 : 1;
      if (cb !== ca) return cb - ca;
      return (b.forest.treeCover || 0) - (a.forest.treeCover || 0);
    }
    function rank(state, opts) {
      opts = opts || {};
      var limit = opts.maxHours == null ? null : opts.maxHours;
      var scored = forests.filter(function (f) { return inScope(f, state); }).map(function (f) { return evaluate(f, state); });
      var eligible = [], excluded = [];
      scored.forEach(function (r) {
        if (limit != null && r.region.hours > limit + 1e-9) {
          r.excludedReason = '편도 ' + r.region.hours + '시간(허용 ' + limit + '시간 초과)';
          excluded.push(r);
        } else eligible.push(r);
      });
      eligible.sort(byScore);
      var best = eligible.length ? eligible[0].total : 0;
      eligible.forEach(function (r, i) {
        r.order = i + 1;
        r.grade = gradeOf(r.total, best);
        r.graded = true;
        r.contested = r.grade.key === 'g1';
      });
      excluded.sort(byScore);
      return {
        all: scored,
        ranked: eligible,
        excluded: excluded,
        top: eligible.slice(0, opts.topN || 5),
        best: best,
        gradeGap: GRADE_GAP
      };
    }

    /* 2. 프로그램 매칭 (기상 악화 시 실내 전환) */
    function pickPrograms(f, state) {
      var env = state.env;
      var bad = env.rain || env.pm === 'bad';
      var hot = effectiveTemp(f, env) >= 28;

      var scored = f.programs.map(function (p) {
        var s = 0;
        if (p.tags.indexOf(state.purpose) >= 0) s += 5;
        if (state.walk === 'barrier') s += p.difficulty === '낮음' ? 4 : p.difficulty === '보통' ? -3 : -9;
        if (state.walk === 'normal') s += p.difficulty === '낮음' ? 2 : p.difficulty === '보통' ? 3 : -1;
        if (state.walk === 'trek') s += p.difficulty === '보통' ? 3 : p.difficulty === '낮음' ? 1 : 2;
        if (bad) s += p.setting === '실내' ? 7 : p.setting === '실내외' ? 2 : -7;
        if (hot && p.setting === '실외') s -= 2;
        return { p: p, s: s };
      }).sort(function (a, b) { return b.s - a.s; });

      var items = scored.slice(0, 2).map(function (x) { return x.p; });

      var forcedIndoor = null;
      if (bad && !items.some(function (p) { return p.setting !== '실외'; })) {
        var indoor = f.programs.filter(function (p) { return p.setting !== '실외'; })
          .sort(function (a, b) { return (b.tags.indexOf(state.purpose) >= 0 ? 1 : 0) - (a.tags.indexOf(state.purpose) >= 0 ? 1 : 0); })[0];
        if (indoor) { forcedIndoor = indoor; items = [items[0], indoor]; }
      }

      var indoorCount = items.filter(function (p) { return p.setting !== '실외'; }).length;
      return {
        items: items,
        switched: bad || hot,
        indoorFirst: indoorCount > 0 && (bad || hot),
        indoorCount: indoorCount,
        forcedIndoor: forcedIndoor,
        badge: (bad || hot) && indoorCount > 0 ? '🏠 실내 전환' : '🌲 야외 숲길',
        headline: bad
          ? (env.rain ? '강수·강풍으로 실내·저강도 프로그램 우선 편성' : 'PM2.5 나쁨으로 실내·저강도 프로그램 우선 편성')
          : (hot ? '고온으로 그늘·실내 휴식 비중을 높인 편성' : null)
      };
    }

    return {
      forests: forests,
      travelHours: travelHours,
      purposes: purposes,
      effectiveTemp: effectiveTemp,
      weatherScore: weatherScore,
      regionScore: regionScore,
      standScore: standScore,
      purposeScore: purposeScore,
      evaluate: evaluate,
      rank: rank,
      gradeOf: gradeOf,
      pickPrograms: pickPrograms
    };
  }

  /* 축별 점수 분포 확장: 높은 구간에 몰린 값을 0~100 전 구간으로 펼쳐 차이를 드러낸다 */
  function expand(x, power) {
    return clamp(100 * Math.pow(clamp(x, 0, 100) / 100, power), 0, 100);
  }

  /* 추천 근거 문장(HTML). 화면과 시험이 같은 문장을 쓴다. */
  function reasons(result, prog, state, helpers) {
    helpers = helpers || {};
    var f = result.forest;
    var env = state.env;
    var out = [];
    var eff = result.weather.effTemp;
    var dTemp = env.temp - eff;
    var purposeLabel = (helpers.purposes && helpers.purposes[state.purpose] ? helpers.purposes[state.purpose].label : '선택한 목적');
    var walkLabel = helpers.walkLabel || '보행 조건';
    var DEMO = helpers.demoTag || '<span class="demo-tag">시연값</span>';
    var canopyTxt = f.canopy || '미상';

    if (dTemp >= 1.2) {
      var ctxText;
      if (env.temp >= 27) ctxText = '고온 시나리오에서도 열쾌적성이 <b>' + round(result.weather.comfort) + '점</b>으로 유지됩니다.';
      else if (eff <= 10) ctxText = '한기가 느껴질 수 있어 방한 준비가 필요합니다.';
      else if (eff < 18) ctxText = '표고 덕에 도심보다 서늘하지만 걷기에 무리가 가지 않는 기온입니다.';
      else if (eff <= 23) ctxText = '표고 덕에 걸을 때 땀이 덜 나는 온도이며, 수관울폐도 <b>' + canopyTxt + '</b>가 한낮 햇볕을 가려 줍니다.';
      else ctxText = '표고 덕에 한낮 더위가 덜하며, 수관울폐도 <b>' + canopyTxt + '</b>가 그늘을 만들어 줍니다.';
      out.push('<b>' + f.elevation.range + '</b>의 ' + f.short + ' 자락이라 숲 체감기온이 <b>' + eff.toFixed(1) + '℃</b>로, 입력한 ' + env.temp + '℃보다 <b>' + dTemp.toFixed(1) + '℃</b> 낮습니다. ' + ctxText);
    } else if (env.temp >= 27) {
      out.push('기온 ' + env.temp + '℃·습도 ' + env.humidity + '% 조건에서 표고 보정 체감기온 <b>' + eff.toFixed(1) + '℃</b>, 수관울폐도 <b>' + canopyTxt + '</b>로 한낮 직사광선을 가려 열쾌적성 <b>' + round(result.weather.comfort) + '점</b>입니다.');
    } else {
      var dev = eff > 23 ? (eff - 23) : (18 - eff);
      var bandText;
      if (dev < 0.05) bandText = '시연용 열쾌적 구간(18~23℃) 안에 들어';
      else if (eff > 23) bandText = '시연용 열쾌적 구간(18~23℃)보다 <b>' + dev.toFixed(1) + '℃</b> 높아';
      else bandText = '시연용 열쾌적 구간(18~23℃)보다 <b>' + dev.toFixed(1) + '℃</b> 낮아';
      out.push('기온 ' + env.temp + '℃·습도 ' + env.humidity + '%에서 표고 보정 체감기온 <b>' + eff.toFixed(1) + '℃</b>로 ' + bandText + ' 기상적합도 <b>' + round(result.weather.score) + '점</b>입니다(구간·감점 계수는 ' + DEMO + ').');
    }

    if (env.pm === 'bad') {
      out.push('PM2.5 <b>나쁨</b> 조건에서 <b>' + f.indoorFacilities + '</b> 등 실내 대체 동선이 확보되어 있어, 장시간 실외 노출 없이 치유 활동을 이어갈 수 있습니다(대기 점수 ' + round(result.weather.dust) + '점).');
    } else if (env.rain) {
      out.push('강수·강풍 시나리오에서 실내 대체 역량 <b>' + f.shelter + '점</b>(' + f.indoorFacilities + ')으로, 숲길이 통제되어도 프로그램을 운영할 수 있는 숲입니다.');
    } else if (env.pm === 'good') {
      out.push('PM2.5 <b>좋음</b>·강수 없음 조건이라 실외 숲길을 온전히 활용할 수 있습니다.');
    }

    var mainFactors = (f.factors || []).slice(0, 3).join('·');
    if (f.species && f.species.length) {
      var top3 = f.species.slice(0, 3).map(function (s) { return s.name + ' ' + s.pct + '%'; }).join(' · ');
      out.push('주임상 <b>' + f.forestType + '</b>(' + top3 + ') ' + f.ageClass + ', 수관울폐도 <b>' + f.canopy + '</b> — 수종에서 기대되는 ' + mainFactors + ' 인자를 ' + purposeLabel + ' 목적에 대응시켜 임상도 매칭 <b>' + round(result.stand.score) + '점</b>입니다(인자 가점은 ' + DEMO + ').');
    } else {
      out.push('수종·임상 자료는 아직 정리하지 않았습니다' + (f.treeCover != null ? '. 반경 1 km 수관 피복 <b>' + f.treeCover + '%</b>(ESA WorldCover 2021)' : '') +
        '이며, 시설 유형 기본 인자(' + mainFactors + ')로 임상도 매칭 <b>' + round(result.stand.score) + '점</b>을 계산했습니다(' + DEMO + ').');
    }

    out.push(state.region + ' 출발 편도 약 <b>' + result.region.hours + '시간</b>(권역 대표값), 지형 <b>' + f.terrain + '</b>·' + walkLabel + ' 조건 적합도 ' + round(result.region.terrain) + '점' + (f.barrierFree ? ', <b>무장애 데크로드</b>(' + f.barrierNote + ') 보유' : '') + '.');

    if (prog && prog.switched && prog.items[0]) {
      var first = prog.items[0];
      var alt = first.setting === '실외' && first.indoorAlt ? ' (우천 시 ‘' + first.indoorAlt + '’로 대체)' : '';
      out.push('기상 조건에 따라 <b>' + first.name + '</b>' + alt + '을 우선 편성했습니다 — ' + prog.headline + '.');
    } else if (prog && prog.items[0]) {
      out.push('입력 조건에서 가장 적합한 프로그램은 <b>' + prog.items[0].name + '</b>(' + prog.items[0].minutes + '분·난이도 ' + prog.items[0].difficulty + ')입니다.');
    }
    return out;
  }

  /* 추천 전체 요약 문장(1줄) — 카드 상단·헤더에 쓴다 */
  function summaryLine(ranked, state, labels) {
    labels = labels || {};
    if (!ranked.length) return '조건에 맞는 시설이 없습니다. 허용 이동 시간을 늘려 보세요.';
    var top = ranked.slice(0, 5);
    var scores = top.map(function (r) { return round(r.total); });
    var cond = labels.region + ' 출발 · ' + labels.purpose + ' · ' + labels.walk + ' · ' +
      state.env.temp + '℃/' + state.env.humidity + '%/PM2.5 ' + (labels.pm || '') +
      (state.env.rain ? '·강수' : '') + ' 조건에서 ' + ranked.length + '곳을 평가했습니다.';
    if (top.length === 1) {
      return cond + ' 그중 <b>1곳</b>만 허용 이동 시간 안에 들어 ' + scores[0] + '점으로 추천합니다.' +
        (state.maxHours ? ' 허용 이동 시간을 늘리면 후보가 늘어납니다.' : '');
    }
    if (scores[0] === scores[scores.length - 1]) {
      return cond + ' 상위 ' + top.length + '곳이 모두 ' + scores[0] + '점이고, 첫 시설과 ' + GRADE_GAP + '점 이내는 ◎로 묶었습니다.';
    }
    return cond + ' 상위 ' + top.length + '곳은 ' + Math.min.apply(null, scores) + '~' + Math.max.apply(null, scores) + '점이고, 첫 시설과 ' + GRADE_GAP +
      '점 이내는 ◎로 묶었습니다.';
  }

  /* 가중치 민감도: 기본 가중치 TOP5와 현재 TOP5가 몇 곳 바뀌었는지 */
  function sensitivity(model, state, topN) {
    var baseState = {};
    Object.keys(state).forEach(function (k) { baseState[k] = state[k]; });
    baseState.weights = DEFAULT_WEIGHTS;
    var base = model.rank(baseState, { maxHours: state.maxHours, topN: topN || 5 });
    var now = model.rank(state, { maxHours: state.maxHours, topN: topN || 5 });
    var baseIds = base.top.map(function (r) { return r.forest.id; });
    var nowIds = now.top.map(function (r) { return r.forest.id; });
    var changed = nowIds.filter(function (id) { return baseIds.indexOf(id) < 0; });
    return {
      changed: changed.length,
      entered: changed,
      left: baseIds.filter(function (id) { return nowIds.indexOf(id) < 0; }),
      same: changed.length === 0,
      baseTop: base.top,
      currentTop: now.top
    };
  }

  return {
    VERSION: VERSION,
    AXES: AXES,
    DEFAULT_WEIGHTS: DEFAULT_WEIGHTS,
    WEIGHT_PRESETS: WEIGHT_PRESETS,
    GRADE_GAP: GRADE_GAP,
    SCENARIO_PRESETS: SCENARIO_PRESETS,
    scenarioByKey: scenarioByKey,
    normalizeWeights: normalizeWeights,
    contributions: contributions,
    pmLevelFromValue: pmLevelFromValue,
    envFromToday: envFromToday,
    stamp: stamp,
    weatherMode: weatherMode,
    createModel: createModel,
    reasons: reasons,
    summaryLine: summaryLine,
    sensitivity: sensitivity
  };
}));
