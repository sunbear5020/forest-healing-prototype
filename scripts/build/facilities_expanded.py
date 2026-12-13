"""숲결 4축 화면 추천 대상 확대(v0.9) — data-expanded.js 생성

추천 대상 = data.js FORESTS(상세 프로필 12곳) + 이 스크립트가 만드는 EXTRA_FACILITIES.

출처(항목마다 source 필드로 남긴다)
· 자연휴양림 186곳: 공공데이터포털 전국휴양림표준데이터(15013111) — data/forests_nearby.json에 정리된 값
· 치유의숲 38곳: 산림청 전국 치유의숲 좌표(15110279, 2023-09-22) — data/forests_nearby.json
· 수관 피복률(반경 1 km): ESA WorldCover 10m 2021 v200(CC BY 4.0) — data/forests_nearby.json·facility_env.json
· 한국산림복지진흥원 소속 산림복지시설: 숲나들e 시설 페이지(sooperang.go.kr, hmpgId별) 주소, 2026-12-13 확인
· 진흥원 시설 6곳(F05~F08·F11·F14) 좌표·표고·경사: 연구설계/시설좌표_검수본.csv·수치지형도 5 m DEM — data/facility_env.json

원칙
· 국공립만 넣는다(2026-12-13 연구책임자 결정). 사립 휴양림·치유의숲과 호텔·리조트는 넣지 않는다.
· 확인한 값만 넣는다. 좌표·표고·임상을 모르면 null로 두고 화면에 '미확보'로 표시한다.
· 시설 프로필(목적 점수·실내 대체 역량·일반 활동)은 engine/facility-profile.js의 유형 기본값(시연값)으로 채운다.
· 임상도(facility_env.stands)는 기존 결정대로 점수에 쓰지 않는다.

사용: python3 scripts/build/facilities_expanded.py <저장소 경로>
"""
import json, os, sys

root = sys.argv[1] if len(sys.argv) > 1 else '.'
J = lambda p: json.load(open(os.path.join(root, p), encoding='utf-8'))
nearby = J('data/forests_nearby.json')
fenv = J('data/facility_env.json')['facilities']
sites = {s['name']: s['id'] for s in J('data/sites.json')['sites']}

SIDO = [  # (주소 첫 낱말 접두, 짧은 이름, 권역)
    ('서울', '서울', '수도권'), ('경기', '경기', '수도권'), ('인천', '인천', '수도권'),
    ('강원', '강원', '강원'), ('충청북', '충북', '충청'), ('충북', '충북', '충청'), ('충청남', '충남', '충청'),
    ('충남', '충남', '충청'), ('대전', '대전', '충청'), ('세종', '세종', '충청'),
    ('전북', '전북', '전라'), ('전라북', '전북', '전라'), ('전남광주', '전남', '전라'), ('전라남', '전남', '전라'),
    ('전남', '전남', '전라'), ('광주', '광주', '전라'),
    ('경상북', '경북', '경상'), ('경북', '경북', '경상'), ('경상남', '경남', '경상'), ('경남', '경남', '경상'),
    ('대구', '대구', '경상'), ('부산', '부산', '경상'), ('울산', '울산', '경상'), ('제주', '제주', '제주')]


def place(addr):
    head, *rest = addr.split()
    for pre, short, reg in SIDO:
        if head.startswith(pre):
            sigungu = ' '.join(rest[:2]) if rest and rest[0].endswith('시') and len(rest) > 1 and rest[1].endswith(('구', '군')) else (rest[0] if rest else '')
            return short, sigungu, reg
    raise ValueError('권역 판정 불가: ' + addr)


def canopy_class(tree):
    if tree is None: return None
    return '상' if tree >= 80 else ('중' if tree >= 60 else '하')


SRC_RF = '공공데이터포털 전국휴양림표준데이터(15013111)'
SRC_HF = '산림청 전국 치유의숲 좌표(공공데이터포털 15110279, 2023-09-22)'
SRC_SOOP = '숲나들e 시설 안내(sooperang.go.kr) 주소, 2026-12-13 확인'
SRC_TREE = 'ESA WorldCover 2021 v200 수관 피복률(반경 1 km)'
OWNER = {'국유림': '국립', '공유림': '공립', '사유림': '사립', '국립': '국립', '공립': '공립', '사립': '사립'}

