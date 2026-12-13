// 실행: node tests/facility-profile.test.mjs
// v0.9 추천 대상 확대: data-expanded.js(공식 자료 기반 시설) + engine/facility-profile.js(유형 기본값)를 시험한다.
// 원칙: 확인하지 못한 좌표·등급은 비워 두고, 모든 시설에 출처가 있어야 하며, 유형 기본값이 상세 프로필보다 높게 매겨지지 않는다.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const D = require('../engine/demo-model.js');
const P = require('../engine/facility-profile.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const sb = {};
vm.createContext(sb);
vm.runInContext(
  read('data.js') + '\n' + read('data-expanded.js') +
  ';this.FORESTS=FORESTS;this.TRAVEL_HOURS=TRAVEL_HOURS;this.PURPOSES=PURPOSES;this.LAPSE_RATE=LAPSE_RATE;' +
  'this.EVIDENCE_LEVELS=EVIDENCE_LEVELS;this.REGIONS=REGIONS;this.EXTRA_FACILITIES=EXTRA_FACILITIES;this.EXTRA_META=EXTRA_META;',
  sb
);
const EXTRA = sb.EXTRA_FACILITIES;
const ALL = P.buildAll(JSON.parse(JSON.stringify(sb.FORESTS)), EXTRA);
const model = D.createModel({ forests: ALL, travelHours: sb.TRAVEL_HOURS, purposes: sb.PURPOSES, lapseRate: sb.LAPSE_RATE });
const BASE = {
  region: '수도권', purpose: 'stress', walk: 'normal', maxHours: null,
  env: { temp: 19, humidity: 50, pm: 'good', pmValue: null, rain: false, wind: 2 },
  weights: { weather: 32, region: 18, stand: 22, purpose: 28 }, types: []
};

let n = 0;
const t = (name, f) => { f(); n++; console.log('ok -', name); };

t('추가 시설: id 중복 없음, 유형이 정의돼 있고 출처가 하나 이상 있다', () => {
  const ids = new Set(sb.FORESTS.map((f) => f.id));
  for (const r of EXTRA) {
    assert.ok(!ids.has(r.id), '중복 id ' + r.id);
    ids.add(r.id);
    assert.ok(P.TYPES[r.type], r.id + ' 유형 ' + r.type);
    assert.ok(Array.isArray(r.source) && r.source.length > 0, r.id + ' 출처 없음');
    assert.ok(r.name && r.region, r.id + ' 이름·권역');
    assert.ok(sb.TRAVEL_HOURS[r.region], r.id + ' 권역이 이동시간 표에 없음: ' + r.region);
  }
});

t('좌표는 둘 다 있거나 둘 다 비어 있고, 있으면 국내 범위 안이다(만든 좌표 금지)', () => {
  for (const r of EXTRA) {
    const has = r.lat != null, hasLng = r.lng != null;
    assert.equal(has, hasLng, r.id);
    if (has) {
      assert.ok(r.lat > 33 && r.lat < 38.7 && r.lng > 124.5 && r.lng < 131, r.id + ' 좌표 범위');
    } else {
      assert.ok(r.address, r.id + ' 좌표가 없으면 주소라도 있어야 한다');
    }
  }
});

t('호텔은 4성 이상이고 자연환경 기준(수관 피복률 하한)을 통과한 곳만 들어간다', () => {
  const min = 77.6;
  for (const r of EXTRA.filter((x) => x.type === 'hotel')) {
    assert.ok(/^[45]성/.test(String(r.grade || '')), r.id + ' 등급 ' + r.grade);
    assert.ok(r.treeCover != null && r.treeCover >= min, r.id + ' 수관 피복 ' + r.treeCover);
  }
  for (const r of EXTRA.filter((x) => x.type === 'resort')) {
    assert.ok(r.treeCover != null && r.treeCover >= min, r.id + ' 수관 피복 ' + r.treeCover);
    assert.ok(r.source.length >= 2, r.id + ' 리조트는 치유 콘셉트 근거가 따로 있어야 한다');
  }
  assert.match(sb.EXTRA_META.stays_criteria.hotel_grade, /4성/);
});

t('buildAll: 상세 프로필 12곳은 그대로, 나머지는 유형 기본값으로 표시된다', () => {
  assert.equal(ALL.length, sb.FORESTS.length + EXTRA.length);
  const cur = ALL.filter((f) => f.profileLevel === 'curated');
  assert.equal(cur.length, sb.FORESTS.length);
  for (const f of ALL.filter((x) => x.profileLevel === 'type')) {
    assert.ok(f.programs.length > 0 && f.programs.every((p) => p.generic), f.id + ' 일반 활동 표시');
    assert.deepEqual(f.species, []);
    assert.equal(f.barrierFree, null);
  }
  assert.ok(sb.EVIDENCE_LEVELS.typed, 'EVIDENCE_LEVELS.typed');
});

t('유형 기본 목적 점수는 상세 프로필 시설의 중앙값을 넘지 않는다', () => {
  const base = P.curatedBase(sb.FORESTS);
  for (const f of ALL.filter((x) => x.profileLevel === 'type' && x.type !== 'hotel' && x.type !== 'resort')) {
    for (const k of Object.keys(base)) assert.ok(f.purpose[k] <= base[k], f.id + ' ' + k);
  }
});

t('모든 권역·목적·시나리오·보행 조건에서 점수가 숫자이고 순위가 연속이다', () => {
  for (const region of sb.REGIONS) for (const purpose of Object.keys(sb.PURPOSES))
    for (const sc of ['comfort', 'dust', 'storm']) for (const walk of ['normal', 'barrier', 'trek']) {
      const st = Object.assign({}, BASE, { region, purpose, walk, env: Object.assign({ pmValue: null }, D.scenarioByKey(sc).env) });
      const r = model.rank(st, { topN: 5 });
      assert.equal(r.all.length, ALL.length);
      for (const x of r.all) assert.ok(Number.isFinite(x.total), x.forest.id + ' ' + region + '/' + purpose + '/' + sc + '/' + walk);
      r.ranked.forEach((x, i) => assert.equal(x.order, i + 1));
    }
});

t('시설 유형 필터와 상세 프로필만 보기', () => {
  const rf = model.rank(Object.assign({}, BASE, { types: ['recreation_forest'] }), { topN: 5 });
  assert.equal(rf.all.length, ALL.filter((f) => f.type === 'recreation_forest').length);
  assert.ok(rf.top.every((x) => x.forest.type === 'recreation_forest'));
  const two = model.rank(Object.assign({}, BASE, { types: ['healing_center', 'forest_center'] }), { topN: 5 });
  assert.ok(two.all.every((x) => ['healing_center', 'forest_center'].includes(x.forest.type)));
  const cur = model.rank(Object.assign({}, BASE, { curatedOnly: true }), { topN: 5 });
  assert.equal(cur.all.length, sb.FORESTS.length);
});

t('카드 근거 문장은 수종 정보가 없는 시설에서도 깨지지 않는다', () => {
  const r = model.rank(Object.assign({}, BASE, { types: ['recreation_forest'] }), { topN: 5 });
  const x = r.top[0];
  const rs = D.reasons(x, model.pickPrograms(x.forest, BASE), BASE, { purposes: sb.PURPOSES, walkLabel: '보통', demoTag: '시연값' });
  assert.ok(rs.length >= 3);
  assert.ok(rs.every((s) => typeof s === 'string' && !/undefined|NaN/.test(s)), rs.join(' | '));
});

t('화면은 확대 목록(buildAll)을 쓰고, 좌표 없는 시설은 지도에서 건너뛴다', () => {
  const app = read('app.js'), html = read('index.html');
  assert.match(app, /P\.buildAll\(FORESTS/);
  assert.match(app, /forests: ALL/);
  assert.ok(!/PENDING_FACILITIES/.test(app), 'PENDING_FACILITIES 마커는 확대 목록으로 대체');
  assert.match(app, /lat == null \|\| f\.lng == null\) return;/);
  assert.match(html, /id="type-group"/);
  const order = ['data.js', 'data-expanded.js', 'engine/facility-profile.js', 'engine/demo-model.js', 'app.js']
    .map((s) => html.indexOf('src="' + s));
  order.forEach((i, k) => { assert.ok(i > 0, '스크립트 누락'); if (k) assert.ok(i > order[k - 1], '스크립트 순서'); });
});

console.log('\n' + n + '개 시험 통과 (facility-profile, 시설 ' + ALL.length + '곳)');
