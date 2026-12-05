// 실행: node tests/demo-model.test.mjs
// 화면(app.js)이 쓰는 4축 시연 엔진(engine/demo-model.js)을 직접 시험한다.
// 기존 엔진(engine/soopgyeol-engine.js) 시험과 별개이며, 이 파일이 깨지면 화면의 순위·막대·배너도 함께 깨진다.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const D = require('../engine/demo-model.js');
const j = (p) => JSON.parse(readFileSync(new URL('../data/' + p, import.meta.url)));

const sb = {};
vm.createContext(sb);
vm.runInContext(
  readFileSync(new URL('../data.js', import.meta.url), 'utf8') +
  ';this.FORESTS=FORESTS;this.TRAVEL_HOURS=TRAVEL_HOURS;this.PURPOSES=PURPOSES;this.LAPSE_RATE=LAPSE_RATE;',
  sb
);
const model = D.createModel({
  forests: sb.FORESTS, travelHours: sb.TRAVEL_HOURS, purposes: sb.PURPOSES, lapseRate: sb.LAPSE_RATE
});

const BASE = {
  region: '수도권', purpose: 'stress', walk: 'normal', maxHours: null,
  env: { temp: 19, humidity: 50, pm: 'good', rain: false, wind: 2 },
  weights: { weather: 32, region: 18, stand: 22, purpose: 28 }
};
const withEnv = (env) => Object.assign({}, BASE, { env });
const envOf = (key) => Object.assign({}, D.scenarioByKey(key).env);

let n = 0;
const t = (name, f) => { f(); n++; console.log('ok -', name); };

/* ── 1. 가중치 정규화 ── */
t('가중치 정규화: 어떤 값이든 합이 1이 되고 비율이 보존된다', () => {
  const a = D.normalizeWeights({ weather: 32, region: 18, stand: 22, purpose: 28 });
  assert.equal(+(a.weather + a.region + a.stand + a.purpose).toFixed(10), 1);
  assert.ok(Math.abs(a.weather - 0.32) < 1e-9);

  const b = D.normalizeWeights({ weather: 55, region: 10, stand: 10, purpose: 25 });
  assert.equal(+(b.weather + b.region + b.stand + b.purpose).toFixed(10), 1);
  assert.ok(b.weather > b.purpose && b.purpose > b.region);

  const zero = D.normalizeWeights({ weather: 0, region: 0, stand: 0, purpose: 0 });
  assert.equal(zero.sum, 1, '전부 0이어도 0으로 나누지 않는다');
});

t('기본 가중치는 0.32·W + 0.18·R + 0.22·S + 0.28·P 이다', () => {
  const n0 = D.normalizeWeights(D.DEFAULT_WEIGHTS);
  assert.deepEqual(
    [n0.weather, n0.region, n0.stand, n0.purpose].map((x) => +x.toFixed(2)),
    [0.32, 0.18, 0.22, 0.28]
  );
});

/* ── 2. 4축 기여도(누적 막대) ── */
t('축별 기여도: W·R·S·P 합이 종합점수이고 비중 합이 1이다', () => {
  const r = model.rank(BASE, { topN: 5 }).top[0];
  const c = D.contributions(r, BASE.weights);
  assert.deepEqual(c.rows.map((x) => x.letter), ['W', 'R', 'S', 'P']);
  const sum = c.rows.reduce((a, x) => a + x.value, 0);
  assert.ok(Math.abs(sum - r.total) < 1e-9, '기여도 합 = 종합점수');
  const share = c.rows.reduce((a, x) => a + x.share, 0);
  assert.ok(Math.abs(share - 1) < 1e-9, '비중 합 = 1');
  assert.ok(Math.abs(c.total - r.total) < 1e-9);
  c.rows.forEach((x) => {
    assert.ok(x.value >= 0 && x.value <= 100);
    assert.ok(x.score >= 0 && x.score <= 100);
  });
});

t('가중치를 바꾸면 기여도 분해가 함께 바뀐다(막대 재계산)', () => {
  const r = model.rank(BASE, { topN: 5 }).top[0];
  const c1 = D.contributions(r, BASE.weights);
  const c2 = D.contributions(r, { weather: 55, region: 10, stand: 10, purpose: 25 });
  assert.ok(c2.rows[0].value > c1.rows[0].value, '기상 가중치를 올리면 W 기여가 커진다');
  assert.ok(Math.abs(c2.total - r.total) > 0.01);
});