# data.js FORESTS(상세 프로필) 또는 진흥원 목록과 겹치는 산림청 치유의숲 → 중복 제외
DUP_HF = {'대운산 치유의 숲', '국립 양평 치유의 숲', '산음 치유의 숲', '대관령 치유의 숲', '청태산 치유의 숲',
          '제천 치유의 숲', '예산 치유의 숲', '곡성 치유의 숲', '장성 치유의 숲', '만연산 치유의 숲',
          '김천 치유의 숲', '서귀포 치유의 숲'}

out = []

# ① 진흥원 소속 산림복지시설 중 data.js FORESTS에 없는 곳
#    F05~F14: 좌표·표고·경사는 facility_env.json(검수본 좌표, 5 m DEM). 나머지는 숲나들e 주소만(좌표 미확보).
KFWI = [
    # id, 이름, 유형, 숲나들e hmpgId, 주소(숲나들e)
    ('F05', '국립장성숲체원', 'forest_center', 'FA00002', None),
    ('F06', '국립청도숲체원', 'forest_center', 'FA00004', None),
    ('F07', '국립대전숲체원', 'forest_center', 'FA00005', None),
    ('F08', '국립양평치유의숲', 'healing_forest', 'FT00002', None),
    ('F11', '국립김천치유의숲', 'healing_forest', 'FT00005', None),
    ('F14', '국립곡성치유의숲', 'healing_forest', 'FT00008', None),
    ('kf_chuncheon', '국립춘천숲체원', 'forest_center', 'FA00006', '강원 춘천시 신북읍 장본2길 331'),
    ('kf_naju', '국립나주숲체원', 'forest_center', 'FA00007', '전남광주통합특별시 나주시 경현동 850'),
    ('kf_gimhae', '국립김해숲체원', 'forest_center', 'FA00008', '경남 김해시 상동면 숲체원길 300'),
    ('kf_jinan', '국립진안고원산림치유원', 'healing_center', 'FT00012', '전북특별자치도 진안군 백운면 백운동로 473'),
    ('kf_hwasun', '국립화순치유의숲', 'healing_forest', 'FT00009', '전남광주통합특별시 화순군 한천면 용암길 58-21'),
    ('kf_seunghaksan', '국립부산승학산치유의숲', 'healing_forest', 'FT00010', '부산광역시 사하구 제석로 201'),
    ('kf_gochang', '국립고창치유의숲', 'healing_forest', 'FT00011', '전북특별자치도 고창군 고창읍 수랑동길 85'),
    ('kf_iksan', '국립익산치유의숲', 'healing_forest', 'FT00013', '전북특별자치도 익산시 웅포면 함라산길 623'),
]


def slope_class(deg):
    """5 m DEM 반경 500 m 평균 경사 → 화면의 지형 3구분(8°≈14% 완만, 25° 초과 급경사; data/terrain.json 기준)"""
    if deg is None: return None
    return '완만' if deg < 8 else ('보통' if deg <= 25 else '산악')


for fid, name, ftype, hmpg, addr in KFWI:
    rec = {'id': fid, 'name': name, 'type': ftype, 'operator': '국립', 'org': '한국산림복지진흥원',
           'facilityId': fid if fid.startswith('F') else None, 'hmpgId': hmpg,
           'source': [SRC_SOOP + ' (hmpgId ' + hmpg + ')']}
    e = fenv.get(fid)
    if e:
        t = e['fixed']['terrain']
        can = e['fixed'].get('canopy_1km') or {}
        rec.update(address=e['address'], lat=e['lat'], lng=e['lng'],
                   elevation=round(t['point_elev']) if t.get('point_elev') is not None else None,
                   slopeDeg=(t.get('r500') or {}).get('slope_mean_deg'),
                   treeCover=can.get('tree'))
        rec['terrain'] = slope_class(rec['slopeDeg'])
        rec['source'] += ['좌표: 공공데이터포털 15061976 기반 시설좌표 검수본', '표고·경사: 국토지리정보원 수치지형도 5 m DEM(연구실 구축)', SRC_TREE]
    else:
        rec.update(address=addr, lat=None, lng=None, elevation=None, treeCover=None, terrain=None)
    out.append(rec)

