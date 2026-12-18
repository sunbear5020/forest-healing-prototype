"""③층 실황 편차용 오늘·내일 환경 스냅샷(data/env_today.json)
· 기상청 단기예보(VilageFcstInfoService_2.0/getVilageFcst): 시설 좌표 격자(5 km)의 10~16시 값
· 에어코리아 시도별 실시간(ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty): 시설이 있는 시도 측정소 PM2.5 중앙값
  ※ 측정소 위치 API(MsrstnInfoInqireSvc)가 미승인이라 '시설 인근 측정소'가 아니라 '시도 중앙값'이다.
· 앙상블 확률 예보(scripts/fetch_env_ensemble.mjs): Open-Meteo ECMWF IFS ENS 0.25° 51멤버로
  시설·날짜별 W 분포와 적합·쾌적·강수·강풍 확률을 만들어 같은 JSON의 'ensemble'에 넣는다.
  (워크플로가 env_today.json만 커밋하므로 별도 파일 대신 이 JSON에 합친다. 실패하면 이전 값을 유지한다.)

장애 대응(2026-12-18)
· data.go.kr 호출은 한 번에 ENV_API_TIMEOUT(기본 8초) × ENV_API_TRIES(기본 2회)까지만 시도하고,
  전체 호출 합계가 ENV_API_BUDGET(기본 420초)을 넘거나 연속 ENV_API_BREAKER(기본 3건) 실패하면
  회로를 열어 남은 호출을 즉시 건너뛴다. 예전에는 시도 12 + 격자 44곳을 각각 30초×4회씩
  재시도해 야간 장애 때 2시간 30분을 매달렸다(2026-12-18 00:21 KST 실행 50087120846).
· 공공 API가 시간 초과·실패해도 앙상블(Open-Meteo)은 따로 받아 저장한다. 실패한 시설은
  이전 스냅샷의 예보·PM 값을 물려받고 stale 표시를 남긴다(이전 값이 없으면 error만 남긴다).
· 앙상블이 새로 갱신되고 JSON이 유효하면 공공 API가 전부 실패해도 종료 코드 0으로 끝나
  워크플로가 앙상블을 커밋할 수 있게 한다. 공공 API·앙상블이 모두 실패했을 때만 종료 코드 1이며
  이때는 기존 data/env_today.json을 건드리지 않는다.

환경변수 DATA_GO_KR_KEY 필요. GitHub Actions(.github/workflows/env-daily.yml)가 매일 실행해 커밋한다.
API 키는 저장소 Secrets에만 두고, 브라우저에는 결과 JSON만 공개한다.
"""
import os, json, math, time, statistics, subprocess, shutil, urllib.request, urllib.error, urllib.parse, datetime as dt, sys

KEY = os.environ.get('DATA_GO_KR_KEY', '')
ROOT = os.path.join(os.path.dirname(__file__), '..')
KST = dt.timezone(dt.timedelta(hours=9))

# 공공데이터포털(data.go.kr) 호출 제한 — 야간 장애 때도 몇 분 안에 끝나도록 묶는다.
DEFAULT_TIMEOUT = 8.0     # 한 번의 소켓 연결·읽기 제한(초)
DEFAULT_TRIES = 2         # 한 호출의 시도 횟수
DEFAULT_BUDGET = 420.0    # 공공 API 호출 전체에 쓸 수 있는 시간(초). 정상 응답도 호출당 3~5초 걸려 56회면 4분 안팎이다
DEFAULT_BREAKER = 3       # 연속 실패가 이만큼 쌓이면 남은 호출을 건너뛴다
DEFAULT_BACKOFF = 1.5     # 재시도 전 대기(초) × 시도 번호

KMA_URL = 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst'
AIRKOREA_URL = 'https://apis.data.go.kr/B552584/ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty'


def _env_num(name, default, cast=float):
    try:
        v = cast(os.environ.get(name, default))
        return v if v > 0 else default
    except Exception:
        return default


