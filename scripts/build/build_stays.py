"""호텔(4성급 이상)·리조트 후보 → data/stays.json

입력
  1) 호텔: 문화체육관광부_전국호텔현황 CSV(공공데이터포털 15118900, 기준일 2026-06-01 판, 열: 연번·등급 인정처·
     호텔업 구분·결정 등급·등급 결정일·지역·호텔명·객실수·주소·전화번호·홈페이지). 좌표 열은 없다.
  2) 리조트(선택): 직접 정리한 CSV(열: 이름·주소·근거·근거URL). 관광진흥법상 리조트(휴양콘도미니엄업 등)에는
     공식 '성급'이 없으므로, '치유 콘셉트' 근거(예: 한국관광공사 웰니스관광지 선정)를 근거 열에 적은 곳만 받는다.
  3) 좌표: KAKAO_REST_KEY 환경변수가 있으면 카카오 주소검색으로 지오코딩한다. 없으면 --coords CSV(이름,위도,경도)를 쓴다.
  4) 수관 피복: ESA WorldCover 2021 v200 타일 폴더(--tiles, 예: N36E126.tif). scripts/build/canopy.py 사용.

포함 기준(_meta.criteria에도 같은 내용을 적는다)
  · 호텔: '결정 등급'이 5성 또는 4성(등급 유효기간 3년: 등급 결정일이 기준일로부터 3년 이내)
  · 자연환경: 좌표 반경 1 km 수관(Tree cover) 비율 ≥ 기준값. 기본 기준값 = 공식 자연휴양림 185곳의 하위 10% 값
    (data/forests_nearby.json에서 계산, 2026-12-13 기준 77.6%). '휴양림 수준의 숲 환경'을 뜻하며 --min-tree로 바꿀 수 있다.
  · 좌표·피복을 확인하지 못한 곳은 included=false로 남기고 이유를 적는다(추측으로 넣지 않음).

사용
  python3 scripts/build/build_stays.py --hotels 전국호텔현황.csv --tiles <worldcover_dir> [--resorts 리조트.csv]
        [--coords 좌표.csv] [--asof 2026-06-01] [--min-tree 77.6] --out data/stays.json
  그다음 python3 scripts/build/facilities_expanded.py . 로 data-expanded.js를 다시 만든다.
"""
import argparse, csv, datetime as dt, json, os, statistics, sys, urllib.parse, urllib.request

sys.path.insert(0, os.path.dirname(__file__))

ap = argparse.ArgumentParser()
ap.add_argument('--hotels', required=True)
ap.add_argument('--resorts')
ap.add_argument('--coords')
ap.add_argument('--tiles', required=True)
ap.add_argument('--asof', default='2026-06-01')
ap.add_argument('--min-tree', type=float)
ap.add_argument('--out', default='data/stays.json')
a = ap.parse_args()

root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
rf = [f['tree_pct_1km'] for f in json.load(open(os.path.join(root, 'data/forests_nearby.json'), encoding='utf-8'))['forests']
      if f['kind'] == '자연휴양림' and f.get('tree_pct_1km') is not None]
