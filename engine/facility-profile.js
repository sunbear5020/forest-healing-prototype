/* 숲결 (Soopgyeol) — engine/facility-profile.js
   추천 대상 확대(v0.9): 시설 유형 정의와, 상세 프로필이 없는 시설을 4축 엔진이 읽을 수 있는 모양으로 채우는 함수.

   · data.js FORESTS 12곳은 기관 자료로 정리한 '상세 프로필'이라 그대로 쓴다(profileLevel 'curated').
   · data-expanded.js EXTRA_FACILITIES(공공데이터·숲나들e에서 확인한 시설)는 이름·주소·좌표·수관 피복 등 확인한 값만 있다.
     목적 점수·실내 대체 역량·일반 활동은 아래 유형 기본값(시연값)으로 채우고 profileLevel 'type'으로 표시한다.
   · 유형 일반 활동은 '그 시설의 프로그램'이 아니다. 화면에 '유형 일반 활동(시설 프로그램 아님)'으로 적는다.
   · 표고·지형·무장애·임상을 모르면 null/'미상'으로 두고, 엔진은 그 항목을 중립값으로 계산한다.

   브라우저: window.SoopProfile · Node: require('./engine/facility-profile.js')
   ========================================================================= */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SoopProfile = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* 시설 유형. order는 화면 칩 순서, color는 지도 점 색. 숫자는 모두 시연값(근거 전 기본값). */
  var TYPES = {
    healing_center: {
      key: 'healing_center', label: '산림치유원', short: '치유원', order: 1, color: '#2F6B4F', group: 'forest',
      shelter: 90, access: '근교형',
      purpose: { stress: 86, sleep: 86, respiratory: 84, family: 86, vitality: 86 },
      offset: { _: 0 },
      factors: ['피톤치드', '음이온', '경관'],
      indoor: '치유센터·숙박시설(운영 여부 시설 확인)',
      activities: [
        { name: '치유숲길 걷기', setting: '실외', difficulty: '낮음', minutes: 90, tags: ['stress', 'respiratory', 'family', 'vitality'], indoorAlt: '실내 치유 프로그램(운영 여부 확인)' },
        { name: '실내 산림치유 프로그램', setting: '실내', difficulty: '낮음', minutes: 60, tags: ['stress', 'sleep'] }
      ]
    },
    healing_forest: {
      key: 'healing_forest', label: '치유의숲', short: '치유의숲', order: 2, color: '#3E8E5E', group: 'forest',
      shelter: 50, access: '근교형',
      purpose: { stress: 84, sleep: 82, respiratory: 82, family: 80, vitality: 80 },
      offset: { _: 0 },
      factors: ['피톤치드', '음이온'],
      indoor: '치유센터 유무 시설 확인',
      activities: [
        { name: '치유숲길 걷기', setting: '실외', difficulty: '낮음', minutes: 90, tags: ['stress', 'respiratory', 'family', 'vitality'], indoorAlt: '치유센터 실내 프로그램(운영 여부 확인)' },
        { name: '산림치유 프로그램(예약)', setting: '실내외', difficulty: '낮음', minutes: 120, tags: ['stress', 'sleep'] }
      ]
    },
    forest_center: {
      key: 'forest_center', label: '숲체원', short: '숲체원', order: 3, color: '#C0892B', group: 'forest',
      shelter: 80, access: '근교형',
      purpose: { stress: 80, sleep: 82, respiratory: 78, family: 88, vitality: 82 },
      offset: { _: -2, family: 0 },
      factors: ['피톤치드', '경관'],
      indoor: '숙박·교육동(운영 여부 시설 확인)',
      activities: [
        { name: '숲길 산책', setting: '실외', difficulty: '낮음', minutes: 60, tags: ['family', 'stress', 'vitality'], indoorAlt: '실내 산림교육(운영 여부 확인)' },
        { name: '산림교육·체험 프로그램(예약)', setting: '실내외', difficulty: '낮음', minutes: 120, tags: ['family', 'vitality'] }
      ]
    },
    recreation_forest: {
      key: 'recreation_forest', label: '자연휴양림', short: '휴양림', order: 4, color: '#4F7FA8', group: 'forest',
      shelter: 30, shelterStay: 55, access: '원거리형',
      purpose: { stress: 80, sleep: 78, respiratory: 78, family: 84, vitality: 80 },
      purposeStay: { sleep: 82 },
      offset: { _: -4, family: -2 },
      offsetStay: { sleep: -2 },
      factors: ['피톤치드'],
      indoor: '숙박시설 유무는 표준데이터 기준(시설별 확인)',
      activities: [
        { name: '숲길 자율 산책', setting: '실외', difficulty: '낮음', minutes: 60, tags: ['stress', 'family', 'vitality', 'respiratory'], indoorAlt: '숙소 휴식(숙박 시설이 있을 때)' }
      ],
      stayActivity: { name: '숲속 숙박 휴식', setting: '실내', difficulty: '낮음', minutes: 720, tags: ['sleep', 'family'] }
    },
    hotel: {
      key: 'hotel', label: '호텔(4성급 이상)', short: '호텔', order: 5, color: '#8A5AA8', group: 'stay',
      shelter: 98, access: '근교형',
      purpose: { stress: 80, sleep: 84, respiratory: 72, family: 82, vitality: 76 },
      factors: ['경관'],
      indoor: '객실·부대시설(시설별 확인)',
      activities: [
        { name: '주변 숲길 산책', setting: '실외', difficulty: '낮음', minutes: 60, tags: ['stress', 'vitality', 'family'], indoorAlt: '객실·실내 휴식' },
        { name: '객실·실내 휴식', setting: '실내', difficulty: '낮음', minutes: 120, tags: ['sleep', 'stress'] }
      ]
    },
    resort: {
      key: 'resort', label: '치유형 리조트', short: '리조트', order: 6, color: '#B0567A', group: 'stay',
      shelter: 94, access: '원거리형',
      purpose: { stress: 82, sleep: 84, respiratory: 74, family: 86, vitality: 80 },
      factors: ['경관'],
      indoor: '숙박·웰니스 시설(시설별 확인)',
      activities: [
        { name: '주변 숲길 산책', setting: '실외', difficulty: '낮음', minutes: 60, tags: ['stress', 'vitality', 'family'], indoorAlt: '실내 웰니스 시설(운영 여부 확인)' },
        { name: '웰니스 프로그램(시설 확인)', setting: '실내', difficulty: '낮음', minutes: 90, tags: ['sleep', 'stress'] }
      ]
    }
  };
  var TYPE_KEYS = Object.keys(TYPES).sort(function (a, b) { return TYPES[a].order - TYPES[b].order; });

  /* data.js FORESTS(상세 프로필 12곳)의 유형 */
  var CURATED_TYPE = {
    daslim: 'healing_center',
    chilgok: 'forest_center'
  };

  var GENERIC_NOTE = '유형 일반 활동(시설 프로그램 아님)';

  function short(name) {
    return String(name).replace(/^국립\s?/, '').replace(/\s?(자연휴양림|치유의\s?숲|숲체원|산림치유원)$/, '') || name;
  }

  /* 상세 프로필(FORESTS) 보강: 유형·정보 수준만 붙인다 */
  function tagCurated(f) {
    f.type = f.type || CURATED_TYPE[f.id] || 'healing_forest';
    f.profileLevel = 'curated';
    f.mappable = f.lat != null && f.lng != null;
    return f;
  }

  /* 목적 기본값 규칙(시연값):
     모르는 값을 '최하'로 두지 않도록, 상세 프로필 시설(FORESTS)의 목적별 중앙값을 기준으로 삼고
     유형별 offset을 더한다. 치유원·치유의숲 0, 숲체원 -2(가족·시니어 0), 휴양림 -4(가족·시니어 -2, 숙박 있으면 수면 -2).
     호텔·리조트는 아직 자료가 없어 위 purpose 고정값을 쓴다. 기준(base)이 없으면 purpose 고정값을 쓴다. */
  function median(arr) {
    var a = arr.filter(function (v) { return typeof v === 'number'; }).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    var n = a.length;
    return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
  }
  function curatedBase(curated) {
    var keys = ['stress', 'sleep', 'respiratory', 'family', 'vitality'];
    var base = {};
    keys.forEach(function (k) {
      base[k] = median((curated || []).map(function (f) { return f.purpose ? f.purpose[k] : null; }));
    });
    return base;
  }
  function typePurpose(t, stay, base) {
    var out = {};
    Object.keys(t.purpose).forEach(function (k) {
      if (t.offset && base && base[k] != null) {
        var off = t.offset[k] != null ? t.offset[k] : t.offset._;
        if (stay && t.offsetStay && t.offsetStay[k] != null) off = t.offsetStay[k];
        out[k] = Math.round(base[k] + off);
      } else {
        out[k] = t.purpose[k];
        if (stay && t.purposeStay && t.purposeStay[k] != null) out[k] = t.purposeStay[k];
      }
    });
    return out;
  }

  /* EXTRA_FACILITIES 레코드 → 4축 엔진이 읽는 시설 객체. base는 curatedBase() 결과(없어도 됨). */
  function expand(rec, base) {
    var t = TYPES[rec.type];
    if (!t) throw new Error('알 수 없는 시설 유형: ' + rec.type);
    var stay = rec.stay === true;
    var purpose = typePurpose(t, stay, base);
    var programs = t.activities.map(function (a) {
      return {
        name: a.name, target: '전연령', minutes: a.minutes, difficulty: a.difficulty, setting: a.setting,
        activities: GENERIC_NOTE + ' · 실제 운영 여부와 일정은 시설에 확인', tags: a.tags.slice(),
        indoorAlt: a.indoorAlt || null, generic: true
      };
    });
    if (stay && t.stayActivity) {
      var s = t.stayActivity;
      programs.push({ name: s.name, target: '전연령', minutes: s.minutes, difficulty: s.difficulty, setting: s.setting,
        activities: GENERIC_NOTE + ' · 표준데이터에 숙박 시설이 있는 곳', tags: s.tags.slice(), indoorAlt: null, generic: true });
    }
    var elev = rec.elevation == null ? null : +rec.elevation;
    var gradeTxt = rec.grade ? ' · 등급 ' + rec.grade : '';
    return {
      id: rec.id,
      name: rec.name,
      short: short(rec.name),
      type: rec.type,
      profileLevel: 'type',
      region: rec.region,
      sido: rec.sido || '',
      sigungu: rec.sigungu || '',
      address: rec.address || '',
      lat: rec.lat, lng: rec.lng,
      mappable: rec.lat != null && rec.lng != null,
      operator: rec.operator || '미상',
      org: rec.org || (t.label + ' · ' + (rec.operator || '운영주체 미상')),
      phone: rec.phone || null,
      homepage: rec.homepage || null,
      hmpgId: rec.hmpgId || null,
      grade: rec.grade || null,
      area: rec.areaM2 ? '면적 ' + Math.round(rec.areaM2 / 10000) + 'ha(표준데이터)' : '미확보',
      elevation: { base: elev, range: elev == null ? '표고 미확보' : '대표점 표고 ' + elev + 'm' },
      terrain: rec.terrain || '미상',
      terrainNote: rec.slopeDeg != null ? '대표점 반경 500 m 평균 경사 ' + rec.slopeDeg + '°(5 m DEM)' : '지형 정보 미확보',
      access: t.access,
      barrierFree: null,
      barrierNote: '무장애 시설 정보 미확보(방문 전 시설 확인)',
      forestType: '미상',
      species: [],
      ageClass: '',
      canopy: rec.canopy || null,
      treeCover: rec.treeCover == null ? null : rec.treeCover,
      factors: t.factors.slice(),
      feature: t.label + gradeTxt + '. 시설 상세 프로필 구축 전이라 목적 점수·실내 대체 역량은 유형 기본값(시연값)입니다.' +
        (rec.treeCover != null ? ' 반경 1 km 수관 피복 ' + rec.treeCover + '%.' : ''),
      shelter: stay && t.shelterStay ? t.shelterStay : t.shelter,
      indoorFacilities: t.indoor,
      seasons: '운영 기간 시설 확인',
      purpose: purpose,
      cautions: ['시설 상세 정보(프로그램·무장애·휴무일)는 방문 전 시설에 확인해야 합니다.'],
      programs: programs,
      evidence: rec.facilityId ? 'measured' : 'typed',
      facilityId: rec.facilityId || null,
      phyto: 'none',
      source: rec.source || [],
      stay: stay
    };
  }

  function buildAll(curated, extra) {
    var list = (curated || []).map(tagCurated);
    var base = curatedBase(curated);
    (extra || []).forEach(function (r) { list.push(expand(r, base)); });
    return list;
  }

  function countByType(list) {
    var c = {};
    TYPE_KEYS.forEach(function (k) { c[k] = 0; });
    (list || []).forEach(function (f) { c[f.type] = (c[f.type] || 0) + 1; });
    return c;
  }

  return { TYPES: TYPES, TYPE_KEYS: TYPE_KEYS, CURATED_TYPE: CURATED_TYPE, GENERIC_NOTE: GENERIC_NOTE,
    expand: expand, curatedBase: curatedBase, tagCurated: tagCurated, buildAll: buildAll, countByType: countByType };
}));
