#!/usr/bin/env node
/* 숲결 (Soopgyeol) — scripts/fetch_env_ensemble.mjs
   Open-Meteo 앙상블 API(ECMWF IFS ENS 0.25° / GFS ENS 대체)에서 시설 좌표 격자의
   향후 7일 멤버 시나리오를 받아, 4축 엔진의 W(기상적합도)를 멤버마다 계산하고
   시설·날짜별 확률 요약(P10~P90, 적합·쾌적·강수·강풍 확률)을 만든다.

   · 계산은 engine/ensemble.js + engine/demo-model.js 를 그대로 쓴다(화면과 같은 코드).
   · 결과는 기본적으로 data/env_today.json 의 `ensemble` 항목에 합쳐 쓴다.
     (.github/workflows/env-daily.yml 이 env_today.json 만 커밋하기 때문이다. 워크플로 권한이 없어
      별도 파일을 커밋 단계에 넣을 수 없었다. docs/astra-weather-downscaling-architecture.md 4.2절 참고)
   · 실패하면 아무것도 쓰지 않고 종료한다(이전 스냅샷 유지 → 화면은 단일 예보로 폴백).

   실행: node scripts/fetch_env_ensemble.mjs [--out <path>] [--merge <env_today.json>]
        [--days 7] [--model ecmwf_ifs025] [--batch 6] [--cache <dir>] [--max-batches 4] [--quiet]
        (--cache: 격자별 응답을 파일로 남겨 여러 번에 나눠 받는다. 다 받기 전에는 쓰지 않고 종료 4.)
   ========================================================================= */
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const D = require(path.join(ROOT, 'engine/demo-model.js'));
const Ens = require(path.join(ROOT, 'engine/ensemble.js'));
const Profile = require(path.join(ROOT, 'engine/facility-profile.js'));

const API = 'https://ensemble-api.open-meteo.com/v1/ensemble';
const HOURLY = ['temperature_2m', 'relative_humidity_2m', 'precipitation', 'wind_speed_10m'];
const MODELS = [
  { id: 'ecmwf_ifs025', label: 'ECMWF IFS ENS 0.25°' },
  { id: 'gfs_seamless', label: 'NOAA GFS ENS' }
];