# ② 산림청 치유의숲(2023) 중 중복 아닌 곳
for f in nearby['forests']:
    if f['kind'] != '치유의숲' or f['name'] in DUP_HF: continue
    out.append({'id': sites.get(f['name']) or ('hf_' + str(len(out))), 'name': f['name'], 'type': 'healing_forest',
                'operator': OWNER.get(f['owner'], f['owner']), 'org': None, 'address': f['addr'],
                'lat': f['lat'], 'lng': f['lng'], 'elevation': None, 'terrain': None,
                'treeCover': f.get('tree_pct_1km'), 'phone': f.get('phone'), 'source': [SRC_HF, SRC_TREE]})

# ③ 자연휴양림(표준데이터)
i = 0
for f in nearby['forests']:
    if f['kind'] != '자연휴양림': continue
    i += 1
    out.append({'id': 'rf_%03d' % i, 'name': f['name'], 'type': 'recreation_forest',
                'operator': OWNER.get(f['owner'], f['owner']), 'org': None, 'address': f['addr'],
                'lat': f['lat'], 'lng': f['lng'], 'elevation': None, 'terrain': None,
                'treeCover': f.get('tree_pct_1km'), 'phone': f.get('phone'), 'stay': bool(f.get('stay')),
                'areaM2': f.get('area_m2'), 'source': [SRC_RF, SRC_TREE]})

# ④ 국공립으로 한정 — 사립은 뺀다
private = [r for r in out if r['operator'] not in ('국립', '공립')]
out = [r for r in out if r['operator'] in ('국립', '공립')]

for r in out:
    if r.get('address'):
        r['sido'], r['sigungu'], r['region'] = place(r['address'])
    r['canopy'] = canopy_class(r.get('treeCover'))

ids = [r['id'] for r in out]
assert len(ids) == len(set(ids)), '중복 id'

meta = {
    'built': '2026-12-13',
    'counts': {t: sum(1 for r in out if r['type'] == t) for t in
               ['healing_center', 'healing_forest', 'forest_center', 'recreation_forest']},
    'scope': '국공립(국립·공립)만',
    'excluded': [
        {'name': '사립 시설 %d곳(자연휴양림 %d·치유의숲 %d)' % (len(private), sum(1 for r in private if r['type'] == 'recreation_forest'), sum(1 for r in private if r['type'] == 'healing_forest')),
         'reason': '추천 대상을 국공립으로 한정(2026-12-13 연구책임자 결정)'},
        {'name': '호텔·리조트', 'reason': '추천 대상을 국공립으로 한정하면서 제외(2026-12-13 연구책임자 결정)'},
        {'name': '국립다도해산림치유원(고흥)', 'reason': '2026-01 기준 예비타당성조사 추진 단계로 미개원(파이낸셜뉴스 2026-01-04)'},
        {'name': '국립횡성숲체원', 'reason': 'data.js의 청태산 치유의 숲과 같은 시설로 본 기존 대응(F03)을 유지'},
        {'name': '산림청 치유의숲 목록과 data.js가 겹치는 12곳', 'reason': '상세 프로필이 있는 data.js 항목만 남김'},
        {'name': '2023-09 이후 새로 연 공립 치유의숲', 'reason': '공식 최신 목록을 확보하지 못해 넣지 않음(확인 후 추가)'}],
}
js = ('/* 자동 생성: scripts/build/facilities_expanded.py — 직접 고치지 말고 스크립트를 다시 돌린다.\n'
      '   추천 대상 확대(v0.9, 국공립 한정 v0.9.1). 프로필은 engine/facility-profile.js가 유형 기본값(시연값)으로 채운다. */\n'
      'const EXTRA_META = ' + json.dumps(meta, ensure_ascii=False) + ';\n'
      'const EXTRA_FACILITIES = ' + json.dumps(out, ensure_ascii=False, separators=(',', ':')) + ';\n')
open(os.path.join(root, 'data-expanded.js'), 'w', encoding='utf-8').write(js)
print(meta['counts'], len(out))