def _load_json(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def write_json_atomic(path, data):
    """임시 파일에 쓰고 JSON으로 다시 읽어 검증한 뒤 바꿔 넣는다(중간에 끊겨도 깨진 JSON이 남지 않게)."""
    text = json.dumps(data, ensure_ascii=False, indent=1)
    json.loads(text)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp, path)


class PublicApiError(RuntimeError):
    """공공 API 호출 실패. kind: failed | circuit_open | budget"""
    def __init__(self, message, kind='failed'):
        super().__init__(message)
        self.kind = kind


class PublicApiClient:
    """data.go.kr 호출을 시간·횟수 안에서 제한한다.

    · 한 호출: timeout 초 소켓 제한 × tries 회(사이에 짧은 백오프)
    · 전체 호출 합계가 budget 초를 넘으면 더 시도하지 않는다
    · 연속 breaker 건 실패하면 회로를 열어 남은 호출은 네트워크를 타지 않고 즉시 건너뛴다
    """
    def __init__(self, key=None, timeout=None, tries=None, budget=None, breaker=None,
                 backoff=DEFAULT_BACKOFF, opener=None, sleep_fn=None, clock=None):
        self.key = KEY if key is None else key
        self.timeout = float(timeout if timeout is not None else _env_num('ENV_API_TIMEOUT', DEFAULT_TIMEOUT))
        self.tries = int(tries if tries is not None else _env_num('ENV_API_TRIES', DEFAULT_TRIES, int))
        self.budget = float(budget if budget is not None else _env_num('ENV_API_BUDGET', DEFAULT_BUDGET))
        self.breaker = int(breaker if breaker is not None else _env_num('ENV_API_BREAKER', DEFAULT_BREAKER, int))
        self.backoff = float(backoff)
        self.opener = opener or urllib.request.urlopen
        self._sleep = sleep_fn or time.sleep
        self._clock = clock or time.monotonic
        self.deadline = self._clock() + self.budget
        self.consecutive_failures = 0
        self.tripped = False
        self.stats = {'ok': 0, 'failed': 0, 'skipped': 0}

    def _redact(self, value):
        s = str(value)
        return s.replace(self.key, '***') if self.key else s

    def get(self, url, params):
        if self.tripped:
            self.stats['skipped'] += 1
            raise PublicApiError('circuit open — data.go.kr 호출 실패가 이어져 건너뜀', 'circuit_open')
        q = urllib.parse.urlencode(params, safe='%')
        full = f'{url}?serviceKey={self.key}&{q}'
        err = ''
        for attempt in range(self.tries):
            left = self.deadline - self._clock()
            if left <= 0:
                self.consecutive_failures += 1
                self.tripped = True
                self.stats['failed'] += 1
                raise PublicApiError('time budget %.0fs exhausted' % self.budget, 'budget')
            timeout = min(self.timeout, left)
            try:
                raw = self.opener(full, timeout=timeout).read()
                if isinstance(raw, bytes):
                    raw = raw.decode('utf-8')
                j = json.loads(raw)
                self.consecutive_failures = 0
                self.stats['ok'] += 1
                return j
            except Exception as e:
                err = self._redact(e).strip()[:160] or e.__class__.__name__
                if attempt + 1 < self.tries:
                    wait = self.backoff * (attempt + 1)
                    if self.deadline - self._clock() > wait:
                        self._sleep(wait)
        self.stats['failed'] += 1
        self.consecutive_failures += 1
        if self.consecutive_failures >= self.breaker:
            self.tripped = True
        raise PublicApiError('after %d tries: %s' % (self.tries, err), 'failed')