/* ── 인자 ── */
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes('--' + name);
const DAYS = Number(arg('days', 7));
const BATCH = Number(arg('batch', 6));
const OUT = arg('out', null);
const MERGE = arg('merge', path.join(ROOT, 'data/env_today.json'));
const ONLY_MODEL = arg('model', null);
const CACHE = arg('cache', null);
const MAXB = Number(arg('max-batches', 4));
const QUIET = flag('quiet');
const log = (...a) => { if (!QUIET) console.log(...a); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadData() {
  const sb = {};
  vm.createContext(sb);
  vm.runInContext(
    readFileSync(path.join(ROOT, 'data.js'), 'utf8') +
    ';this.FORESTS=FORESTS;this.TRAVEL_HOURS=TRAVEL_HOURS;this.PURPOSES=PURPOSES;this.LAPSE_RATE=LAPSE_RATE;', sb);
  vm.runInContext(
    readFileSync(path.join(ROOT, 'data-expanded.js'), 'utf8') + ';this.EXTRA_FACILITIES=EXTRA_FACILITIES;', sb);
  const all = Profile.buildAll(sb.FORESTS, typeof sb.EXTRA_FACILITIES !== 'undefined' ? sb.EXTRA_FACILITIES : []);
  const model = D.createModel({ forests: all, travelHours: sb.TRAVEL_HOURS, purposes: sb.PURPOSES, lapseRate: sb.LAPSE_RATE });
  return { all, model };
}

/* 0.25° 격자 칸: 시설 좌표를 칸 단위로 묶어 한 칸당 한 번만 받는다. */
function cellKey(f) {
  return Math.floor(f.lat * 4) + '_' + Math.floor(f.lng * 4);
}

function pmBase() {
  try {
    const env = JSON.parse(readFileSync(path.join(ROOT, 'data/env_today.json'), 'utf8'));
    const vals = [];
    Object.values(env.sites || {}).forEach((s) => {
      const v = s && s.pm25 && s.pm25.pm25_median;
      if (typeof v === 'number' && isFinite(v)) vals.push(v);
    });
    if (!vals.length) return { pm: 'normal', pm25: null };
    vals.sort((a, b) => a - b);
    const m = vals.length % 2 ? vals[(vals.length - 1) / 2] : (vals[vals.length / 2 - 1] + vals[vals.length / 2]) / 2;
    return { pm: D.pmLevelFromValue(m) || 'normal', pm25: Math.round(m * 10) / 10 };
  } catch (e) {
    return { pm: 'normal', pm25: null };
  }
}

/* Open-Meteo 무료 한도는 분당 600(가중치). 여러 지점을 한 번에 받으면 지점 수만큼 가중치가 붙어
   (1지점 4변수 7일 ≈ 20), 6지점 묶음이 ≈ 120 이다. 응답 헤더의 남은 한도를 보고 간격을 조절한다. */
async function fetchBatch(modelId, cells) {
  const url = new URL(API);
  url.searchParams.set('latitude', cells.map((c) => c.lat.toFixed(4)).join(','));
  url.searchParams.set('longitude', cells.map((c) => c.lng.toFixed(4)).join(','));
  url.searchParams.set('hourly', HOURLY.join(','));
  url.searchParams.set('models', modelId);
  url.searchParams.set('forecast_days', String(DAYS));
  url.searchParams.set('timezone', 'Asia/Seoul');
  url.searchParams.set('wind_speed_unit', 'ms');   // 기본값은 km/h — 판정 기준(8 m/s)과 맞춘다
  url.searchParams.set('precipitation_unit', 'mm');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'soopgyeol-env/1.0 (+https://sunbear5020.github.io/forest-healing-prototype/)' } });
    const meta = {
      remaining: Number(res.headers.get('x-ratelimit-remaining')),
      reset: Number(res.headers.get('x-ratelimit-reset')),
      cost: Number(res.headers.get('x-ratelimit-cost')),
      retryAfter: Number(res.headers.get('retry-after'))
    };
    if (res.status === 429) {
      const e = new Error('HTTP 429 한도 초과');
      e.rate = meta;
      throw e;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + (await res.text()).slice(0, 160));
    const json = await res.json();
    const arr = Array.isArray(json) ? json : [json];
    if (arr.length !== cells.length) throw new Error(`응답 ${arr.length}개 ≠ 요청 ${cells.length}개`);
    return { arr, meta };
  } finally {
    clearTimeout(timer);
  }
}

let quota = { remaining: 600, reset: 0, cost: 130 };
async function pace() {
  const waitReset = quota.reset ? Math.max(0, quota.reset * 1000 - Date.now()) : 0;
  if (isFinite(quota.remaining) && quota.remaining < (quota.cost || 130) * 1.3) {
    const ms = Math.min(Math.max(waitReset, 5000), 70000);
    log(`  · 분당 한도 여유 ${quota.remaining} — ${Math.ceil(ms / 1000)}초 대기`);
    await sleep(ms + 1500);
    quota.remaining = 600;
  }
}

