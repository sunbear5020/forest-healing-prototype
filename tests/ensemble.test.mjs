// 실행: node tests/ensemble.test.mjs
// 앙상블 확률 예보(Phase 1)의 계산·자료·화면 배선을 시험한다.
//   ① 확률분포 요약(P10/P50/P90) ② Open-Meteo 응답 → 날짜·멤버 집계
//   ③ 멤버별 W 점수 → 적합·쾌적·강수·강풍 확률 ④ 표고 보정 ⑤ 저장 자료(env_today.ensemble) 규격
//   ⑥ 화면 배선(카드·상세·연구자 모드)과 생성 스크립트의 단위·한도 처리
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const Ens = require('../engine/ensemble.js');
const D = require('../engine/demo-model.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const j = (p) => JSON.parse(read('data/' + p));

let n = 0;
const t = (name, f) => { f(); n++; console.log('ok -', name); };

/* ── ① 확률분포 요약 ── */
t('percentile: 선형 보간이고 값이 없으면 null', () => {
  const a = [1, 2, 3, 4, 5];
  assert.equal(Ens.percentile(a, 0.5), 3);
  assert.equal(Ens.percentile(a, 0), 1);
  assert.equal(Ens.percentile(a, 1), 5);
  assert.equal(+(Ens.percentile(a, 0.1)).toFixed(3), 1.4);
  assert.equal(Ens.percentile([], 0.5), null);
  assert.equal(Ens.percentile([null, undefined, NaN], 0.5), null);
  // 원본 배열을 정렬해 바꾸지 않는다
  const b = [3, 1, 2];
  Ens.percentile(b, 0.5);
  assert.deepEqual(b, [3, 1, 2]);
});

t('summarize: n·평균·P10/P50/P90', () => {
  const s = Ens.summarize([10, 20, 30, 40, 50]);
  assert.equal(s.n, 5);
  assert.equal(s.p50, 30);
  assert.equal(s.mean, 30);
  assert.ok(s.p10 < s.p50 && s.p50 < s.p90);
  assert.deepEqual(Ens.summarize([]), { n: 0, p10: null, p50: null, p90: null, mean: null });
});

/* ── ② 응답 → 날짜·멤버 집계 ── */
function fixture() {
  const time = [];
  for (let d = 17; d <= 18; d++) for (let h = 0; h < 24; h++) time.push(`2026-12-${d}T${String(h).padStart(2, '0')}:00`);
  const mk = (f) => time.map((s) => f(Number(s.slice(11, 13))));
  return {
    time,
    temperature_2m: mk((h) => (h >= 10 && h <= 16 ? 2 : 10)),
    temperature_2m_member01: mk((h) => (h >= 10 && h <= 16 ? 4 : 12)),
    temperature_2m_member02: mk((h) => (h >= 10 && h <= 16 ? 0 : 8)),
    relative_humidity_2m: mk(() => 40),
    relative_humidity_2m_member01: mk(() => 50),
    relative_humidity_2m_member02: mk(() => 60),
    precipitation: mk((h) => (h === 12 ? 0.2 : 0)),
    precipitation_member01: mk((h) => (h >= 11 && h <= 15 ? 1 : 0)),
    precipitation_member02: mk(() => 0),
    wind_speed_10m: mk((h) => (h === 15 ? 3 : 1)),
    wind_speed_10m_member01: mk((h) => (h === 15 ? 9 : 1)),
    wind_speed_10m_member02: mk(() => 2)
  };
}

t('dailyMembers: 10~16시 창만 쓰고 멤버별 평균·합계·최대를 낸다', () => {
  const days = Ens.dailyMembers(fixture());
  assert.equal(days.length, 2);
  assert.equal(days[0].date, '2026-12-17');
  assert.equal(days[0].members.length, 3);
  const m0 = days[0].members[0];
  assert.equal(m0.t, 2);                 // 10~16시 값만(그 밖의 10℃는 제외)
  assert.equal(m0.rh, 40);
  assert.equal(+m0.p.toFixed(3), 0.2);   // 12시 한 시간만 강수
  assert.equal(m0.w, 3);
});

t('dailyMembers: 값이 minHours보다 적은 멤버는 버리고, 강수 단위는 mm로 받는다', () => {
  const hourly = fixture();
  // member02의 기온을 10~16시 대부분 null로
  hours(hourly).forEach((i) => { hourly.temperature_2m_member02[i] = null; });
  function hours(o) {
    const out = [];
    o.time.forEach((s, i) => { const h = Number(s.slice(11, 13)); if (h >= 10 && h <= 16) out.push(i); });
    return out;
  }
  const days = Ens.dailyMembers(hourly);
  assert.equal(days[0].members.length, 2);   // member02는 10~16시 값이 없어 빠진다
  const src = read('scripts/fetch_env_ensemble.mjs');
  assert.match(src, /wind_speed_unit', 'ms'/);
  assert.match(src, /precipitation_unit', 'mm'/);
});

/* ── ③ 멤버별 W → 확률 ── */
const model = D.createModel({ forests: [], travelHours: {}, purposes: {}, lapseRate: 0.65 });
const forest = {
  id: 'x', name: '테스트숲', short: '테스트', type: 'forest', profileLevel: 'curated',
  elevation: { base: 300, range: '해발 300m' }, shelter: 70, canopy: '중', forestType: '혼효림',
  programs: [{ name: 'a', setting: '실내', tags: [], difficulty: '낮음' }, { name: 'b', setting: '실외', tags: [], difficulty: '보통' }],
  factors: [], treeCover: 70
};

function members(list) { return { date: '2026-12-17', members: list }; }

t('summarizeDay: 비·강풍·폭염은 적합 확률에서 빠지고 각 위험 확률로 따로 센다', () => {
  const day = Ens.summarizeDay(model.weatherScore, forest, { pm: 'good', humidity: 55 }, members([
    { t: 20, rh: 50, p: 0, w: 2 },
    { t: 20, rh: 50, p: 2, w: 2 },     // 비
    { t: 20, rh: 50, p: 0, w: 9 },     // 강풍
    { t: 33, rh: 50, p: 0, w: 2 },     // 폭염
    { t: 18, rh: 50, p: 0, w: 2 }
  ]));
  assert.equal(day.n, 5);
  assert.equal(day.suit, 40);      // 1번·5번만 적합
  assert.equal(day.rain, 20);
  assert.equal(day.wind, 20);
  assert.equal(day.comfort, 40);   // 적합한 둘 다(보정 후 -1.95℃, 18->16.05℃) 15~24℃ 안
});

t('summarizeDay: PM2.5 나쁨이면 모든 멤버가 적합이 아니다(실내 전환과 같은 판단)', () => {
  const day = Ens.summarizeDay(model.weatherScore, forest, { pm: 'bad', humidity: 55 }, members([
    { t: 20, rh: 50, p: 0, w: 2 }, { t: 21, rh: 50, p: 0, w: 3 }
  ]));
  assert.equal(day.suit, 0);
  assert.equal(day.rain, 0);
});

t('summarizeDay: W 분포는 P10≤P50≤P90이고 0~100 범위다', () => {
  const day = Ens.summarizeDay(model.weatherScore, forest, { pm: 'good', humidity: 55 }, members([
    { t: -3, rh: 90, p: 0, w: 1 }, { t: 2, rh: 70, p: 0, w: 2 }, { t: 8, rh: 60, p: 0, w: 3 },
    { t: 14, rh: 55, p: 0, w: 2 }, { t: 21, rh: 50, p: 0, w: 1 }
  ]));
  assert.ok(day.w[0] <= day.w[1] && day.w[1] <= day.w[2]);
  assert.ok(day.w[0] >= 0 && day.w[2] <= 100);
  assert.ok(day.t[0] < day.t[2]);
});

/* ── ④ 표고 보정 ── */
t('buildFacilityDays: 격자 고도보다 높은 시설은 기온감률(0.65℃/100m)만큼 낮아진다', () => {
  const hourly = fixture();
  const cells = { '1_1': { lat: 36, lng: 128, elevation: 100, hourly } };
  const low = Object.assign({}, forest, { id: 'low', elevation: { base: 100, range: 'x' } });
  const high = Object.assign({}, forest, { id: 'high', elevation: { base: 600, range: 'x' } });
  const out = Ens.buildFacilityDays([low, high], () => '1_1', cells, model.weatherScore, { pm: 'good' }, {});
  assert.equal(out.low.elevAdj, 0);
  assert.ok(Math.abs(out.high.elevAdj + 3.25) < 0.06, 'elevAdj ' + out.high.elevAdj);   // (500m)×0.65/100 ≈ -3.25
  assert.ok(out.high.days[0].t[1] < out.low.days[0].t[1]);
  assert.equal(out.low.days.length, 2);
});

t('buildFacilityDays: 표고 미확보 시설은 보정하지 않고, 앙상블이 없는 칸은 넣지 않는다', () => {
  const cells = { '1_1': { elevation: 100, hourly: fixture() } };
  const noElev = Object.assign({}, forest, { id: 'noelev', elevation: { base: null, range: '미확보' } });
  const noCell = Object.assign({}, forest, { id: 'nocell' });
  const out = Ens.buildFacilityDays([noElev, noCell], (f) => (f.id === 'nocell' ? '9_9' : '1_1'), cells, model.weatherScore, { pm: 'good' }, {});
  assert.equal(out.noelev.elevAdj, 0);
  assert.ok(out.noelev.days.length === 2);
  assert.equal(out.nocell, undefined);
});

/* ── ⑤ 저장 자료 규격 ── */
t('env_today.ensemble: 메타·격자·시설·7일 확률이 규격대로 있다', () => {
  const env = j('env_today.json');
  assert.ok(env.ensemble, 'env_today.json 에 ensemble 항목이 없다');
  const e = env.ensemble;
  ['generated_at', 'model', 'model_label', 'members', 'forecast_days', 'source', 'thresholds', 'cells', 'facilities'].forEach((k) => assert.ok(k in e._meta, k + ' 누락'));
  assert.ok(e._meta.members >= 20, '멤버 수');
  assert.ok(e._meta.cells > 0 && e._meta.ok_cells > 0);
  assert.ok(Object.keys(e.facilities).length > 0);
  const ids = Object.keys(e.facilities);
  let checked = 0;
  ids.slice(0, 40).forEach((id) => {
    const days = e.facilities[id].days;
    assert.ok(Array.isArray(days) && days.length > 0 && days.length <= 7, id + ' 일수');
    days.forEach((d) => {
      assert.match(d.d, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(d.t == null || (d.t.length === 3 && d.t[0] <= d.t[2]));
      assert.ok(d.w == null || (d.w.length === 3 && d.w[0] <= d.w[1] && d.w[1] <= d.w[2]));
      ['suit', 'comfort', 'rain', 'wind'].forEach((k) => {
        if (d[k] != null) assert.ok(d[k] >= 0 && d[k] <= 100, id + ' ' + k);
      });
      checked++;
    });
  });
  assert.ok(checked > 0);
});

t('env_today.ensemble: 기준 문구가 과장 없이 산출 근거를 밝힌다', () => {
  const m = j('env_today.json').ensemble._meta;
  assert.match(m.method, /앙상블/);
  assert.match(m.source, /Open-Meteo/);
  assert.match(m.thresholds.suit, /PM2\.5/);
  assert.ok(!/치유 효과|효과가 있다|예측합니다/.test(JSON.stringify(m)), '효과 예측 표현 금지');
});

/* ── ⑥ 화면 배선 ── */
t('화면: 카드·상세·연구자 모드가 앙상블 요약과 주간 추이를 쓴다', () => {
  const app = read('app.js');
  const html = read('index.html');
  const css = read('style.css');
  assert.match(html, /engine\/ensemble\.js/);
  const a = html.indexOf('engine/ensemble.js');
  const b = html.indexOf('src="app.js');
  assert.ok(a > 0 && b > a, 'ensemble.js가 app.js보다 먼저 로드되어야 한다');
  ['SoopEnsemble', 'ensCardHTML', 'ensSectionHTML', 'renderEnsResearch', 'sparklineHTML', 'weekTable'].forEach((s) => assert.ok(app.includes(s), s + ' 미사용'));
  assert.ok(html.includes('id="ens-research"'));
  assert.ok(html.includes('ECMWF <b>앙상블 0.25°</b>'));
  assert.match(css, /\.tc-ens/);
  assert.match(css, /\.ens-spark/);
  assert.match(css, /\.ens-table/);
});

t('문구: 카드 한 줄은 적합 확률·기온 구간·강수 확률 형식이다', () => {
  const c = Ens.cardText({ d: '2026-12-17', suit: 84, t: [4, 6.2, 9], rain: 12, wind: 3, w: [50, 60, 70] });
  assert.match(c.text, /^적합 84%/);
  assert.match(c.text, /기온 4~9℃/);
  assert.match(c.text, /강수 12%/);
  assert.equal(Ens.cardText(null), null);
});

t('주간 미니 막대: 날짜·확률이 title/aria에 들어가고 첫날이 강조된다', () => {
  const svg = Ens.sparklineHTML([
    { d: '2026-12-17', suit: 84 }, { d: '2026-12-18', suit: 12 }, { d: '2026-12-19', suit: 0 }
  ]);
  assert.match(svg, /^<svg class="ens-spark"/);
  assert.match(svg, /aria-label="7일 적합 확률: 12-17 84%, 12-18 12%, 12-19 0%"/);
  assert.match(svg, /<title>12-18 적합 12%<\/title>/);
  assert.match(svg, /ens-bar now/);
  assert.equal(Ens.sparklineHTML([]), '');
});

t('자료가 없을 때: index/dayFor가 안전하게 비고, 화면은 단일 예보로 폴백한다', () => {
  const empty = Ens.index(null);
  assert.deepEqual(empty.byId, {});
  assert.equal(Ens.dayFor(empty, 'x'), null);
  assert.deepEqual(Ens.weekFor(empty, 'x'), []);
  const app = read('app.js');
  assert.match(app, /json\.ensemble/);
  assert.match(app, /if \(ENS && json && json\.ensemble\)/);
});

t('구간 표기: P10=P90이면 한 값으로 접고, 아니면 P10~P90', () => {
  assert.equal(Ens.bandText([44, 44, 44], '', 0), '44');
  assert.equal(Ens.bandText([2.7, 3.2, 3.6], '℃', 1), '2.7~3.6℃');
  assert.equal(Ens.bandText(null), '—');
  assert.equal(Ens.rangeText([4, 6.2, 9]), '4~9℃');
});

t('dayFor: 날짜를 주면 그 날을, 없으면 첫날을 돌려준다(자료가 하루 지나도 안전)', () => {
  const ens = Ens.index({ facilities: { a: { days: [{ d: '2026-12-16', suit: 10 }, { d: '2026-12-17', suit: 90 }] } } });
  assert.equal(Ens.dayFor(ens, 'a', '2026-12-17').suit, 90);
  assert.equal(Ens.dayFor(ens, 'a', '2026-12-20').d, '2026-12-16');
  assert.equal(Ens.dayFor(ens, 'a').d, '2026-12-16');
});

t('todayKST: 시간대와 무관하게 KST 날짜(YYYY-MM-DD)를 낸다', () => {
  assert.equal(Ens.todayKST('2026-12-17T14:05:00+09:00'), '2026-12-17');
  assert.equal(Ens.todayKST('2026-12-17T16:30:00Z'), '2026-12-18');   // 01:30 KST
  assert.match(Ens.todayKST(), /^\d{4}-\d{2}-\d{2}$/);
});

/* ── ⑦ 생성 스크립트 ── */
t('생성 스크립트: 모델 대체·분당 한도·이어받기·실패 시 미기록이 구현돼 있다', () => {
  const src = read('scripts/fetch_env_ensemble.mjs');
  assert.match(src, /ecmwf_ifs025/);
  assert.match(src, /gfs_seamless/);
  assert.match(src, /x-ratelimit-remaining/);
  assert.match(src, /retry-after/i);
  assert.match(src, /--cache/);
  assert.match(src, /process\.exit\(2\)/);
  assert.ok(src.includes("process.exit(4)"), '이어받기 종료 코드');
  // 계산은 화면과 같은 엔진을 쓴다(복제 금지)
  assert.match(src, /engine\/demo-model\.js/);
  assert.match(src, /engine\/ensemble\.js/);
});

t('일일 파이프라인: 기존 워크플로가 도는 fetch_env_today.py 가 앙상블을 붙인다', () => {
  const py = read('scripts/fetch_env_today.py');
  assert.match(py, /attach_ensemble/);
  assert.match(py, /fetch_env_ensemble\.mjs/);
  assert.match(py, /prev/);
  const wf = read('.github/workflows/env-daily.yml');
  assert.match(wf, /fetch_env_today\.py/);
  assert.match(wf, /env_today\.json/);
});

t('2027 문서: R&D 설계서가 있고 아스트라 핵심 수치를 인용한다', () => {
  const p = 'docs/astra-weather-downscaling-architecture.md';
  assert.ok(existsSync(new URL('../' + p, import.meta.url)), p + ' 없음');
  const doc = read(p);
  assert.match(doc, /2610\.35545/);
  assert.match(doc, /Kantorovich/);
  assert.match(doc, /CRPS/);
  assert.match(doc, /0\.25/);
  assert.match(doc, /5090/);
  assert.match(doc, /Open-Meteo/);
});

console.log(`\n${n}개 시험 통과 (ensemble ${Ens.VERSION})`);