def latlon_to_grid(lat, lon):
    """기상청 단기예보 격자 변환(LCC, 기상청 동네예보 격자 정의)"""
    RE, GRID, SLAT1, SLAT2, OLON, OLAT, XO, YO = 6371.00877, 5.0, 30.0, 60.0, 126.0, 38.0, 43, 136
    D = math.pi / 180.0; re = RE / GRID
    s1, s2, olon, olat = SLAT1 * D, SLAT2 * D, OLON * D, OLAT * D
    sn = math.log(math.cos(s1) / math.cos(s2)) / math.log(math.tan(math.pi * 0.25 + s2 * 0.5) / math.tan(math.pi * 0.25 + s1 * 0.5))
    sf = math.tan(math.pi * 0.25 + s1 * 0.5) ** sn * math.cos(s1) / sn
    ro = re * sf / math.tan(math.pi * 0.25 + olat * 0.5) ** sn
    ra = re * sf / math.tan(math.pi * 0.25 + lat * D * 0.5) ** sn
    th = lon * D - olon
    th = (th + math.pi) % (2 * math.pi) - math.pi
    th *= sn
    return int(ra * math.sin(th) + XO + 0.5), int(ro - ra * math.cos(th) + YO + 0.5)

SIDO = [('서울', '서울'), ('부산', '부산'), ('대구', '대구'), ('인천', '인천'), ('광주', '광주'), ('대전', '대전'), ('울산', '울산'),
        ('세종', '세종'), ('경기', '경기'), ('강원', '강원'), ('충청북', '충북'), ('충북', '충북'), ('충청남', '충남'), ('충남', '충남'),
        ('전라북', '전북'), ('전북', '전북'), ('전라남', '전남'), ('전남', '전남'), ('경상북', '경북'), ('경북', '경북'),
        ('경상남', '경남'), ('경남', '경남'), ('제주', '제주')]
def sido_of(addr):
    for k, v in SIDO:
        if addr.startswith(k): return v
    return None


def _kma_items(j):
    """기상청 단기예보 응답 → item 목록. NODATA(resultCode 03)는 빈 목록으로 본다."""
    resp = (j or {}).get('response') or {}
    hdr = resp.get('header') or {}
    code = str(hdr.get('resultCode', '00'))
    if code not in ('00', '0'):
        if code == '03':
            return []
        raise RuntimeError('KMA resultCode %s %s' % (code, str(hdr.get('resultMsg', ''))[:60]))
    items = ((resp.get('body') or {}).get('items') or {}).get('item')
    if isinstance(items, dict):
        items = [items]
    if items is None:
        return []
    if not isinstance(items, list):
        raise RuntimeError('KMA items 형식 오류')
    return items


def summarize_forecast_items(items):
    """기상청 item 목록 → 날짜별(최대 3일) 10~16시 요약."""
    days = {}
    for it in items:
        d, h, c, v = it['fcstDate'], int(it['fcstTime'][:2]), it['category'], it['fcstValue']
        rec = days.setdefault(d, {'tmp': [], 'reh': [], 'wsd': [], 'pop': [], 'pcp': [], 'tmx': None, 'tmn': None, 'sky': []})
        if c == 'TMX': rec['tmx'] = float(v)
        if c == 'TMN': rec['tmn'] = float(v)
        if 10 <= h <= 16:
            if c == 'TMP': rec['tmp'].append(float(v))
            if c == 'REH': rec['reh'].append(float(v))
            if c == 'WSD': rec['wsd'].append(float(v))
            if c == 'POP': rec['pop'].append(float(v))
            if c == 'SKY': rec['sky'].append(int(v))
            if c == 'PCP': rec['pcp'].append(0.0 if v in ('강수없음', '0') else 1.0)
    dl = []
    for d in sorted(days)[:3]:
        r = days[d]
        if not r['tmp']: continue
        dl.append({'date': f'{d[:4]}-{d[4:6]}-{d[6:]}', 'tmp_day': round(sum(r['tmp']) / len(r['tmp']), 1), 'tmx': r['tmx'], 'tmn': r['tmn'],
                   'reh': round(sum(r['reh']) / len(r['reh'])) if r['reh'] else None, 'wsd_max': max(r['wsd']) if r['wsd'] else None,
                   'pop_max': max(r['pop']) if r['pop'] else None, 'rain_hours': int(sum(r['pcp'])) if r['pcp'] else 0,
                   'sky_mode': max(set(r['sky']), key=r['sky'].count) if r['sky'] else None})
    return dl