/* ── 3. 시나리오 프리셋 ── */
t('시나리오 프리셋: 오늘 기준(쾌적·실시간)·미세먼지 나쁨(PM2.5 68)·폭염·우천(31℃·강수)', () => {
  const keys = D.SCENARIO_PRESETS.map((s) => s.key);
  assert.deepEqual(keys, ['comfort', 'live', 'dust', 'storm']);
  const dust = D.scenarioByKey('dust');
  assert.equal(dust.env.pm, 'bad');
  assert.equal(dust.env.pmValue, 68);
  assert.match(dust.sub, /68/);
  const storm = D.scenarioByKey('storm');
  assert.equal(storm.env.temp, 31);
  assert.equal(storm.env.rain, true);
  assert.equal(D.scenarioByKey('comfort').env.pm, 'good');
  assert.equal(D.scenarioByKey('live').live, true);
});

t('시나리오를 바꾸면 순위와 실내 전환 배지가 실제로 달라진다', () => {
  const clear = model.rank(withEnv(envOf('comfort')), { topN: 5 });
  const dust = model.rank(withEnv(envOf('dust')), { topN: 5 });
  const storm = model.rank(withEnv(envOf('storm')), { topN: 5 });

  assert.equal(clear.top.length, 5);
  assert.equal(dust.top.length, 5);
  const scoreMoved = Math.abs(clear.top[0].total - dust.top[0].total) > 1;
  assert.ok(scoreMoved, '미세먼지 나쁨에서 1위 점수가 내려간다');

  const clearMode = D.weatherMode(envOf('comfort'));
  assert.equal(clearMode.mode, 'outdoor');
  assert.match(clearMode.badge, /야외 숲길/);

  const dustMode = D.weatherMode(envOf('dust'));
  assert.equal(dustMode.mode, 'indoor');
  assert.match(dustMode.badge, /실내 전환/);
  assert.ok(dustMode.triggers.some((x) => x.key === 'pm'));
  assert.match(dustMode.triggers[0].label, /68/, '배너에 실제 PM2.5 값이 보인다');

  const stormMode = D.weatherMode(envOf('storm'));
  assert.equal(stormMode.mode, 'indoor');
  const trig = stormMode.triggers.map((x) => x.key).sort();
  assert.deepEqual(trig, ['heat', 'rain', 'wind']);
  assert.ok(storm.top.some((r, i) => i > 0 && r.grade.key === 'g1') || storm.top.length === 5);
});