async function fetchAll(modelId, cells, cacheDir) {
  const out = {};
  const failed = [];
  if (cacheDir) {
    for (const c of cells) {
      const p = path.join(cacheDir, c.key + '.json');
      if (existsSync(p)) {
        try { out[c.key] = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { /* 깨진 캐시는 무시하고 다시 받는다 */ }
      }
    }
    log(`  캐시 ${Object.keys(out).length}/${cells.length}칸`);
  }
  const missing = cells.filter((c) => !out[c.key]);
  let batches = 0;
  for (let i = 0; i < missing.length; i += BATCH) {
    if (MAXB > 0 && batches >= MAXB) break;
    await pace();
    const chunk = missing.slice(i, i + BATCH);
    let got = null;
    for (let attempt = 0; attempt < 4 && !got; attempt++) {
      try {
        got = await fetchBatch(modelId, chunk);
        const m = got.meta;
        if (isFinite(m.remaining)) quota.remaining = m.remaining;
        if (isFinite(m.reset)) quota.reset = m.reset;
        if (isFinite(m.cost) && m.cost > 0) quota.cost = m.cost;
      } catch (e) {
        if (e.rate) {
          quota.remaining = 0;
          quota.reset = e.rate.reset || Math.floor(Date.now() / 1000) + 60;
          const wait = (e.rate.retryAfter || 60) * 1000 + 1500;
          log(`  · 429 한도 — ${Math.round(wait / 1000)}초 뒤 다시 시도`);
          await sleep(wait);
        } else {
          log(`  ! ${chunk[0].key}… 묶음 실패(${attempt + 1}/4): ${String(e.message).slice(0, 120)}`);
          await sleep(3000 * (attempt + 1));
        }
      }
    }
    batches++;
    if (!got) {
      chunk.forEach((c) => failed.push(c.key));
    } else {
      chunk.forEach((c, k) => {
        const r = got.arr[k];
        if (r && r.hourly && r.hourly.time) {
          const rec = { lat: c.lat, lng: c.lng, elevation: typeof r.elevation === 'number' ? r.elevation : null, hourly: r.hourly };
          out[c.key] = rec;
          if (cacheDir) writeFileSync(path.join(cacheDir, c.key + '.json'), JSON.stringify(rec));
        } else {
          failed.push(c.key);
        }
      });
    }
    log(`  ${Object.keys(out).length}/${cells.length} 격자 · 성공 ${Object.keys(out).length} · 실패 ${failed.length}`);
    if (i + BATCH < missing.length) await sleep(2000);
  }
  return { cells: out, failed, pending: cells.length - Object.keys(out).length };
}

async function main() {
  const { all, model } = loadData();
  const withCoord = all.filter((f) => f.lat != null && f.lng != null);
  const cellMap = {};
  withCoord.forEach((f) => {
    const k = cellKey(f);
    if (!cellMap[k]) cellMap[k] = { key: k, lat: f.lat, lng: f.lng, facilities: [] };
    cellMap[k].facilities.push(f);
  });
  const cells = Object.values(cellMap).sort((a, b) => (a.key < b.key ? -1 : 1));
  log(`시설 ${all.length}곳(좌표 ${withCoord.length}) · 0.25° 격자 ${cells.length}칸 · ${DAYS}일`);

  const models = ONLY_MODEL ? MODELS.filter((m) => m.id === ONLY_MODEL) : MODELS;
  let picked = null, fetched = null;
  for (const m of models) {
    log(`모델 ${m.id} 요청`);
    const r = await fetchAll(m.id, cells, CACHE);
    if (r.pending > 0) {
      console.error(`아직 ${r.pending}칸 남았다 — 이어받기 위해 같은 --cache 로 다시 실행한다(이번에는 쓰지 않음)`);
      process.exit(4);
    }
    if (Object.keys(r.cells).length === 0) { log(`  ${m.id}: 전부 실패`); continue; }
    if (Object.keys(r.cells).length < Math.ceil(cells.length / 2)) {
      log(`  ${m.id}: 성공 ${Object.keys(r.cells).length}/${cells.length} — 절반 미만이라 쓰지 않는다`);
      continue;
    }
    picked = m; fetched = r; break;
  }
  if (!picked) {
    console.error('앙상블 API 실패: 사용 가능한 모델이 없다. 기존 자료를 그대로 둔다.');
    process.exit(2);
  }
  if (fetched.failed.length) log(`격자 실패 ${fetched.failed.length}칸: ${fetched.failed.join(', ')}`);

  const base = pmBase();
  const baseEnv = { pm: base.pm, pm25: base.pm25, humidity: 55 };
  const facilities = Ens.buildFacilityDays(all, (f) => (f.lat == null ? null : cellKey(f)), fetched.cells, model.weatherScore, baseEnv, {});
  const memberCounts = Object.values(fetched.cells).map((c) => Ens.memberKeys(c.hourly, 'temperature_2m').length).filter((n) => n > 0);
  const members = memberCounts.length ? Math.max(...memberCounts) : null;
  const sampleDay = Object.values(facilities).map((x) => x.days[0]).filter(Boolean)[0] || null;
  const now = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16);

  const ensemble = {
    _meta: {
      generated_at: now,
      model: picked.id,
      model_label: picked.label,
      members,
      forecast_days: DAYS,
      grid: '0.25° (약 28 km)',
      window: `${Ens.DEFAULTS.hourStart}~${Ens.DEFAULTS.hourEnd}시 KST 멤버별 기온·습도 평균, 강수 합계, 풍속 최대`,
      thresholds: {
        suit: '비(10~16시 ' + Ens.DEFAULTS.rainMm + 'mm 이상)·강풍(' + Ens.DEFAULTS.windMs + 'm/s 이상)·PM2.5 나쁨·폭염(' + Ens.DEFAULTS.heatC + '℃ 이상)·한파(' + Ens.DEFAULTS.coldC + '℃ 이하) 어느 것도 없는 멤버 비율',
        comfort: '위 조건을 모두 피하고 표고 보정 체감기온이 ' + Ens.DEFAULTS.comfortMinC + '~' + Ens.DEFAULTS.comfortMaxC + '℃인 멤버 비율',
        rain: '10~16시 강수 합계 ' + Ens.DEFAULTS.rainMm + 'mm 이상 멤버 비율',
        wind: '10~16시 최대 풍속 ' + Ens.DEFAULTS.windMs + 'm/s 이상 멤버 비율',
        w: 'W 표시점수(0~100)의 멤버 분포 P10·P50·P90'
      },
      lapse: Ens.DEFAULTS.lapseRate,
      pm_note: 'PM2.5는 앙상블 대상이 아니라 같은 스냅샷의 시설별 측정값 중앙값 등급을 모든 멤버에 고정했다' + (base.pm25 == null ? '' : ' (PM2.5 ' + base.pm25 + '㎍/㎥, ' + base.pm + ')'),
      cells: cells.length,
      ok_cells: Object.keys(fetched.cells).length,
      failed_cells: fetched.failed,
      facilities: Object.keys(facilities).length,
      source: 'Open-Meteo Ensemble API(ensemble-api.open-meteo.com) · ' + picked.label,
      method: 'ECMWF/GFS 앙상블 시나리오 기반 기상 적합도 분포. 단일 결정론 예보가 아니라 멤버 분포로 확률을 낸다.',
      fallback: null,
      sample_day: sampleDay ? sampleDay.d : null
    },
    cells: {},
    facilities
  };
  Object.entries(fetched.cells).forEach(([k, c]) => {
    ensemble.cells[k] = { lat: Math.round(c.lat * 1e4) / 1e4, lng: Math.round(c.lng * 1e4) / 1e4, elevation: c.elevation, members: Ens.memberKeys(c.hourly, 'temperature_2m').length };
  });

  const json = JSON.stringify(ensemble);
  if (OUT) {
    writeFileSync(OUT, JSON.stringify(ensemble, null, 1));
    log(`저장 ${OUT} (${(json.length / 1024).toFixed(0)} KB)`);
  }
  if (MERGE && !OUT) {
    const env = JSON.parse(readFileSync(MERGE, 'utf8'));
    env.ensemble = ensemble;
    const tmp = MERGE + '.tmp';
    writeFileSync(tmp, JSON.stringify(env, null, 1));
    renameSync(tmp, MERGE);
    log(`병합 ${MERGE} (ensemble ${(json.length / 1024).toFixed(0)} KB)`);
  }
  log(`시설 ${Object.keys(facilities).length}곳 · 멤버 ${members} · ${picked.id}`);
  if (!sampleDay) process.exit(3);
}

main().catch((e) => {
  console.error('앙상블 생성 실패:', e && e.stack || e);
  process.exit(1);
});