def fetch_pm(api, sidos):
    """시도별 에어코리아 PM2.5 중앙값. 실패한 시도는 {'error': ...}로 남긴다."""
    pm, ok = {}, 0
    for sd in sidos:
        try:
            j = api.get(AIRKOREA_URL,
                        {'returnType': 'json', 'numOfRows': 200, 'pageNo': 1, 'sidoName': sd, 'ver': '1.0'})
            items = ((j.get('response') or {}).get('body') or {}).get('items') or []
            v = [float(i['pm25Value']) for i in items if (i.get('pm25Value') or '').replace('.', '').isdigit()]
            t = items[0]['dataTime'] if items else None
            pm[sd] = {'pm25_median': round(statistics.median(v), 1) if v else None, 'n_station': len(v), 'time': t}
            ok += 1
        except Exception as e:
            pm[sd] = {'error': str(e)[:120]}
    return pm, ok


def fetch_grids(api, sites, base_date, base_time):
    """시설 좌표 격자별 단기예보 item 목록(성공) 또는 오류 문자열(실패)."""
    grids = {}
    for s in sites:
        nx, ny = latlon_to_grid(s['lat'], s['lng'])
        if (nx, ny) in grids:
            continue
        try:
            j = api.get(KMA_URL,
                        {'dataType': 'JSON', 'numOfRows': 1000, 'pageNo': 1, 'base_date': base_date, 'base_time': base_time, 'nx': nx, 'ny': ny})
            grids[(nx, ny)] = _kma_items(j)
        except Exception as e:
            grids[(nx, ny)] = str(e)[:120]
    return grids


def _pm_for_site(current, prev_pm, prev_generated_at):
    """이번 시도 PM이 실패했으면 이전 스냅샷의 같은 시도 PM 값을 stale 표시와 함께 물려준다."""
    if isinstance(current, dict) and current.get('pm25_median') is not None:
        return current
    if isinstance(prev_pm, dict) and prev_pm.get('pm25_median') is not None:
        p = dict(prev_pm)
        p['stale'] = True
        if prev_generated_at: p['stale_since'] = prev_generated_at
        return p
    if isinstance(current, dict):
        return current
    return {'error': 'PM 자료 없음'}


def _fallback_site(prev_days, prev_generated_at, nx, ny, sd, pm_rec, error_msg):
    """이번 예보 실패 시 이전 스냅샷의 예보(있으면)를 물려받은 시설 기록.
    물려받은 값은 error=None·stale=True로 둔다 — 프런트엔드는 error가 있는 시설을 '자료 없음'으로 건너뛰고
    (engine/demo-model.js envFromToday), stale 값은 엔진이 그대로 최근 예보처럼 읽기 때문이다.
    이전 값조차 없을 때만 error를 남긴다."""
    if prev_days:
        return {'grid': [nx, ny], 'days': list(prev_days), 'pm25': pm_rec, 'sido': sd, 'error': None,
                'stale': True, 'stale_since': prev_generated_at, 'stale_reason': error_msg}
    return {'grid': [nx, ny], 'days': [], 'pm25': pm_rec, 'sido': sd, 'error': error_msg}


