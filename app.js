/* =========================================================================
   숲결 (Soopgyeol) — app.js  (v2 화면)
   조건·시나리오 바 + 좌 TOP5 카드 + 우 지도 2단 · 연구자 모드 · 실내 전환 배너
   점수 계산은 engine/demo-model.js(같은 계산을 시험한다)에 있고, 이 파일은 화면만 맡는다.
   ========================================================================= */
(function () {
  'use strict';

  var D = window.SoopDemo;
  var ENS = window.SoopEnsemble;
  var TOP_N = 5;
  var DEMO = '<span class="demo-tag" title="문헌·모형 근거 전의 시연값">시연값</span>';

  var state = {
    region: '수도권',
    purpose: 'stress',
    walk: 'normal',
    maxHours: null,           // null = 제한 없음
    env: { temp: 19, humidity: 50, pm: 'good', pmValue: null, rain: false, wind: 2 },
    scenario: 'comfort',      // 'comfort' | 'live' | 'dust' | 'storm' | null(직접 조정)
    weights: { weather: 32, region: 18, stand: 22, purpose: 28 },
    weightsTouched: false,
    live: null,               // env_today 스냅샷에서 만든 전국 대표값
    ensemble: null,           // env_today.ensemble(앙상블 확률 예보) 색인
    rank: null,
    results: [],
    selectedId: null,
    view: 'list',
    types: [],                // 비어 있으면 전체 유형
    curatedOnly: false        // true면 상세 프로필 12곳만
  };

  /* v0.9: 추천 대상 = 상세 프로필 12곳 + 유형 기본값 시설(data-expanded.js) */
  var P = window.SoopProfile;
  var ALL = [];
  function byId(id) { for (var i = 0; i < ALL.length; i++) if (ALL[i].id === id) return ALL[i]; return null; }
  var TYPE_COLOR = {};
  P.TYPE_KEYS.forEach(function (k) { TYPE_COLOR[k] = P.TYPES[k].color; });
  function typeLabel(f) { return P.TYPES[f.type] ? P.TYPES[f.type].label : '시설'; }
  function typeBadge(f) {
    return '<span class="type-badge" style="--tc:' + (TYPE_COLOR[f.type] || '#777') + '">' + esc(typeLabel(f)) + '</span>';
  }

  var model = null;
  var HOURS_OPTIONS = [
    { key: '1.5', label: '1.5시간', value: 1.5 },
    { key: '2', label: '2시간', value: 2 },
    { key: '3', label: '3시간', value: 3 },
    { key: '4', label: '4시간', value: 4 },
    { key: 'all', label: '제한 없음', value: null }
  ];

  var el = function (sel, root) { return (root || document).querySelector(sel); };
  var els = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var round = function (v) { return Math.round(v); };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function evidenceBadge(key) {
    var ev = EVIDENCE_LEVELS[key];
    return ev ? '<span class="ev-badge ev-' + key + '" title="' + esc(ev.desc) + '">' + esc(ev.short) + '</span>' : '';
  }
  function purposeEvidenceBadge(key) {
    var pe = PURPOSE_EVIDENCE[key];
    return pe ? '<span class="pe-badge pe-' + pe.key + '" title="' + esc(pe.desc) + '">' + esc(pe.label) + '</span>' : '';
  }

  /* ───────── 링크 ───────── */
  function kakaoName(f) { return encodeURIComponent(String(f.name).replace(/,/g, ' ')); }
  function naverRoute(f) {
    /* 네이버 지도 길찾기: 도착지 이름·좌표를 함께 넘긴다(출발지는 사용자가 고른다) */
    if (f.lat == null || f.lng == null) {
      /* 좌표가 없는 시설은 주소(없으면 이름)로 검색 화면을 연다 */
      return 'https://map.naver.com/p/search/' + encodeURIComponent(f.address || f.name);
    }
    return 'https://map.naver.com/p/directions/-/' + f.lng + ',' + f.lat + ',' + kakaoName(f) + '/-/car';
  }
  var SOOPERANG = 'https://www.sooperang.go.kr/main.do';

  /* =========================================================================
     1. 계산
     ========================================================================= */
  function compute() {
    var r = model.rank(state, { maxHours: state.maxHours, topN: TOP_N });
    state.rank = r;
    state.results = r.ranked;
    return r;
  }

  /* =========================================================================
     2. 조건 바
     ========================================================================= */
  function renderControls() {
    el('#region-group').innerHTML = REGIONS.map(function (r) {
      return '<button class="seg-btn" role="radio" data-region="' + r + '" aria-checked="' + (state.region === r) + '">' + r + '</button>';
    }).join('');

    el('#purpose-group').innerHTML = Object.keys(PURPOSES).map(function (k) {
      var p = PURPOSES[k];
      return '<button class="chip purpose-chip" role="radio" data-purpose="' + p.key + '" aria-checked="' + (state.purpose === p.key) + '" title="' + esc(p.desc) + '">' +
        '<span aria-hidden="true">' + p.icon + '</span> ' + esc(p.label.replace('·번아웃 회복', '').replace('·심신 이완', '').replace(' 편안함', '').replace('·집중력 회복', '')) + '</button>';
    }).join('');

    el('#walk-group').innerHTML = Object.keys(WALK_PREFS).map(function (k) {
      var w = WALK_PREFS[k];
      return '<button class="chip" role="radio" data-walk="' + w.key + '" aria-checked="' + (state.walk === w.key) + '" title="' + esc(w.desc) + '">' + w.icon + ' ' + esc(w.short) + '</button>';
    }).join('');

    el('#hours-group').innerHTML = HOURS_OPTIONS.map(function (h) {
      var on = (h.value === state.maxHours) || (h.value === null && state.maxHours === null);
      return '<button class="chip" role="radio" data-hours="' + h.key + '" aria-checked="' + on + '">' + h.label + '</button>';
    }).join('');

    renderTypeChips();
    el('#pm-group').innerHTML = Object.keys(PM_LEVELS).map(function (k) {
      var p = PM_LEVELS[k];
      return '<button class="seg-btn" role="radio" data-pm="' + p.key + '" aria-checked="' + (state.env.pm === p.key) + '" title="' + p.value + '">' + p.label + '</button>';
    }).join('');

    renderPresets();
    renderPmMini();
  }

  function renderTypeChips() {
    var box = el('#type-group');
    if (!box) return;
    var counts = P.countByType(ALL);
    box.innerHTML = '<button class="chip" role="checkbox" data-type="all">전체 <small>' + ALL.length + '</small></button>' +
      P.TYPE_KEYS.map(function (k) {
        var n = counts[k] || 0;
        return '<button class="chip" role="checkbox" data-type="' + k + '"' + (n ? '' : ' disabled title="해당 유형 시설이 없습니다."') + '>' +
          '<i class="type-dot" style="background:' + TYPE_COLOR[k] + '"></i>' + esc(P.TYPES[k].label) +
          ' <small>' + n + '</small></button>';
      }).join('');
  }

  function renderPresets() {
    var byGroup = { '오늘 기준': [], '대기 악화': [], '기상 악화': [] };
    D.SCENARIO_PRESETS.forEach(function (s) { (byGroup[s.group] = byGroup[s.group] || []).push(s); });

    var html = '';
    html += '<div class="preset-unit today">';
    html += '<span class="pu-cap">오늘 기준</span><div class="pu-row">';
    byGroup['오늘 기준'].forEach(function (s) {
      html += presetBtn(s, s.live ? '☀️ 쾌적 / 🛰️ 실시간' : null);
    });
    html += '</div></div>';
    ['대기 악화', '기상 악화'].forEach(function (g) {
      byGroup[g].forEach(function (s) { html += presetBtn(s); });
    });
    el('#preset-group').innerHTML = html;
  }

  function presetBtn(s) {
    var on = state.scenario === s.key;
    var sub = s.key === 'live' && state.live
      ? 'env_today ' + (D.stamp(state.live.generatedAt) || '').slice(5) + ' · ' + state.live.temp + '℃ · PM2.5 ' + round(state.live.pmValue || 0)
      : s.sub;
    return '<button class="preset" data-scenario="' + s.key + '" aria-pressed="' + on + '" title="' + esc(s.label + ' — ' + sub) + '">' +
      '<span class="p-ico" aria-hidden="true">' + s.icon + '</span>' +
      '<span class="p-txt"><span class="p-label">' + esc(s.label) + '</span><span class="p-sub">' + esc(sub || '') + '</span></span>' +
      '</button>';
  }

  function renderPmMini() {
    var box = el('#pm-mini');
    if (!box) return;
    box.innerHTML = '<span class="pmm-cap">PM2.5</span>' + Object.keys(PM_LEVELS).map(function (k) {
      var p = PM_LEVELS[k];
      return '<button class="pmm-btn" data-pm="' + p.key + '" aria-pressed="' + (state.env.pm === p.key) + '" title="' + p.value + '">' + p.label + '</button>';
    }).join('');
  }

  function syncControls() {
    els('#region-group .seg-btn').forEach(function (b) { b.setAttribute('aria-checked', String(b.dataset.region === state.region)); });
    els('#purpose-group .chip').forEach(function (b) { b.setAttribute('aria-checked', String(b.dataset.purpose === state.purpose)); });
    els('#walk-group .chip').forEach(function (b) { b.setAttribute('aria-checked', String(b.dataset.walk === state.walk)); });
    els('#hours-group .chip').forEach(function (b) {
      var v = b.dataset.hours === 'all' ? null : Number(b.dataset.hours);
      b.setAttribute('aria-checked', String(v === state.maxHours));
    });
    els('#preset-group .preset').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.scenario === state.scenario)); });
    els('#pm-group .seg-btn').forEach(function (b) { b.setAttribute('aria-checked', String(b.dataset.pm === state.env.pm)); });
    els('#type-group .chip').forEach(function (b) {
      var on = b.dataset.type === 'all' ? !state.types.length : state.types.indexOf(b.dataset.type) >= 0;
      b.setAttribute('aria-checked', String(on));
    });
    if (el('#curated-only')) el('#curated-only').checked = !!state.curatedOnly;
    renderPmMini();

    el('#temp').value = state.env.temp;
    el('#humidity').value = state.env.humidity;
    el('#temp-out').textContent = state.env.temp + '℃';
    el('#humidity-out').textContent = state.env.humidity + '%';
    el('#rain').checked = !!state.env.rain;
    el('#wind-on').checked = state.env.wind >= 7;

    fillRange('#temp');
    fillRange('#humidity');

    var pm = PM_LEVELS[state.env.pm];
    var withElev = ALL.filter(function (f) { return f.elevation && f.elevation.base != null; });
    var avgEff = withElev.reduce(function (a, f) { return a + model.effectiveTemp(f, state.env); }, 0) / (withElev.length || 1);
    el('#env-readout').innerHTML =
      '<span><b>' + state.env.temp + '℃</b> / <b>' + state.env.humidity + '%</b></span>' +
      '<span>PM2.5 <b class="' + (state.env.pm === 'bad' ? 'warn' : '') + '">' + pm.label + '</b></span>' +
      '<span>' + (state.env.rain ? '<b class="warn">강수</b>' : '강수 없음') + ' · 풍속 <b>' + state.env.wind + 'm/s</b></span>' +
      '<span>평균 표고 보정 체감 <b>' + avgEff.toFixed(1) + '℃</b> <small>(표고 확보 ' + withElev.length + '곳)</small></span>';
  }

  function fillRange(sel) {
    var input = el(sel);
    if (!input) return;
    var min = Number(input.min), max = Number(input.max), v = Number(input.value);
    var p = ((v - min) / (max - min)) * 100;
    input.style.background = 'linear-gradient(90deg, var(--green-2) ' + p + '%, var(--line-soft) ' + p + '%)';
  }

  /* =========================================================================
     3. 기준 배지 (env_today 또는 시나리오)
     ========================================================================= */
  function refInfo() {
    if (state.scenario === 'live' && state.live) {
      return {
        kind: 'live',
        text: '실시간 기준 · env_today ' + (D.stamp(state.live.generatedAt) || '') + ' KST (전국 ' + state.live.sites + '개 지점 중앙값)',
        short: '실시간'
      };
    }
    var s = D.scenarioByKey(state.scenario);
    if (s) return { kind: 'scenario', text: '시나리오 기준 · ' + s.group + ' ' + s.label + ' (' + s.sub + ')', short: s.label };
    return { kind: 'manual', text: '직접 조정값 · 기온 ' + state.env.temp + '℃ · 습도 ' + state.env.humidity + '% · PM2.5 ' + PM_LEVELS[state.env.pm].label, short: '직접 조정' };
  }

  function renderRefBadge() {
    var info = refInfo();
    var badge = el('#ref-badge');
    badge.dataset.kind = info.kind;
    el('#ref-badge-text').textContent = info.text;
    badge.title = info.kind === 'live'
      ? '저장소의 data/env_today.json(기상청 단기예보·에어코리아 PM2.5 스냅샷)에서 계산한 전국 대표값입니다.'
      : '시나리오 프리셋 또는 직접 조정한 값으로 계산 중입니다.';
  }

  /* =========================================================================
     4. 실내 전환 배너
     ========================================================================= */
  function renderBanner() {
    var mode = D.weatherMode(state.env);
    var banner = el('#switch-banner');
    if (!mode.indoor) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    el('#sb-title').textContent = '실내 프로그램으로 전환 — ' + mode.triggers.map(function (t) { return t.label; }).join(' · ');
    el('#sb-text').textContent = mode.detail + ' 추천 카드마다 전환 근거(실내 시설·대체 프로그램)를 표시했습니다.';
    el('#sb-tags').innerHTML = mode.triggers.map(function (t) { return '<span class="sb-tag">' + esc(t.label) + '</span>'; }).join('');
  }

  /* =========================================================================
     5. 카드
     ========================================================================= */
  function stackHTML(r) {
    var c = D.contributions(r, state.weights);
    var segs = c.rows.map(function (a) {
      return '<span class="seg ' + a.key + '" style="width:' + a.value.toFixed(2) + '%" ' +
        'title="' + esc(a.label) + ' ' + round(a.score) + '점 × 가중치 ' + Math.round(a.weight * 100) + '% = ' + a.value.toFixed(1) + '점"></span>';
    }).join('');
    var legend = c.rows.map(function (a) {
      return '<li><i class="dot ' + a.key + '" aria-hidden="true"></i><b>' + a.letter + '</b> ' + a.value.toFixed(1) +
        '<small> ' + round(a.score) + '×' + Math.round(a.weight * 100) + '%</small></li>';
    }).join('');
    var aria = c.rows.map(function (a) { return a.letter + ' ' + a.value.toFixed(1) + '점(' + a.label + ')'; }).join(', ');
    return '<div class="tc-stack">' +
      '<div class="stack" role="img" aria-label="축별 기여도: ' + esc(aria) + '">' + segs + '</div>' +
      '<ul class="stack-legend">' + legend + '<li class="total">합 <b>' + c.total.toFixed(1) + '</b></li></ul>' +
      '</div>';
  }

  function settingBadge(setting) {
    var map = { '실외': 'out', '실내': 'in', '실내외': 'mix' };
    return '<span class="p-badge ' + (map[setting] || '') + '">' + setting + '</span>';
  }

  /* ───────── 앙상블 확률 예보 (env_today.ensemble) ─────────
     단일 예보 대신 멤버 분포로 낸 확률·구간. 산출·문구 규칙은 engine/ensemble.js 한 곳에 있다. */
  function ensDayOf(f) {
    if (!ENS || !state.ensemble) return null;
    return ENS.dayFor(state.ensemble, f.id, ENS.todayKST()) || ENS.dayFor(state.ensemble, f.id, null);
  }

  function ensCardHTML(f) {
    if (!ENS || !state.ensemble) return '';
    var day = ensDayOf(f);
    var c = ENS.cardText(day);
    if (!c) return '';
    var meta = state.ensemble.meta || {};
    var week = ENS.weekFor(state.ensemble, f.id);
    var title = ENS.metaLine(meta) + ' · ' + ENS.mmdd(day.d) + ' 10~16시 기준 · 적합 ' + c.suit + '%' +
      ' · 강수 ' + c.rain + '% · 강풍 ' + (c.wind == null ? '—' : c.wind + '%') +
      ' · W ' + (c.w ? ENS.bandText(c.w, '', 0) + (c.w[0] === c.w[2] ? '' : '(중앙 ' + c.w[1] + ')') : '—') +
      ' — 앙상블 멤버 중 조건을 만족한 비율입니다.';
    return '<div class="tc-ens" title="' + esc(title) + '">' +
      '<span class="ens-badge">앙상블</span>' +
      '<span class="ens-now"><b>적합 ' + c.suit + '%</b> · 기온 ' + ENS.rangeText(c.t) + ' · 강수 ' + c.rain + '%</span>' +
      ENS.sparklineHTML(week) +
      '</div>';
  }

  function ensSectionHTML(f) {
    if (!ENS || !state.ensemble) return '';
    var week = ENS.weekTable(state.ensemble, f.id);
    if (!week.length) return '';
    var meta = state.ensemble.meta || {};
    var today = ENS.todayKST();
    var rows = week.map(function (d, i) {
      var isToday = d.date === today;
      return '<tr' + (isToday ? ' class="now"' : '') + '>' +
        '<td>' + esc(ENS.mmdd(d.date)) + (isToday ? ' <small>오늘</small>' : '') + '</td>' +
        '<td>' + (d.t ? ENS.bandText(d.t, '℃', 1) + (d.t[0] === d.t[2] ? '' : ' <small>중앙 ' + d.t[1] + '℃</small>') : '—') + '</td>' +
        '<td>' + (d.w ? ENS.bandText(d.w, '', 0) + (d.w[0] === d.w[2] ? '' : ' <small>중앙 ' + d.w[1] + '</small>') : '—') + '</td>' +
        '<td class="num">' + (d.suit == null ? '—' : d.suit + '%') + '</td>' +
        '<td class="num">' + (d.comfort == null ? '—' : d.comfort + '%') + '</td>' +
        '<td class="num">' + (d.rain == null ? '—' : d.rain + '%') + '</td>' +
        '<td class="num">' + (d.wind == null ? '—' : d.wind + '%') + '</td>' +
      '</tr>';
    }).join('');
    return '<section class="detail-section ens-section">' +
      '<h3>앙상블 확률 예보 <span class="num">' + esc(ENS.metaLine(meta)) + '</span></h3>' +
      '<div class="table-scroll"><table class="ens-table">' +
        '<thead><tr><th>날짜</th><th>기온 P10~P90</th><th>W P10~P90</th><th>적합</th><th>쾌적</th><th>강수</th><th>강풍</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div>' +
      '<p class="ens-note"><b>읽는 법</b> ' + (meta.members || 51) + '개 앙상블 멤버 중 조건을 만족한 비율이 적합·쾌적·강수·강풍 확률입니다. ' +
        '적합은 비(10~16시 1mm 이상)·강풍(8m/s 이상)·PM2.5 나쁨·폭염(30℃ 이상)·한파(-5℃ 이하)가 모두 없는 멤버, ' +
        '쾌적은 그중 표고 보정 체감기온이 15~24℃인 멤버입니다. W는 카드와 같은 4축 엔진의 기상적합도(0~100)이고, 기온 구간은 멤버 분포의 P10~P90입니다.</p>' +
      '<p class="ens-note">자료: ' + esc(meta.source || 'Open-Meteo Ensemble API') + ' · 0.25°(약 28 km) 격자 · ' +
        (meta.generated_at ? esc(String(meta.generated_at).slice(0, 16).replace('T', ' ')) + ' KST 생성' : '') +
        '. 앙상블은 미래 날씨의 불확실성 범위를 보여 주는 참고값이며, 시설의 치유 효과를 예측하는 값이 아닙니다.</p>' +
    '</section>';
  }

  function renderEnsResearch() {
    var box = el('#ens-research');
    if (!box) return;
    if (!ENS || !state.ensemble) {
      box.innerHTML = '<p class="ens-note">앙상블 확률 예보를 아직 읽지 못했습니다(env_today.json 의 ensemble 항목이 없거나 읽기 실패). 이때 화면은 단일 예보로만 계산합니다.</p>';
      return;
    }
    var meta = state.ensemble.meta || {};
    var top = state.rank.top.slice(0, TOP_N);
    var rows = top.map(function (r) {
      var d = ENS.dayFor(state.ensemble, r.forest.id, ENS.todayKST()) || ENS.dayFor(state.ensemble, r.forest.id, null);
      if (!d) return '<li><b>' + r.order + '. ' + esc(r.forest.short) + '</b> · 앙상블 격자 없음</li>';
      return '<li><b>' + r.order + '. ' + esc(r.forest.short) + '</b> · W <b>' + ENS.bandText(d.w, '', 0) + '</b>' +
        (d.w && d.w[0] !== d.w[2] ? ' (중앙 ' + d.w[1] + ')' : '') +
        ' · 적합 <b>' + d.suit + '%</b> · 쾌적 ' + d.comfort + '% · 강수 ' + d.rain + '% · 강풍 ' + d.wind + '%</li>';
    }).join('');
    box.innerHTML = '<p class="ens-cap">앙상블 확률 예보 <small>' + esc(ENS.metaLine(meta)) + '</small></p>' +
      '<p class="ens-note">단일 예보 대신 ' + (meta.members || 51) + '개 멤버 시나리오로 W(기상적합도)의 분포와 방문 조건 확률을 냅니다. ' +
      '격자 ' + (meta.ok_cells || '—') + '/' + (meta.cells || '—') + '칸 · 시설 ' + (meta.facilities || '—') + '곳 · ' + esc(meta.source || '') + '</p>' +
      '<ul class="ens-list">' + rows + '</ul>' +
      '<p class="ens-note">적합 = 비·강풍·PM2.5 나쁨·폭염·한파가 없는 멤버 비율, 쾌적 = 그중 체감기온 15~24℃인 비율. 창은 ' + esc(meta.window || '10~16시') + '. ' +
      '산출 코드는 engine/ensemble.js, 계획은 docs/astra-weather-downscaling-architecture.md에 있습니다.</p>';
  }

  function cardHTML(r) {
    var f = r.forest;
    var prog = model.pickPrograms(f, state);
    var rs = D.reasons(r, prog, state, {
      purposes: PURPOSES,
      walkLabel: WALK_PREFS[state.walk].label,
      demoTag: DEMO
    });
    var top = r.order <= TOP_N;
    var indoor = prog.badge.indexOf('실내') >= 0;

    var flags =
      '<span class="wx-badge ' + (indoor ? 'in' : 'out') + '" title="' + esc(prog.headline || '기상 조건이 활동에 무리가 없습니다.') + '">' + prog.badge + '</span>' +
      typeBadge(f) +
      (f.profileLevel === 'type' ? '<span class="ev-badge ev-typed" title="' + esc(EVIDENCE_LEVELS.typed.desc) + '">유형 기본값</span>' : '') +
      (f.evidence !== 'typed' ? evidenceBadge(f.evidence) : '') +
      (f.forestType && f.forestType !== '미상' ? '<span class="tag">' + esc(f.forestType) + '</span>' : '') +
      (f.species && f.species.length ? '<span class="tag">' + esc(f.species[0].name) + ' ' + f.species[0].pct + '%</span>' : '') +
      (f.treeCover != null && f.profileLevel === 'type' ? '<span class="tag env">수관 피복 ' + f.treeCover + '%</span>' : '') +
      '<span class="tag">' + esc(f.elevation.range) + '</span>' +
      (f.barrierFree ? '<span class="tag env">무장애 데크</span>' : '');

    var progs = prog.items.map(function (p, i) {
      var swap = prog.switched && p.setting === '실외' && p.indoorAlt;
      return '<span class="prog-chip" title="' + esc(p.activities) + '">' +
        (i === 0 ? '<b>' : '') + esc(p.name) + (i === 0 ? '</b>' : '') + ' ' + settingBadge(p.setting) +
        '<small>' + p.minutes + '분 · ' + esc(p.difficulty) + '</small>' +
        (swap ? '<small class="swap">↳ ' + esc(p.indoorAlt) + '</small>' : '') +
        '</span>';
    }).join('');

    return '<article class="top-card' + (r.grade.key === 'g1' ? ' g1' : '') + (top ? ' is-top' : '') + '" id="card-' + f.id + '" data-card="' + f.id + '">' +
      '<div class="tc-head">' +
        '<span class="tc-rank r' + Math.min(r.order, 5) + '" aria-label="추천 ' + r.order + '순위">' + r.order + '</span>' +
        '<div class="tc-title-wrap">' +
          '<h3 class="tc-title">' + esc(f.name) +
            ' <span class="badge ' + (f.operator === '국립' ? 'national' : 'public') + '">' + esc(f.operator) + '</span>' +
          '</h3>' +
          '<p class="tc-sub">' +
            '<span class="grade-chip ' + r.grade.key + '"><i aria-hidden="true">' + r.grade.mark + '</i>' + r.grade.label + '</span>' +
            '<span>' + esc(f.sido) + ' ' + esc(f.sigungu) + '</span>' +
            '<span class="dotsep" aria-hidden="true">·</span>' +
            '<span>' + esc(f.org) + '</span>' +
          '</p>' +
        '</div>' +
        '<div class="tc-score"><b>' + round(r.total) + '</b><span>종합 적합도</span></div>' +
      '</div>' +
      '<div class="tc-flags">' + flags + '</div>' +
      ensCardHTML(f) +
      stackHTML(r) +
      '<div class="tc-progs"><span class="progs-cap">추천 프로그램</span>' + progs + '</div>' +
      '<p class="tc-reason">' + rs[0] + '</p>' +
      '<details class="tc-more"><summary>추천 근거 ' + rs.length + '개 · 시설 정보 펼치기</summary><ul>' +
        rs.slice(1).map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul></details>' +
      '<div class="tc-actions">' +
        '<button class="mini-btn" data-focus="' + f.id + '">지도에서 보기</button>' +
        '<button class="mini-btn primary" data-detail="' + f.id + '">상세 보기</button>' +
        '<a class="mini-btn" href="' + SOOPERANG + '" target="_blank" rel="noopener" title="숲나들e(숲e랑)에서 시설명으로 예약·시설 안내 확인">숲나들e 예약</a>' +
        '<a class="mini-btn" href="' + naverRoute(f) + '" target="_blank" rel="noopener" title="네이버 지도 길찾기">' + (f.lat == null ? '네이버 지도 검색' : '네이버 길찾기') + '</a>' +
      '</div>' +
    '</article>';
  }

  function renderResults() {
    var top = state.rank.top;
    el('#result-count').textContent = top.length > 1 ? 'TOP ' + top.length : (top.length === 1 ? '1곳' : '0곳');

    el('#summary').innerHTML = D.summaryLine(state.rank.ranked, state, {
      region: state.region,
      purpose: PURPOSES[state.purpose].label,
      walk: WALK_PREFS[state.walk].label,
      pm: PM_LEVELS[state.env.pm].label
    });

    el('#purpose-evidence').innerHTML =
      purposeEvidenceBadge(state.purpose) + ' ' + esc(PURPOSE_EVIDENCE[state.purpose].desc) + '. 현재 점수는 모두 ' + DEMO + '입니다.';

    el('#results').innerHTML = top.length
      ? top.map(cardHTML).join('')
      : '<p class="empty-state">이 조건에 맞는 시설이 없습니다. 시설 유형을 더 고르거나 허용 이동 시간을 늘려 보세요.</p>';

    var foot = [];
    if (state.rank.excluded.length) {
      foot.push('허용 이동 시간(편도 ' + state.maxHours + '시간) 초과로 <b>' + state.rank.excluded.length + '곳</b>을 목록에서 제외했습니다 — ' +
        state.rank.excluded.slice(0, 8).map(function (x) { return esc(x.forest.short) + '(' + x.region.hours + '시간)'; }).join(', ') +
        (state.rank.excluded.length > 8 ? ' 외 ' + (state.rank.excluded.length - 8) + '곳' : '') + '.');
    }
    foot.push('평가 대상 ' + state.rank.all.length + '곳 중 상위 ' + TOP_N + '곳입니다. 이동 시간은 출발 권역과 시설 권역 사이의 대표값이라 같은 권역 안 시설끼리는 차이가 없습니다.');
    foot.push('1~5번은 순서일 뿐, ◎(비슷하게 잘 맞음) 안에서는 시연값의 불확실성 때문에 순서 차이를 구분할 수 없습니다.');
    el('#list-foot').innerHTML = foot.join(' ');

    renderRail();
  }

  function renderRail() {
    el('#rail-cond').innerHTML =
      esc(state.region) + ' 출발 · <b>' + esc(PURPOSES[state.purpose].label) + '</b><br />' +
      state.env.temp + '℃ · 습도 ' + state.env.humidity + '% · PM2.5 ' + PM_LEVELS[state.env.pm].label +
      (state.env.rain ? ' · 강수' : '') +
      (state.maxHours ? ' · 편도 ' + state.maxHours + 'h 이내' : '');
    el('#rail-list').innerHTML = state.rank.top.map(function (r) {
      return '<li><button class="rail-item" data-goto="' + r.forest.id + '" data-hover="' + r.forest.id + '" title="' + esc(r.forest.name + ' · ' + r.grade.label) + '">' +
        '<span class="ri-rank r' + Math.min(r.order, 5) + '">' + r.order + '</span>' +
        '<span class="ri-name">' + esc(r.forest.short) + '</span>' +
        '<span class="ri-score">' + round(r.total) + '</span>' +
        '</button></li>';
    }).join('');
  }

  function renderPending() {
    var box = el('#pending-list');
    if (!box) return;
    var counts = P.countByType(ALL);
    var meta = (typeof EXTRA_META !== 'undefined') ? EXTRA_META : {};
    var html = P.TYPE_KEYS.map(function (k) {
      var n = counts[k] || 0;
      var curated = ALL.filter(function (f) { return f.type === k && f.profileLevel !== 'type'; }).length;
      return '<li><b><i class="type-dot" style="background:' + TYPE_COLOR[k] + '"></i>' + esc(P.TYPES[k].label) + ' ' + n + '곳</b>' +
        '<span class="paddr">' + '상세 프로필 ' + curated + '곳 · 유형 기본값 ' + (n - curated) + '곳' + '</span>' +
        '</li>';
    }).join('');
    var noCoord = ALL.filter(function (f) { return !f.mappable && f.lat == null; });
    if (noCoord.length) {
      html += '<li class="unknown"><b>좌표 미확보 ' + noCoord.length + '곳</b><span class="paddr">추천 목록에는 나오지만 지도에는 표시하지 않습니다 — ' +
        noCoord.map(function (f) { return esc(f.short); }).join(', ') + '</span></li>';
    }
    (meta.excluded || []).forEach(function (x) {
      html += '<li class="unknown"><b>제외: ' + esc(x.name) + '</b><span class="paddr">' + esc(x.reason) + '</span></li>';
    });
    if (meta.scope) html = '<li><b>추천 범위</b><span class="paddr">' + esc(meta.scope) + '</span></li>' + html;
    box.innerHTML = html;
  }

  /* =========================================================================
     6. 연구자 모드
     ========================================================================= */
  function updateWeightsUI() {
    var n = D.normalizeWeights(state.weights);
    var letters = ['weather', 'region', 'stand', 'purpose'];
    letters.forEach(function (k) {
      var out = el('#rw-' + k + '-out');
      var input = el('#rw-' + k);
      if (input && Number(input.value) !== Number(state.weights[k])) input.value = state.weights[k];
      if (out) out.textContent = Math.round(n[k] * 100) + '%';
      fillRange('#rw-' + k);
    });
    el('#rh-formula').innerHTML = 'S = ' + n.weather.toFixed(2) + '·W + ' + n.region.toFixed(2) + '·R + ' +
      n.stand.toFixed(2) + '·S<sub>stand</sub> + ' + n.purpose.toFixed(2) + '·P';

    var modalNums = { 'w-w': n.weather, 'w-r': n.region, 'w-s': n.stand, 'w-p': n.purpose };
    Object.keys(modalNums).forEach(function (id) {
      var node = el('#' + id);
      if (node) node.textContent = modalNums[id].toFixed(2);
    });

    var s = D.sensitivity(model, state, TOP_N);
    var box = el('#wt-sensitivity');
    if (s.same) {
      box.className = 'wt-sens same';
      box.innerHTML = '<b>기본 가중치와 TOP ' + TOP_N + '가 같습니다.</b> 이 조건에서는 가중치를 조금 바꿔도 추천이 흔들리지 않습니다.';
    } else {
      var entered = s.entered.map(function (id) {
        var f = byId(id);
        return f ? esc(f.short) : id;
      }).join(', ');
      var left = s.left.map(function (id) {
        var f = byId(id);
        return f ? esc(f.short) : id;
      }).join(', ');
      box.className = 'wt-sens changed';
      box.innerHTML = '<b>기본 가중치 대비 TOP ' + TOP_N + ' 중 ' + s.changed + '곳이 바뀌었습니다.</b>' +
        '<span class="sens-in">들어온 곳: ' + entered + '</span>' +
        '<span class="sens-out">빠진 곳: ' + left + '</span>';
    }

    var hint = el('#cond-hint');
    if (state.weightsTouched) {
      hint.textContent = '가중치 조정됨 · TOP5 변동 ' + s.changed + '곳';
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }
  }

  function setWeights(w, touched) {
    state.weights = { weather: w.weather, region: w.region, stand: w.stand, purpose: w.purpose };
    state.weightsTouched = touched !== false;
    update(false);
  }

  /* =========================================================================
     7. 지도 (카카오 지도 JavaScript SDK)
     ========================================================================= */
  var map = null;
  var markers = {};
  var popupOverlay = null;
  var lastOverlayClick = 0;

  function kakaoSdk() {
    return typeof kakao !== 'undefined' && kakao.maps && typeof kakao.maps.load === 'function' ? kakao.maps : null;
  }

  function initMap() {
    var km = kakaoSdk();
    if (!km) { renderMapFallback(); return; }
    km.load(function () {
      try {
        if (typeof km.Map !== 'function') { renderMapFallback(); return; }
        buildMap();
        renderMap();
        fitKorea();
      } catch (e) {
        if (window.console && console.error) console.error('[숲결] 지도 초기화 실패', e);
        renderMapFallback();
      }
    });
  }

  function buildMap() {
    var km = kakaoSdk();
    map = new km.Map(el('#map'), {
      center: new km.LatLng(36.1, 127.8),
      level: 9,
      scrollwheel: false,
      draggable: true
    });
    map.addControl(new km.ZoomControl(), km.ControlPosition.BOTTOM_RIGHT);
    km.event.addListener(map, 'click', function () {
      if (Date.now() - lastOverlayClick < 260) return;
      closePopup();
    });
    window.addEventListener('resize', function () { if (map) map.relayout(); });
  }

  function centerOf(b) {
    var km = kakaoSdk();
    var sw = b.getSouthWest(), ne = b.getNorthEast();
    return new km.LatLng((sw.getLat() + ne.getLat()) / 2, (sw.getLng() + ne.getLng()) / 2);
  }

  function boundsOf(pts) {
    var km = kakaoSdk();
    var b = new km.LatLngBounds();
    pts.forEach(function (p) { b.extend(new km.LatLng(p[0], p[1])); });
    return b;
  }

  function fitToBounds(b, maxLevel) {
    if (!map || !b) return;
    var limit = Math.min(maxLevel || 12, 14);
    var sw = b.getSouthWest(), ne = b.getNorthEast();
    map.setCenter(centerOf(b));
    var lv = limit;
    try {
      var proj = map.getProjection();
      var p1 = proj.containerPointFromCoords(sw);
      var p2 = proj.containerPointFromCoords(ne);
      var box = el('#map');
      var w = Math.abs(p2.x - p1.x), h = Math.abs(p2.y - p1.y);
      var ratio = Math.max(w / (box.clientWidth * 0.86 || 1), h / (box.clientHeight * 0.86 || 1), 1);
      lv = map.getLevel() + Math.ceil(Math.log(ratio) / Math.LN2);
    } catch (e) {
      lv = limit;
    }
    map.setLevel(Math.min(Math.max(1, lv), limit));
  }

  function fitKorea() {
    if (!map) return;
    fitToBounds(boundsOf(ALL.filter(function (f) { return f.lat != null && f.lng != null; }).map(function (f) { return [f.lat, f.lng]; })), 14);
  }

  function makeNode(html) {
    var d = document.createElement('div');
    d.innerHTML = String(html).trim();
    return d.firstElementChild;
  }

  function pinHTML(r, isTop) {
    if (!isTop) return '<span class="pin rest typed" style="--tc:' + (TYPE_COLOR[r.forest.type] || '#777') + '"></span>';
    var n = Math.min(r.order, 5);
    return '<span class="kpin"><span class="pin rank r' + n + '"><span>' + r.order + '</span></span></span>';
  }

  function popupContent(r) {
    var f = r.forest;
    var prog = model.pickPrograms(f, state);
    var node = makeNode('<div class="kpop-wrap"><div class="kpop">' +
      '<button class="kpop-close" type="button" aria-label="닫기">×</button>' +
      '<div class="pop-name"><span class="pop-rank r' + Math.min(r.order, 5) + '">' + r.order + '</span>' + esc(f.name) + ' <small>' + r.grade.label + '</small></div>' +
      '<div class="pop-meta">' + esc(typeLabel(f)) + ' · ' + esc(f.sido) + ' ' + esc(f.sigungu) + ' · 종합 <span class="pop-score">' + round(r.total) + '점</span></div>' +
      '<div class="pop-meta">' + prog.badge + ' · 추천 프로그램: ' + esc(prog.items[0] ? prog.items[0].name : '-') + '</div>' +
      '<div class="pop-actions">' +
        '<button class="pop-btn" type="button" data-card>카드에서 보기</button>' +
        '<button class="pop-btn ghost" type="button" data-detail>상세 보기</button>' +
        '<a class="pop-btn ghost" href="' + naverRoute(f) + '" target="_blank" rel="noopener">네이버 길찾기</a>' +
      '</div>' +
    '</div></div>');
    node.querySelector('.kpop-close').addEventListener('click', closePopup);
    node.querySelector('[data-card]').addEventListener('click', function () { focusForest(f.id, false); });
    node.querySelector('[data-detail]').addEventListener('click', function () { openDetailModal(f.id); });
    return node;
  }

  function renderMap() {
    if (!map) return;
    var km = kakaoSdk();
    closePopup();
    Object.keys(markers).forEach(function (k) {
      if (markers[k].overlay) markers[k].overlay.setMap(null);
      delete markers[k];
    });

    state.rank.all.forEach(function (r) {
      var f = r.forest;
      if (f.lat == null || f.lng == null) return;   // 좌표 미확보 시설은 목록에만
      var isTop = r.graded && r.order <= TOP_N;
      var position = new km.LatLng(f.lat, f.lng);
      var node = makeNode(pinHTML(r, isTop));
      node.style.cursor = 'pointer';
      node.setAttribute('title', f.name + (r.graded ? ' (' + round(r.total) + '점)' : ' (이동시간 초과)'));
      if (isTop) node.classList.add('is-top');
      node.addEventListener('click', function (ev) {
        ev.stopPropagation();
        lastOverlayClick = Date.now();
        if (isTop) { map.panTo(position); openPopup(r); focusCard(f.id, false); }
        else openDetailModal(f.id);
      });
      node.addEventListener('mouseenter', function () { setCardHover(f.id, true); });
      node.addEventListener('mouseleave', function () { setCardHover(f.id, false); });
      var overlay = new km.CustomOverlay({
        position: position,
        content: node,
        xAnchor: 0.5,
        yAnchor: isTop ? 1 : 0.5,
        zIndex: isTop ? 1000 - r.order : 10,
        clickable: true
      });
      overlay.setMap(map);
      markers[f.id] = { overlay: overlay, node: node, position: position, result: r };
    });

  }

  function openPopup(r) {
    if (!map) return;
    var km = kakaoSdk();
    var m = markers[r.forest.id];
    if (!m) return;
    closePopup();
    popupOverlay = new km.CustomOverlay({
      position: m.position, content: popupContent(r), xAnchor: 0.5, yAnchor: 1, zIndex: 3000, clickable: true
    });
    popupOverlay.setMap(map);
  }

  function closePopup() {
    if (popupOverlay) { popupOverlay.setMap(null); popupOverlay = null; }
  }

  function focusOnForest(id, nearestLevel) {
    var m = markers[id];
    if (!m || !map) return null;
    var lv = Math.min(map.getLevel(), nearestLevel);
    map.setLevel(lv);
    map.panTo(m.position);
    return m;
  }

  function renderMapFallback() {
    var box = el('#map');
    box.innerHTML = '<div class="map-fallback">' +
      '<span class="fb-note">지도 라이브러리를 불러오지 못해 좌표 기반 간이 지도로 표시합니다.</span>' +
      state.rank.all.filter(function (r) { return r.forest.lat != null && r.forest.lng != null; }).map(function (r) {
        var f = r.forest;
        var isTop = r.graded && r.order <= TOP_N;
        var x = ((f.lng - 125.6) / (129.6 - 125.6)) * 100;
        var y = ((38.4 - f.lat) / (38.4 - 33.1)) * 100;
        return '<span class="fb-dot ' + (isTop ? 'top' : 'typed') + '" style="left:' + x + '%;top:' + y + '%;' + (isTop ? '' : '--tc:' + (TYPE_COLOR[f.type] || '#777')) + '" title="' + esc(f.name + ' · ' + typeLabel(f)) + '">' + (isTop ? r.order : '') + '</span>';
      }).join('') +
      '</div>';
  }

  /* 카드 ↔ 마커 하이라이트 */
  function setCardHover(id, on) {
    var card = el('#card-' + id);
    var m = markers[id];
    if (m && m.node) m.node.classList.toggle('is-hl', !!on);
    if (card) card.classList.toggle('is-hover', !!on);
    var rail = el('[data-hover="' + id + '"]');
    if (rail) rail.classList.toggle('is-hover', !!on);
  }

  function setMarkerHover(id, on) {
    var m = markers[id];
    if (m && m.node) m.node.classList.toggle('is-hl', !!on);
  }

  function focusCard(id, scroll) {
    var card = el('#card-' + id);
    if (!card) return;
    els('.top-card').forEach(function (c) { c.classList.remove('is-active'); });
    card.classList.add('is-active');
    if (scroll) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(function () { card.classList.remove('is-active'); }, 2600);
  }

  /* 카드에서 '지도에서 보기' */
  function focusForest(id, openDetail) {
    var ff = byId(id);
    if (ff && (ff.lat == null || ff.lng == null)) { openDetailModal(id); return; }
    if (state.view === 'map' || window.innerWidth <= 900) setView('map');
    var m = focusOnForest(id, 7);
    if (m && m.result && m.result.graded) openPopup(m.result);
    if (openDetail) openDetailModal(id);
    else focusCard(id, state.view === 'list');
  }

  /* 모바일 목록/지도 전환 */
  function setView(v) {
    if (v === state.view) return;
    state.view = v;
    el('#workbench').dataset.view = v;
    els('.vt-btn').forEach(function (b) {
      var on = b.dataset.view === v;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    if (v === 'map' && map) setTimeout(function () { map.relayout(); }, 60);
  }

  /* =========================================================================
     8. 상세 모달
     ========================================================================= */
  function weatherNotesHTML(f) {
    var env = state.env;
    var eff = model.effectiveTemp(f, env);
    var notes = [];
    if (env.temp >= 26) {
      notes.push('<div class="wnote hot"><b>고온 시</b>체감 ' + eff.toFixed(1) + '℃ · 수관울폐도 ' + esc(f.canopy || '미상') + '의 차광과 계곡·실내 휴식 동선을 활용하세요. 한낮(12~15시) 장거리 코스는 피하는 것이 좋습니다.</div>');
    } else if (eff <= 12) {
      notes.push('<div class="wnote"><b>서늘한 시기</b>숲 체감 ' + eff.toFixed(1) + '℃로 도심보다 낮습니다. 겹겹이 입고 장갑을 준비하며, 긴 코스보다 1시간 안팎의 짧은 숲길을 권합니다.</div>');
    } else if (eff <= 26) {
      notes.push('<div class="wnote"><b>활동 적정</b>숲 체감 ' + eff.toFixed(1) + '℃로 걷기·명상에 적정한 기온입니다. 1~2시간 숲길 활동에 적합합니다.</div>');
    } else {
      notes.push('<div class="wnote hot"><b>더운 시기</b>숲 체감 ' + eff.toFixed(1) + '℃로 높습니다. 이른 아침·저녁 위주로 짧게 걷고 물을 자주 마시세요.</div>');
    }
    if (env.pm === 'bad') {
      notes.push('<div class="wnote dust"><b>미세먼지 나쁨</b>' + f.indoorFacilities + ' 중심으로 실내 프로그램을 선택하고, 실외 활동은 1시간 이내로 줄이세요. 마스크(KF80 이상)를 준비하세요.</div>');
    } else if (env.rain) {
      notes.push('<div class="wnote rain"><b>강수·강풍</b>실내 대체 역량 ' + f.shelter + '점. 데크 미끄럼·낙엽 미끄러짐에 유의하고, 실내 프로그램(' + (f.programs.filter(function (p) { return p.setting !== '실외'; }).map(function (p) { return p.name; }).join(', ') || '운영 여부 확인') + ')으로 전환하세요.</div>');
    } else {
      notes.push('<div class="wnote"><b>건조·화기</b>습도 ' + env.humidity + '%. 목재 데크와 낙엽이 많은 구간에서는 취사·화기 사용이 금지되며, 수분 섭취를 자주 하세요.</div>');
    }
    notes.push('<p class="ev-note">유의사항 문구와 기준 온도는 ' + DEMO + '이며, 서비스 공개 전 발주기관 검토를 거칩니다.</p>');
    return notes.join('');
  }

  var TAG_LABEL = { stress: '스트레스', sleep: '수면', respiratory: '맑은 공기·호흡', family: '가족·시니어', vitality: '활력' };

  function openDetailModal(id) {
    var r = state.results.filter(function (x) { return x.forest.id === id; })[0] ||
      state.rank.excluded.filter(function (x) { return x.forest.id === id; })[0];
    if (!r) return;
    var f = r.forest;
    var prog = model.pickPrograms(f, state);
    var rs = D.reasons(r, prog, state, { purposes: PURPOSES, walkLabel: WALK_PREFS[state.walk].label, demoTag: DEMO });
    var c = D.contributions(r, state.weights);

    var speciesHTML = (f.species || []).length ? f.species.map(function (s) {
      return '<div class="species-row"><span>' + esc(s.name) + '</span>' +
        '<span class="species-track"><span class="species-fill" style="width:' + s.pct + '%"></span></span>' +
        '<span class="species-val">' + s.pct + '%</span></div>';
    }).join('') : '<p class="ev-note">임상도(수종 구성) 정보는 아직 구축하지 않았습니다.' +
      (f.treeCover != null ? ' 반경 1 km 수관 피복률은 <b>' + f.treeCover + '%</b>입니다(ESA WorldCover 2021).' : '') + '</p>';

    var programsHTML = f.programs.map(function (p) {
      return '<div class="prog-item">' +
        '<div class="pi-top"><span class="pi-name">' + esc(p.name) + '</span>' +
        '<span class="pi-meta">' + settingBadge(p.setting) + '<span>' + p.minutes + '분</span><span>난이도 ' + esc(p.difficulty) + '</span><span>' + esc(p.target) + '</span></span></div>' +
        '<div class="pi-act">' + esc(p.activities) + '</div>' +
        '<div class="pi-tags">목적 태그 ' + p.tags.map(function (t) { return '<span class="tag">' + (TAG_LABEL[t] || t) + '</span>'; }).join('') + '</div>' +
        '<div class="pi-alt">↳ 악천후 대체: ' + (p.indoorAlt ? esc(p.indoorAlt) : (p.setting === '실외' ? '<span class="missing">미정(자료 확인 필요)</span>' : '해당 없음(실내·실내외 프로그램)')) + '</div>' +
      '</div>';
    }).join('');

    el('#detail-body').innerHTML =
      '<div class="detail-hero">' +
        '<div>' +
          '<p class="eyebrow">' + esc(typeLabel(f)) + ' · ' + esc(f.region) + ' · ' + esc(f.operator) + '</p>' +
          '<h2 id="detail-title">' + esc(f.name) + '</h2>' +
          '<p class="addr">' + esc(f.address || '주소 미확보') + (f.phone ? ' · ' + esc(f.phone) : '') + '</p>' +
          '<div class="tags" style="margin-top:8px">' +
            '<span class="tag env">' + esc(f.elevation.range) + '</span>' +
            '<span class="tag env">' + esc(f.terrain) + ' 지형</span>' +
            '<span class="tag env">' + esc(f.access) + '</span>' +
            (f.forestType && f.forestType !== '미상' ? '<span class="tag stand">' + esc(f.forestType) + '</span>' : '') +
            (f.profileLevel === 'type' ? '<span class="ev-badge ev-typed">유형 기본값</span>' : '') +
            (f.barrierFree ? '<span class="tag env">무장애 데크로드</span>' : '') +
          '</div>' +
        '</div>' +
        '<div class="detail-score"><b>' + round(r.total) + '<span>점</span></b>' +
          '<span>' + (r.graded ? '종합 적합도 · 추천 ' + r.order + '순위' : '이동시간 초과로 목록 제외') + '</span></div>' +
      '</div>' +

      '<div class="detail-axes">' + c.rows.map(function (a) {
        return '<div class="daxis"><span class="daxis-key ' + a.key + '">' + a.letter + '</span>' +
          '<b>' + a.value.toFixed(1) + '</b><small>' + round(a.score) + '점 × ' + Math.round(a.weight * 100) + '%</small></div>';
      }).join('') + '</div>' +

      '<div class="detail-facts">' +
        '<dl class="fact"><dt>운영 주체</dt><dd>' + esc(f.operator) + ' · ' + esc(f.org) + '</dd></dl>' +
        '<dl class="fact"><dt>면적</dt><dd>' + esc(f.area) + '</dd></dl>' +
        '<dl class="fact"><dt>표고 / 지형</dt><dd>' + (f.elevation.base == null ? '표고 미확보' : f.elevation.base + 'm') + ' · ' + esc(f.terrain) + '</dd></dl>' +
        '<dl class="fact"><dt>접근성</dt><dd>' + esc(f.access) + ' · ' + esc(state.region) + '에서 ' + r.region.hours + '시간(권역 대표값)</dd></dl>' +
        '<dl class="fact"><dt>운영 시기</dt><dd>' + esc(f.seasons) + '</dd></dl>' +
        '<dl class="fact"><dt>실내 시설</dt><dd>' + esc(f.indoorFacilities) + '</dd></dl>' +
        '<dl class="fact"><dt>무장애 여부</dt><dd>' + (f.barrierFree ? '있음 · ' + esc(f.barrierNote) : '미확인') + '</dd></dl>' +
        '<dl class="fact"><dt>근거 수준</dt><dd>' + EVIDENCE_LEVELS[f.evidence].label + (f.facilityId ? ' · 시설ID ' + f.facilityId : '') +
          (f.profileLevel === 'type' && f.evidence !== 'typed' ? ' · ' + EVIDENCE_LEVELS.typed.label : '') + '</dd></dl>' +
        (f.treeCover != null ? '<dl class="fact"><dt>수관 피복률</dt><dd>반경 1 km ' + f.treeCover + '% (ESA WorldCover 2021)</dd></dl>' : '') +
      '</div>' +
      (f.mapNote ? '<p class="ev-note">시설 대응 메모: ' + esc(f.mapNote) + '</p>' : '') +
      '<p class="ev-note">' + (f.profileLevel === 'type'
        ? EVIDENCE_LEVELS.typed.desc
        : EVIDENCE_LEVELS[f.evidence].desc + ' 지형·접근성·무장애·실내 시설은 기관 공개자료 기준이며, 지형 구분은 착수 후 수치표고모형 경사로 다시 산출합니다.') + '</p>' +
      '<p style="font-size:12.6px;color:var(--ink-soft);line-height:1.75">' + esc(f.feature) + '</p>' +

      '<section class="detail-section">' +
        '<h3>임상도 상세 <span class="num">주임상 ' + esc(f.forestType || '미상') + (f.ageClass ? ' · ' + esc(f.ageClass) : '') + ' · 울폐도 ' + esc(f.canopy || '미상') + '</span></h3>' +
        '<div class="detail-two"><div><div class="species">' + speciesHTML + '</div></div>' +
        '<div><p style="font-size:11.6px;color:var(--muted);margin-bottom:6px">기대 치유 인자</p>' +
        '<div class="chip-row">' + (f.factors || []).map(function (x) { return '<span class="tag env">' + esc(x) + '</span>'; }).join('') + '</div>' +
        (f.profileLevel === 'type' ? '<p class="ev-note">기대 치유 인자는 시설 유형의 일반값입니다.</p>' : '') +
        '<p class="ev-note"><b>피톤치드 근거 수준</b> ' + (PHYTONCIDE_EVIDENCE[f.phyto] || '') + ' ' + PHYTONCIDE_EVIDENCE.common + ' 음이온 측정자료는 확인하지 못했습니다.</p>' +
        '<p style="font-size:11.6px;color:var(--muted);margin:12px 0 6px">지형 · 접근</p>' +
        '<p style="font-size:12px;color:var(--ink-soft);line-height:1.65">' + esc(f.terrainNote) + '<br />' + (f.barrierFree ? '무장애: ' + esc(f.barrierNote) : '무장애 데크로드 미확인') + '</p></div></div>' +
      '</section>' +

      '<section class="detail-section">' +
        '<h3>치유 프로그램 전체 <span class="num">' + f.programs.length + '개 · 현재 조건 추천 ' + prog.items.map(function (p) { return esc(p.name); }).join(', ') + '</span></h3>' +
        '<div class="prog-table">' + programsHTML + '</div>' +
      '</section>' +

      '<section class="detail-section"><h3>추천 근거</h3><ul class="reason" style="border:0;padding:0">' +
        rs.map(function (t) { return '<li style="font-size:12.2px;color:var(--ink-soft);line-height:1.65;padding-left:16px;position:relative">' + t + '</li>'; }).join('') +
      '</ul></section>' +

      ((f.source && f.source.length) ? '<section class="detail-section"><h3>자료 출처</h3><ul class="source-list">' +
        f.source.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></section>' : '') +

      '<section class="detail-section"><h3>기상 조건별 유의사항</h3>' +
        '<div class="weather-notes">' + weatherNotesHTML(f) + '</div>' +
        '<ul class="caution-list" style="margin-top:12px">' + f.cautions.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' +
      '</section>' +

      ensSectionHTML(f) +

      '<div class="detail-actions">' +
        (f.lat != null ? '<button class="mini-btn primary" data-mapfocus="' + f.id + '">지도에서 위치 보기</button>' : '') +
        '<a class="mini-btn" href="' + naverRoute(f) + '" target="_blank" rel="noopener">' + (f.lat == null ? '네이버 지도 검색' : '네이버 지도 길찾기') + '</a>' +
        '<a class="mini-btn" href="' + SOOPERANG + '" target="_blank" rel="noopener">숲나들e 예약</a>' +
        (f.homepage ? '<a class="mini-btn" href="' + f.homepage + '" target="_blank" rel="noopener">기관 홈페이지</a>' : '') +
        '<button class="mini-btn" data-close>닫기</button>' +
      '</div>';
    openModal('#modal-detail');
  }

  /* =========================================================================
     9. 모달 제어
     ========================================================================= */
  var lastFocus = null;
  function openModal(sel) {
    lastFocus = document.activeElement;
    var m = el(sel);
    m.hidden = false;
    document.body.style.overflow = 'hidden';
    var btn = m.querySelector('.modal-close');
    if (btn) btn.focus({ preventScroll: true });
  }
  function closeModal(sel) {
    var m = el(sel);
    m.hidden = true;
    if (!els('.modal:not([hidden])').length) document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  /* =========================================================================
     10. 업데이트 파이프라인
     ========================================================================= */
  var rafId = null;

  function scheduleUpdate() {
    if (rafId) return;
    rafId = requestAnimationFrame(function () { rafId = null; update(false); });
  }

  function update() {
    compute();
    renderRefBadge();
    renderBanner();
    syncControls();
    renderResults();
    renderMap();
    updateWeightsUI();
    renderEnsResearch();
  }

  /* 시나리오 적용 */
  function applyScenario(key) {
    var s = D.scenarioByKey(key);
    if (!s) return;
    if (s.key === 'live') {
      if (!state.live) {
        /* 자료를 아직 못 읽었으면 쾌적으로 두고 안내한다 */
        state.scenario = 'comfort';
        setEnv(D.scenarioByKey('comfort').env, 'comfort');
        return;
      }
      state.scenario = 'live';
      setEnv({
        temp: state.live.temp, humidity: state.live.humidity, pm: state.live.pm,
        pmValue: state.live.pmValue == null ? null : Math.round(state.live.pmValue),
        rain: state.live.rain, wind: state.live.wind
      }, 'live');
      return;
    }
    state.scenario = s.key;
    setEnv(s.env, s.key);
  }

  function setEnv(env, scenario) {
    state.env = { temp: env.temp, humidity: env.humidity, pm: env.pm, pmValue: env.pmValue == null ? null : env.pmValue, rain: !!env.rain, wind: env.wind };
    state.scenario = scenario;
    update();
  }

  /* =========================================================================
     11. 이벤트
     ========================================================================= */
  function bindEvents() {
    document.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest) return;
      var t = e.target.closest('[data-type],[data-region],[data-purpose],[data-walk],[data-hours],[data-pm],[data-scenario],[data-detail],[data-focus],[data-goto],[data-close],[data-weights],[data-view],[data-mapfocus],[data-weather-open]');
      if (!t) return;

      if (t.dataset.type) {
        if (t.disabled) return;
        if (t.dataset.type === 'all') state.types = [];
        else {
          var i = state.types.indexOf(t.dataset.type);
          if (i >= 0) state.types.splice(i, 1); else state.types.push(t.dataset.type);
        }
        update();
      }
      else if (t.dataset.region) { state.region = t.dataset.region; update(); }
      else if (t.dataset.purpose) { state.purpose = t.dataset.purpose; update(); }
      else if (t.dataset.walk) { state.walk = t.dataset.walk; update(); }
      else if (t.dataset.hours) { state.maxHours = t.dataset.hours === 'all' ? null : Number(t.dataset.hours); update(); }
      else if (t.dataset.pm) { state.env.pm = t.dataset.pm; state.env.pmValue = null; state.scenario = null; update(); }
      else if (t.dataset.scenario) { applyScenario(t.dataset.scenario); }
      else if (t.dataset.detail) { openDetailModal(t.dataset.detail); }
      else if (t.dataset.goto) { focusForest(t.dataset.goto, false); }
      else if (t.dataset.focus) { focusForest(t.dataset.focus, false); }
      else if (t.dataset.mapfocus) {
        closeModal('#modal-detail');
        setView('map');
        var m = focusOnForest(t.dataset.mapfocus, 6);
        if (m && m.result && m.result.graded) openPopup(m.result);
        if (window.innerWidth > 900) el('#map').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      else if (t.dataset.weights) {
        var w = t.dataset.weights.split(',').map(Number);
        setWeights({ weather: w[0], region: w[1], stand: w[2], purpose: w[3] }, true);
      }
      else if (t.dataset.view) { setView(t.dataset.view); }
      else if (t.hasAttribute('data-close')) {
        var modal = t.closest('.modal');
        if (modal) closeModal('#' + modal.id);
      }
    });

    /* 카드·순위 목록 hover → 마커 하이라이트 */
    ['mouseover', 'focusin'].forEach(function (evt) {
      el('#results').addEventListener(evt, function (e) {
        if (!e.target.closest) return;
        var c = e.target.closest('[data-card]');
        if (c) setCardHover(c.dataset.card, true);
      });
      el('#rail-list').addEventListener(evt, function (e) {
        if (!e.target.closest) return;
        var b = e.target.closest('[data-hover]');
        if (b) setMarkerHover(b.dataset.hover, true);
      });
    });
    ['mouseout', 'focusout'].forEach(function (evt) {
      el('#results').addEventListener(evt, function (e) {
        if (!e.target.closest) return;
        var c = e.target.closest('[data-card]');
        if (c) setCardHover(c.dataset.card, false);
      });
      el('#rail-list').addEventListener(evt, function (e) {
        if (!e.target.closest) return;
        var b = e.target.closest('[data-hover]');
        if (b) setMarkerHover(b.dataset.hover, false);
      });
    });

    /* 조건 바 상단 날씨 아이콘: 미세먼지 미니 토글 (위임 클릭은 공통 처리기가 맡는다) */

    if (el('#curated-only')) el('#curated-only').addEventListener('change', function (e) { state.curatedOnly = e.target.checked; update(); });

    el('#temp').addEventListener('input', function (e) { state.env.temp = Number(e.target.value); state.scenario = null; scheduleUpdate(); });
    el('#humidity').addEventListener('input', function (e) { state.env.humidity = Number(e.target.value); state.scenario = null; scheduleUpdate(); });
    el('#rain').addEventListener('change', function (e) {
      state.env.rain = e.target.checked;
      state.env.wind = e.target.checked ? Math.max(7, state.env.wind) : 2;
      state.scenario = null;
      update();
    });
    el('#wind-on').addEventListener('change', function (e) {
      state.env.wind = e.target.checked ? 9 : 2;
      state.scenario = null;
      update();
    });

    /* 연구자 모드 */
    el('#btn-research').addEventListener('click', function () {
      var btn = el('#btn-research');
      var body = el('#research-body');
      var open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      body.hidden = open;
      btn.classList.toggle('is-open', !open);
      if (!open) updateWeightsUI();
    });
    ['weather', 'region', 'stand', 'purpose'].forEach(function (k) {
      el('#rw-' + k).addEventListener('input', function (e) {
        state.weights[k] = Number(e.target.value);
        state.weightsTouched = true;
        update();
      });
    });
    el('#btn-wt-reset').addEventListener('click', function () {
      setWeights(D.DEFAULT_WEIGHTS, false);
    });

    /* 직접 조정 서랍 */
    el('#btn-weather-toggle').addEventListener('click', function () {
      var btn = el('#btn-weather-toggle');
      var drawer = el('#weather-drawer');
      var open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      btn.classList.toggle('is-open', !open);
      drawer.hidden = open;
    });

    /* 조건 초기화 */
    el('#btn-cond-reset').addEventListener('click', function () {
      state.region = '수도권';
      state.purpose = 'stress';
      state.walk = 'normal';
      state.maxHours = null;
      state.types = [];
      state.curatedOnly = false;
      state.weights = { weather: 32, region: 18, stand: 22, purpose: 28 };
      state.weightsTouched = false;
      applyScenario(state.live ? 'live' : 'comfort');
    });

    el('#btn-algo').addEventListener('click', function () { openModal('#modal-algo'); });
    el('#btn-about').addEventListener('click', function () { openModal('#modal-about'); });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var open = els('.modal:not([hidden])');
        if (open.length) closeModal('#' + open[open.length - 1].id);
      }
    });
  }

  /* =========================================================================
     12. 자료 읽기 · 시작
     ========================================================================= */
  function loadLiveEnv() {
    return fetch('data/env_today.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (json) {
        var live = D.envFromToday(json);
        if (live) state.live = live;
        if (ENS && json && json.ensemble) state.ensemble = ENS.index(json.ensemble);
        return live;
      })
      .catch(function (e) {
        if (window.console && console.warn) console.warn('[숲결] env_today 읽기 실패 — 실시간 프리셋은 쾌적값으로 대체합니다:', e.message);
        return null;
      });
  }

  function renderDemoParams() {
    var tb = el('#demo-params');
    if (!tb) return;
    tb.innerHTML = DEMO_PARAMS.map(function (d) {
      return '<tr><th scope="row">' + esc(d.name) + '</th><td>' + esc(d.value) + '</td><td>' + esc(d.plan) + '</td></tr>';
    }).join('');
  }

  function renderTypeLegend() {
    var box = el('#type-legend');
    if (!box) return;
    var counts = P.countByType(ALL);
    box.innerHTML = P.TYPE_KEYS.filter(function (k) { return counts[k]; }).map(function (k) {
      return '<span class="lg-item"><i class="type-dot" style="background:' + TYPE_COLOR[k] + '"></i>' + esc(P.TYPES[k].short) + '</span>';
    }).join('');
  }
  function renderCounts() {
    var n = ALL.length, c = ALL.filter(function (f) { return f.profileLevel !== 'type'; }).length;
    if (el('#hero-count')) el('#hero-count').textContent = n + '곳';
    if (el('#hero-total')) el('#hero-total').textContent = n;
    if (el('#hero-curated')) el('#hero-curated').textContent = c;
  }

  function init() {
    ALL = P.buildAll(FORESTS, typeof EXTRA_FACILITIES !== 'undefined' ? EXTRA_FACILITIES : []);
    model = D.createModel({
      forests: ALL,
      travelHours: TRAVEL_HOURS,
      purposes: PURPOSES,
      lapseRate: LAPSE_RATE
    });

    renderControls();
    renderTypeLegend();
    renderCounts();
    renderDemoParams();
    renderPending();
    compute();
    update();
    initMap();
    bindEvents();

    /* 실시간 프리셋: 자료를 읽어 라벨을 채운다(첫 화면은 쾌적으로 시작) */
    loadLiveEnv().then(function () {
      renderPresets();
      renderRefBadge();
      update();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