/* ── 4. env_today → 실시간 프리셋 ── */
t('env_today 스냅샷에서 전국 대표값을 계산한다(중앙값·PM 등급·강수 판정)', () => {
  const live = D.envFromToday(j('env_today.json'));
  assert.ok(live, 'env_today.json을 읽는다');
  assert.equal(live.sites, 44);
  assert.ok(live.temp >= -5 && live.temp <= 35);
  assert.ok(live.humidity >= 20 && live.humidity <= 100);
  assert.ok(['good', 'normal', 'bad'].includes(live.pm));
  assert.match(live.generatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  assert.equal(typeof live.rain, 'boolean');
  // 기준 시각 표기: 2026-12-05T11:39+09:00 → 2026-12-05 11:39
  assert.match(D.stamp(live.generatedAt), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const mode = D.weatherMode(live);
  assert.ok(mode.mode === 'indoor' || mode.mode === 'outdoor');
});

t('PM2.5 수치 → 등급 경계(15/35)와 빈 자료 처리', () => {
  assert.equal(D.pmLevelFromValue(0), 'good');
  assert.equal(D.pmLevelFromValue(15), 'good');
  assert.equal(D.pmLevelFromValue(16), 'normal');
  assert.equal(D.pmLevelFromValue(35), 'normal');
  assert.equal(D.pmLevelFromValue(36), 'bad');
  assert.equal(D.pmLevelFromValue(68), 'bad');
  assert.equal(D.pmLevelFromValue(null), null);
  assert.equal(D.envFromToday(null), null);
  assert.equal(D.envFromToday({ sites: {} }), null);
});

/* ── 5. 허용 이동 시간 필터 ── */
t('허용 이동 시간을 넘는 시설은 순위에서 빠지고 사유가 남는다', () => {
  const all = model.rank(BASE, { topN: 5 });
  assert.equal(all.excluded.length, 0);
  const tight = model.rank(Object.assign({}, BASE, { maxHours: 1.5 }), { maxHours: 1.5, topN: 5 });
  assert.ok(tight.excluded.length > 0);
  tight.excluded.forEach((r) => {
    assert.ok(r.region.hours > 1.5);
    assert.ok(/초과/.test(r.excludedReason));
    assert.equal(r.graded, false);
  });
  tight.ranked.forEach((r) => assert.ok(r.region.hours <= 1.5));
  assert.equal(tight.top.length, Math.min(5, tight.ranked.length));
  assert.ok(tight.top.every((r) => r.order <= tight.ranked.length));
});

/* ── 6. 등급(◎/○)과 순번 ── */
t('순번은 1부터 연속이고, 첫 시설과 5점 이내는 ◎로 묶인다', () => {
  const r = model.rank(BASE, { topN: 5 });
  r.ranked.forEach((x, i) => assert.equal(x.order, i + 1));
  r.ranked.forEach((x) => {
    const expected = r.best - x.total <= D.GRADE_GAP ? 'g1' : 'g2';
    assert.equal(x.grade.key, expected);
    assert.ok(x.total <= r.best + 1e-9);
  });
});

/* ── 7. 가중치 민감도(연구자 모드) ── */
t('민감도: 기본 가중치는 변동 0, 극단 가중치는 TOP5가 바뀐다', () => {
  const same = D.sensitivity(model, BASE, 5);
  assert.equal(same.changed, 0);
  assert.equal(same.same, true);

  const weatherHeavy = D.sensitivity(model, Object.assign({}, BASE, { weights: { weather: 55, region: 10, stand: 10, purpose: 25 } }), 5);
  assert.equal(weatherHeavy.changed, 1, '기상민감형에서 한 곳이 교체된다');
  assert.equal(weatherHeavy.entered.length, 1);
  assert.equal(weatherHeavy.left.length, 1);

  const purposeHeavy = D.sensitivity(model, Object.assign({}, BASE, { weights: { weather: 20, region: 10, stand: 10, purpose: 60 } }), 5);
  assert.ok(purposeHeavy.changed >= 1, '목적중심형에서도 순위가 흔들린다');

  D.WEIGHT_PRESETS.forEach((p) => {
    const sum = p.weights.weather + p.weights.region + p.weights.stand + p.weights.purpose;
    assert.ok(sum > 0);
    const s = D.sensitivity(model, Object.assign({}, BASE, { weights: p.weights }), 5);
    assert.ok(s.changed >= 0 && s.currentTop.length === 5);
  });
});

/* ── 8. 추천 근거 문장 ── */
t('카드 근거 문장: 5개이고 숫자·수종·이동시간을 실제 값으로 인용한다', () => {
  const r = model.rank(BASE, { topN: 5 }).top[0];
  const prog = model.pickPrograms(r.forest, BASE);
  const rs = D.reasons(r, prog, BASE, { purposes: sb.PURPOSES, walkLabel: '보통 산책', demoTag: '[시연값]' });
  assert.equal(rs.length, 5);
  const text = rs.join(' ').replace(/<[^>]+>/g, '');
  assert.ok(text.includes('℃'), '체감기온 인용');
  assert.ok(text.includes(r.forest.forestType), '주임상 인용');
  assert.ok(text.includes(r.region.hours + '시간'), '이동시간 인용');
  assert.ok(text.includes('시연값') || text.includes('[시연값]'));
});

/* ── 9. 기상 악화 시 프로그램 전환 ── */
t('미세먼지 나쁨에서는 실내·실내외 프로그램이 먼저 편성된다', () => {
  const r = model.rank(withEnv(envOf('dust')), { topN: 5 }).top[0];
  const prog = model.pickPrograms(r.forest, withEnv(envOf('dust')));
  assert.equal(prog.switched, true);
  assert.ok(prog.items.length >= 1);
  assert.notEqual(prog.items[0].setting, '실외');
  assert.match(prog.badge, /실내 전환/);
});

t('쾌적 조건에서는 야외 숲길 배지가 붙는다', () => {
  const r = model.rank(withEnv(envOf('comfort')), { topN: 5 }).top[0];
  const prog = model.pickPrograms(r.forest, withEnv(envOf('comfort')));
  assert.equal(prog.switched, false);
  assert.match(prog.badge, /야외 숲길/);
});

console.log(`\n${n}개 시험 통과 (demo-model ${D.VERSION})`);