def attach_ensemble(out):
    """앙상블 확률 예보를 같은 JSON에 합친다(engine/ensemble.js 계산을 node로 실행).
    node가 없거나 실패하면 이전 스냅샷의 ensemble을 그대로 둔다 — 화면은 단일 예보로 폴백한다.
    반환: 'fresh'(새로 받음) | 'fallback'(이전 값 유지) | 'none'(이전 값도 없음)."""
    path = os.path.join(ROOT, 'data/env_today.json')
    prev = None
    try:
        prev = (_load_json(path) or {}).get('ensemble')
    except Exception:
        prev = None
    node = shutil.which('node')
    if not node:
        print('ensemble: node 없음 — 건너뜀')
        if prev:
            out['ensemble'] = prev
            return 'fallback'
        return 'none'

    tmp = os.path.join(ROOT, 'data', '.env_ensemble.tmp.json')
    cmd = [node, os.path.join(ROOT, 'scripts/fetch_env_ensemble.mjs'), '--out', tmp, '--quiet', '--max-batches', '0']
    status = 'none'
    try:
        r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=900)
        if r.stdout.strip(): print(r.stdout.strip()[-800:])
        if r.returncode != 0:
            print('ensemble: 실패(rc=%d) %s' % (r.returncode, (r.stderr or '').strip()[-400:]))
        if r.returncode == 0 and os.path.exists(tmp):
            ens = _load_json(tmp)
            if isinstance(ens, dict) and ens.get('facilities'):
                out['ensemble'] = ens
                status = 'fresh'
                print('ensemble: 시설 %d곳 · %s %s멤버' % (len(ens['facilities']), ens['_meta'].get('model'), ens['_meta'].get('members')))
            else:
                print('ensemble: 결과 비어 있음 — 이전 값 유지')
                if prev:
                    out['ensemble'] = prev
                    status = 'fallback'
        elif prev:
            out['ensemble'] = prev
            status = 'fallback'
            print('ensemble: 이전 값 유지(%s)' % (prev.get('_meta', {}) or {}).get('generated_at'))
    except Exception as e:
        print('ensemble: 오류', str(e)[:200])
        if prev:
            out['ensemble'] = prev
            status = 'fallback'
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    return status


