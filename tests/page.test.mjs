// 실행: node tests/page.test.mjs
// 화면 조립(index.html·app.js·style.css)이 지켜야 할 약속을 시험한다.
//   ① 카카오 지도 SDK 유지(OSM·Leaflet 금지) ② 기존 엔진 카드가 쓰는 입력 요소 유지
//   ③ v2 레이아웃 요소(조건 바·TOP5·지도·연구자 모드·배너)가 실제로 있는지
//   ④ env_today 자동 갱신 파이프라인이 그대로인지
import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const html = read('index.html');
const app = read('app.js');
const css = read('style.css');
const regionHtml = read('region.html');

let n = 0;
const t = (name, f) => { f(); n++; console.log('ok -', name); };

/* ── ① 지도: 카카오 SDK 유지 ── */
t('카카오 지도 SDK(숲결 앱 키 1656093)를 그대로 쓴다', () => {
  assert.match(html, /dapi\.kakao\.com\/v2\/maps\/sdk\.js\?appkey=05b17b270089fefba912f67c3a536c62/);
  assert.match(html, /libraries=services/);
  assert.match(app, /kakao\.maps/);
  assert.match(app, /new km\.Map\(/);
});

t('OSM·Leaflet 타일로 되돌아가지 않았다', () => {
  ['index.html', 'app.js', 'region.html', 'region.js', 'style.css'].forEach((f) => {
    const src = f === 'style.css' ? css : f === 'app.js' ? app : f === 'region.html' ? regionHtml : read(f);
    assert.ok(!/leaflet/i.test(src), f + '에 leaflet 흔적');
    assert.ok(!/openstreetmap|tile\.osm/i.test(src), f + '에 OSM 타일');
    assert.ok(!/tile\.(openstreetmap|carto)/i.test(src), f + '에 외부 타일');
  });
});

/* ── ② 기존 엔진 카드(engine/ui.js)가 읽는 요소 ── */
t('기존 맞춤 엔진 카드의 입력 요소가 남아 있다', () => {
  ['id="engine-card"', 'id="temp"', 'id="humidity"', 'id="pm-group"', 'id="rain"', 'id="wind-on"']
    .forEach((s) => assert.ok(html.includes(s), s + ' 없음'));
  // 엔진 스크립트도 그대로 로드된다
  ['engine/soopgyeol-engine.js', 'engine/context.js', 'engine/client.js', 'engine/loader.js',
    'engine/ui.js', 'engine/evidence-view.js'].forEach((s) => assert.ok(html.includes(s), s + ' 미로드'));
});

/* ── ③ v2 레이아웃 ── */
t('조건·시나리오 바 · 좌 TOP5 · 우 지도 2단 구조가 있다', () => {
  ['id="cond-title"', 'id="region-group"', 'id="purpose-group"', 'id="walk-group"', 'id="hours-group"',
    'id="preset-group"', 'id="results"', 'id="map"', 'id="rail-list"', 'id="switch-banner"',
    'id="research-body"', 'id="wt-sensitivity"', 'id="ref-badge"', 'id="view-toggle"']
    .forEach((s) => {
      if (s === 'id="view-toggle"') { assert.ok(html.includes('class="view-toggle"'), 'view-toggle 없음'); return; }
      assert.ok(html.includes(s), s + ' 없음');
    });
  assert.match(html, /class="workbench"/);
  assert.match(html, /class="col-rec"/);
  assert.match(html, /class="col-map"/);
});

t('4축 가중치 슬라이더와 기본값 리셋 버튼이 있다', () => {
  ['rw-weather', 'rw-region', 'rw-stand', 'rw-purpose', 'btn-wt-reset', 'btn-research']
    .forEach((id) => assert.ok(html.includes('id="' + id + '"'), id + ' 없음'));
  assert.match(html, /data-weights="32,18,22,28"/);
});

t('데이터 출처와 기준 시각 표기 자리가 헤더에 있다', () => {
  const header = html.slice(html.indexOf('<header class="site-header">'), html.indexOf('</header>'));
  ['숲나들e', '임상도', '기상청', '에어코리아'].forEach((s) => assert.ok(header.includes(s), s + ' 없음'));
  assert.match(header, /id="ref-badge"/);
});

t('스크립트 순서: 시연 모델(demo-model.js)이 app.js보다 먼저', () => {
  const a = html.indexOf('engine/demo-model.js');
  const b = html.indexOf('src="app.js"');
  assert.ok(a > 0 && b > a, 'demo-model.js가 app.js보다 먼저 로드되어야 한다');
});

t('app.js는 새 모델과 새 화면 요소를 실제로 쓴다', () => {
  ['SoopDemo', 'contributions', 'weatherMode', 'envFromToday', 'sensitivity', 'normalizeWeights',
    '#switch-banner', '#results', 'data-card', 'tc-stack'].forEach((s) => {
    assert.ok(app.includes(s), s + ' 미사용');
  });
  ['sooperang.go.kr', 'map.naver.com/p/directions'].forEach((s) => assert.ok(app.includes(s), s + ' 링크 없음'));
});

t('카드-마커 연동(호버·선택 하이라이트)과 모바일 보기 전환이 구현돼 있다', () => {
  assert.match(app, /setCardHover/);
  assert.match(app, /is-hl/);
  assert.match(app, /setView/);
  assert.match(css, /\.workbench\[data-view="map"\] \.col-rec \{ display: none; \}/);
  assert.match(css, /\.stack \.seg\.w/);
  assert.match(css, /\.switch-banner/);
});

/* ── ④ env_today 자동 갱신 파이프라인 ── */
t('env_today 자동 갱신 워크플로·생성 스크립트·자료가 그대로다', () => {
  assert.ok(existsSync(new URL('../.github/workflows/env-daily.yml', import.meta.url)));
  assert.ok(existsSync(new URL('../scripts/fetch_env_today.py', import.meta.url)));
  const wf = read('.github/workflows/env-daily.yml');
  assert.match(wf, /fetch_env_today\.py/);
  assert.match(wf, /env_today/);
  const snap = JSON.parse(read('data/env_today.json'));
  ['generated_at', 'forecast_base', 'sources', 'sites'].forEach((k) => assert.ok(k in snap, k + ' 누락'));
  assert.ok(Object.keys(snap.sites).length > 0);
});

t('화면이 읽는 env_today 경로가 저장소 자료와 맞는다', () => {
  assert.match(app, /fetch\('data\/env_today\.json'/);
  assert.ok(existsSync(new URL('../data/env_today.json', import.meta.url)));
});

console.log(`\n${n}개 시험 통과 (page wiring)`);