rf.sort()
min_tree = a.min_tree if a.min_tree is not None else rf[len(rf) // 10]


def read_csv(p):
    for enc in ('utf-8-sig', 'cp949', 'euc-kr'):
        try:
            return list(csv.DictReader(open(p, encoding=enc)))
        except UnicodeDecodeError:
            continue
    raise SystemExit('CSV 인코딩을 읽지 못함: ' + p)


coords = {}
if a.coords:
    for r in read_csv(a.coords):
        coords[r['이름'].strip()] = (float(r['위도']), float(r['경도']))
KEY = os.environ.get('KAKAO_REST_KEY')


def geocode(name, addr):
    if name in coords: return coords[name], '좌표 CSV'
    if not KEY or not addr: return None, None
    q = urllib.parse.urlencode({'query': addr})
    req = urllib.request.Request('https://dapi.kakao.com/v2/local/search/address.json?' + q,
                                 headers={'Authorization': 'KakaoAK ' + KEY})
    docs = json.loads(urllib.request.urlopen(req, timeout=20).read()).get('documents') or []
    if not docs: return None, None
    return (float(docs[0]['y']), float(docs[0]['x'])), '카카오 주소검색'


from canopy import TreeCover  # noqa: E402  (rasterio 필요)
tc = TreeCover(a.tiles)
asof = dt.date.fromisoformat(a.asof)
stays = []


def judge(rec, latlng, how):
    if not latlng:
        rec.update(included=False, why='좌표 미확보')
        return
    rec['lat'], rec['lng'] = latlng
    rec['source'].append('좌표: ' + how)
    c = tc.frac(latlng[0], latlng[1], 1000)
    if not c:
        rec.update(included=False, why='수관 피복 계산 불가(타일 없음)')
        return
    rec['treeCover'] = c['tree']
    rec['builtCover'] = c['built']
    rec['source'].append('ESA WorldCover 2021 v200 수관 피복률(반경 1 km)')
    ok = c['tree'] >= min_tree
    rec.update(included=ok, why=None if ok else '수관 피복 %.1f%% < 기준 %.1f%%' % (c['tree'], min_tree))


for i, r in enumerate(read_csv(a.hotels), 1):
    grade = (r.get('결정 등급') or r.get('결정등급') or '').strip()
    if not grade.startswith(('5', '4')): continue
    try:
        decided = dt.date.fromisoformat((r.get('등급 결정일') or r.get('등급결정일') or '').strip()[:10])
    except ValueError:
        decided = None
    name = r['호텔명'].strip()
    rec = {'id': 'ht_%03d' % i, 'name': name, 'type': 'hotel', 'grade': grade, 'gradeDate': decided.isoformat() if decided else None,
           'operator': '민간', 'org': None, 'address': r.get('주소', '').strip(), 'phone': (r.get('전화번호') or '').strip() or None,
           'homepage': (r.get('홈페이지') or '').strip() or None, 'rooms': r.get('객실수'),
           'elevation': None, 'terrain': None,
           'source': ['문화체육관광부_전국호텔현황(공공데이터포털 15118900, 기준일 %s) 결정 등급 %s' % (a.asof, grade)]}
    if decided and (asof - decided).days > 365 * 3:
        rec.update(included=False, why='등급 결정일이 기준일로부터 3년 초과(유효기간 확인 필요)')
    else:
        judge(rec, *geocode(name, rec['address']))
    stays.append(rec)

if a.resorts:
    for i, r in enumerate(read_csv(a.resorts), 1):
        if not (r.get('근거') or '').strip():
            continue
        rec = {'id': 'rs_%03d' % i, 'name': r['이름'].strip(), 'type': 'resort', 'operator': '민간', 'org': None,
               'address': r['주소'].strip(), 'elevation': None, 'terrain': None,
               'source': ['치유 콘셉트 근거: ' + r['근거'].strip() + ((' ' + r['근거URL'].strip()) if r.get('근거URL') else '')]}
        judge(rec, *geocode(rec['name'], rec['address']))
        stays.append(rec)

meta = {'built': dt.date.today().isoformat(), 'asof': a.asof,
        'criteria': {'hotel_grade': '결정 등급 5성·4성, 등급 결정일 3년 이내',
                     'resort': '공식 성급 없음 → 치유 콘셉트 근거(예: 한국관광공사 웰니스관광지 선정)를 적은 곳만',
                     'nature': '반경 1 km 수관 피복률 ≥ %.1f%% (공식 자연휴양림 하위 10%%, ESA WorldCover 2021)' % min_tree},
        'counts': {'checked': len(stays), 'included': sum(1 for s in stays if s.get('included'))}}
json.dump({'_meta': meta, 'stays': stays}, open(a.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(meta['counts'])