def main():
    sites_path = os.path.join(ROOT, 'data/sites.json')
    out_path = os.path.join(ROOT, 'data/env_today.json')
    sites = _load_json(sites_path)['sites']
    prev = _load_json(out_path)
    prev_sites = (prev or {}).get('sites') or {}
    prev_generated_at = (prev or {}).get('generated_at')

    now = dt.datetime.now(KST)
    base = now - dt.timedelta(hours=2, minutes=15)   # 발표 후 약 10분 뒤 제공 → 여유
    bt = max([h for h in (2, 5, 8, 11, 14, 17, 20, 23) if h <= base.hour] or [23])
    bdate = base if bt <= base.hour else base - dt.timedelta(days=1)
    base_date, base_time = bdate.strftime('%Y%m%d'), f'{bt:02d}00'
    out = {'generated_at': now.isoformat(timespec='minutes'), 'forecast_base': f'{base_date} {base_time} KST',
           'sources': {'forecast': '기상청 단기예보 조회서비스(공공데이터포털 15084084), 격자 5 km, 10~16시',
                       'pm25': '한국환경공단 에어코리아 시도별 실시간 측정정보, 시도 측정소 PM2.5 중앙값(시설 인근 측정소 아님)'},
           'sites': {}}

    api = PublicApiClient()
    sidos = sorted({sido_of(s['address']) for s in sites} - {None})
    pm, pm_ok = {}, 0
    grids = {}
    warnings = []
    skipped_no_key = not bool(KEY)
    if skipped_no_key:
        warnings.append('DATA_GO_KR_KEY가 없어 공공데이터포털(기상청·에어코리아) 호출을 건너뛰었습니다 — 앙상블만 갱신합니다.')
    else:
        pm, pm_ok = fetch_pm(api, sidos)
        grids = fetch_grids(api, sites, base_date, base_time)

    fresh_sites = carried_sites = failed_sites = 0
    for s in sites:
        nx, ny = latlon_to_grid(s['lat'], s['lng'])
        items = grids.get((nx, ny)) if not skipped_no_key else 'DATA_GO_KR_KEY 없음'
        sd = sido_of(s['address'])
        prev_site = prev_sites.get(s['id']) if isinstance(prev_sites, dict) else None
        prev_days = prev_site.get('days') if isinstance(prev_site, dict) and isinstance(prev_site.get('days'), list) else None
        prev_pm = prev_site.get('pm25') if isinstance(prev_site, dict) and isinstance(prev_site.get('pm25'), dict) else None
        pm_rec = _pm_for_site(pm.get(sd) if sd else None, prev_pm, prev_generated_at)
        if isinstance(items, list):
            dl = summarize_forecast_items(items)
            if dl:
                out['sites'][s['id']] = {'grid': [nx, ny], 'days': dl, 'pm25': pm_rec, 'sido': sd, 'error': None}
                fresh_sites += 1
            else:
                rec = _fallback_site(prev_days, prev_generated_at, nx, ny, sd, pm_rec, '단기예보 항목 없음')
                out['sites'][s['id']] = rec
                if prev_days: carried_sites += 1
                else: failed_sites += 1
        else:
            rec = _fallback_site(prev_days, prev_generated_at, nx, ny, sd, pm_rec, str(items)[:120])
            out['sites'][s['id']] = rec
            if prev_days: carried_sites += 1
            else: failed_sites += 1

    # 신규 예보가 하나도 없으면 이전 스냅샷의 발표 시각을 그대로 쓴다(물려받은 날짜와 표기가 맞게).
    if fresh_sites == 0 and (prev or {}).get('forecast_base'):
        out['forecast_base'] = prev['forecast_base']

    ens_status = attach_ensemble(out)
    fresh_ensemble = ens_status == 'fresh'

    pm_failed = len(pm) - pm_ok if pm else 0
    fresh_pm = pm_ok
    if not skipped_no_key:
        if fresh_sites == 0:
            warnings.append('기상청 단기예보 신규 갱신 0/%d — 이전 스냅샷 예보를 유지했습니다(이전 값 없는 시설 %d곳).' % (len(sites), failed_sites))
        elif failed_sites or carried_sites:
            warnings.append('기상청 단기예보 일부 실패: 신규 %d곳, 이전 값 유지 %d곳, 실패 %d곳.' % (fresh_sites, carried_sites, failed_sites))
        if pm_failed:
            warnings.append('에어코리아 PM2.5 실패 %d/%d개 시도 — 이전 값으로 대체했습니다.' % (pm_failed, len(pm)))
    if not fresh_ensemble:
        warnings.append('앙상블 신규 갱신 실패 — 이전 ensemble 값%s.' % (' 유지' if ens_status == 'fallback' else ' 없음'))

    if skipped_no_key:
        public_status = 'skipped'
    elif fresh_sites == len(sites) and pm_failed == 0:
        public_status = 'ok'
    elif fresh_sites > 0 or fresh_pm > 0:
        public_status = 'partial'
    else:
        public_status = 'unavailable'

    out['public_api'] = {
        'status': public_status,
        'checked_at': now.isoformat(timespec='seconds'),
        'timeout_s': api.timeout, 'tries': api.tries, 'budget_s': api.budget, 'breaker_after': api.breaker,
        'circuit_open': api.tripped,
        'forecast': {'fresh_sites': fresh_sites, 'carried_over_sites': carried_sites, 'failed_sites': failed_sites},
        'pm25': {'ok_sido': pm_ok, 'failed_sido': pm_failed, 'sido_total': len(pm)},
        'ensemble': ens_status,
        'calls': api.stats,
        'warnings': warnings,
    }

    ok = fresh_sites + carried_sites
    print(f'sites with forecast: {ok}/{len(sites)} (fresh {fresh_sites}, carried over {carried_sites}); pm sido ok: {pm_ok}/{len(pm)}')
    print('public api calls: %s; circuit_open=%s' % (api.stats, api.tripped))
    pm_err = {k: v['error'] for k, v in pm.items() if isinstance(v, dict) and 'error' in v}
    if pm_err:
        print('pm sido errors: %s' % pm_err)
    for w in warnings:
        print('WARNING:', w)

    fresh_any = fresh_sites > 0 or fresh_pm > 0 or fresh_ensemble
    if not fresh_any:
        print('ERROR: 공공 API·앙상블 모두 갱신에 실패했습니다 — 기존 data/env_today.json을 그대로 둡니다.')
        sys.exit(1)

    write_json_atomic(out_path, out)
    if fresh_sites == 0 and fresh_ensemble:
        print('NOTE: 공공 API가 실패했지만 앙상블이 갱신되어 계속 진행합니다(종료 코드 0).')

if __name__ == '__main__':
    main()
