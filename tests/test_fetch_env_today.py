"""scripts/fetch_env_today.py 시험 — 공공 API 타임아웃 방어와 앙상블 저장.

실행: python3 tests/test_fetch_env_today.py   (또는 npm test 끝에 함께 실행)
· PublicApiClient: 시도 횟수·시간 예산·연속 실패 회로 차단이 시간을 묶는지
· main(): data.go.kr 전면 시간 초과 때도 앙상블을 저장하고 이전 예보를 stale로 물려받는지,
          앙상블까지 실패하면 종료 코드 1로 기존 파일을 건드리지 않는지,
          정상 응답이면 그대로 갱신되는지.
"""
import datetime as dt
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SCRIPT = os.path.join(REPO, 'scripts', 'fetch_env_today.py')
os.environ.setdefault('DATA_GO_KR_KEY', 'test-key-1234')

spec = importlib.util.spec_from_file_location('fetch_env_today', SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

SITES = [
    {'id': 'T01', 'name': '테스트 서울', 'lat': 37.5665, 'lng': 126.9780, 'address': '서울특별시 종로구 테스트로 1'},
    {'id': 'T02', 'name': '테스트 진주', 'lat': 35.1595, 'lng': 128.5630, 'address': '경상남도 진주시 테스트로 2'},
]

PREV = {
    'generated_at': '2026-12-17T17:40+09:00',
    'forecast_base': '20261217 1400 KST',
    'sources': {'forecast': 'old', 'pm25': 'old'},
    'sites': {
        'T01': {'grid': [60, 127], 'sido': '서울', 'error': None,
                'days': [{'date': '2026-12-17', 'tmp_day': 2.0, 'tmx': 4.0, 'tmn': -2.0, 'reh': 50, 'wsd_max': 3.0,
                          'pop_max': 10.0, 'rain_hours': 0, 'sky_mode': 3}],
                'pm25': {'pm25_median': 21.0, 'n_station': 30, 'time': '2026-12-17 17:00'}},
        'T02': {'grid': [91, 77], 'sido': '경남', 'error': None,
                'days': [{'date': '2026-12-17', 'tmp_day': 8.0, 'tmx': 11.0, 'tmn': 4.0, 'reh': 60, 'wsd_max': 2.0,
                          'pop_max': 20.0, 'rain_hours': 0, 'sky_mode': 4}],
                'pm25': {'pm25_median': 18.0, 'n_station': 25, 'time': '2026-12-17 17:00'}},
    },
    'ensemble': {
        '_meta': {'generated_at': '2026-12-17T17:40', 'model': 'ecmwf_ifs025', 'model_label': 'ECMWF IFS ENS 0.25°',
                  'members': 51, 'forecast_days': 7, 'source': 'Open-Meteo Ensemble API',
                  'thresholds': {'suit': '비·강풍·PM2.5·폭염·한파 없음'}, 'cells': 2, 'ok_cells': 2},
        'cells': {},
        'facilities': {'T01': {'days': [{'d': '2026-12-17', 'suit': 50, 'comfort': 20, 'rain': 10, 'wind': 0}]}},
    },
}

FRESH_ENS = {
    '_meta': {'generated_at': '2026-12-18T01:00', 'model': 'ecmwf_ifs025', 'model_label': 'ECMWF IFS ENS 0.25°',
              'members': 51, 'forecast_days': 7, 'source': 'Open-Meteo Ensemble API',
              'thresholds': {'suit': '비·강풍·PM2.5·폭염·한파 없음'}, 'cells': 2, 'ok_cells': 2},
    'cells': {},
    'facilities': {'T01': {'days': [{'d': '2026-12-18', 'suit': 60, 'comfort': 30, 'rain': 0, 'wind': 0}]},
                   'T02': {'days': [{'d': '2026-12-18', 'suit': 55, 'comfort': 25, 'rain': 10, 'wind': 0}]}},
}


class FakeClock:
    def __init__(self):
        self.t = 0.0
    def __call__(self):
        return self.t
    def sleep(self, s):
        self.t += s


class _Resp:
    def __init__(self, payload):
        self._b = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    def read(self):
        return self._b


def _read_json(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def _read_text(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def make_root(prev=PREV):
    tmp = tempfile.mkdtemp(prefix='env_today_test_')
    os.makedirs(os.path.join(tmp, 'data'), exist_ok=True)
    with open(os.path.join(tmp, 'data', 'sites.json'), 'w', encoding='utf-8') as f:
        json.dump({'sites': SITES}, f, ensure_ascii=False)
    if prev is not None:
        with open(os.path.join(tmp, 'data', 'env_today.json'), 'w', encoding='utf-8') as f:
            json.dump(prev, f, ensure_ascii=False)
    return tmp


def kma_urlopener(url, timeout=None):
    """정상 응답을 흉내 낸다: 시도 PM·격자 예보 모두 유효한 JSON."""
    if 'getCtprvnRltmMesureDnsty' in url:
        return _Resp({'response': {'header': {'resultCode': '00'}, 'body': {'items': [
            {'pm25Value': '20', 'dataTime': '2026-12-18 01:00'},
            {'pm25Value': '26', 'dataTime': '2026-12-18 01:00'},
        ]}}})
    items = []
    for d in ('20261218', '20261219'):
        items += [
            {'fcstDate': d, 'fcstTime': '1200', 'category': 'TMP', 'fcstValue': '3'},
            {'fcstDate': d, 'fcstTime': '1500', 'category': 'TMP', 'fcstValue': '5'},
            {'fcstDate': d, 'fcstTime': '1200', 'category': 'REH', 'fcstValue': '40'},
            {'fcstDate': d, 'fcstTime': '1200', 'category': 'WSD', 'fcstValue': '2.5'},
            {'fcstDate': d, 'fcstTime': '1200', 'category': 'POP', 'fcstValue': '20'},
            {'fcstDate': d, 'fcstTime': '1200', 'category': 'SKY', 'fcstValue': '1'},
            {'fcstDate': d, 'fcstTime': '1200', 'category': 'PCP', 'fcstValue': '강수없음'},
            {'fcstDate': d, 'fcstTime': '0600', 'category': 'TMX', 'fcstValue': '6'},
            {'fcstDate': d, 'fcstTime': '0600', 'category': 'TMN', 'fcstValue': '-3'},
        ]
    return _Resp({'response': {'header': {'resultCode': '00'}, 'body': {'items': {'item': items}}}})


def ensemble_run_ok(cmd, **kw):
    tmp = cmd[cmd.index('--out') + 1]
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(FRESH_ENS, f, ensure_ascii=False)
    return SimpleNamespace(returncode=0, stdout='', stderr='')


def ensemble_run_fail(cmd, **kw):
    return SimpleNamespace(returncode=1, stdout='', stderr='open-meteo down')


def _raise_timeout(url, timeout=None):
    raise TimeoutError('timed out')


class PublicApiClientTests(unittest.TestCase):
    def test_consecutive_timeouts_trip_breaker_and_stop_fast(self):
        clock = FakeClock()
        calls = []
        def opener(url, timeout=None):
            calls.append(timeout)
            clock.t += timeout   # 실제로는 소켓이 timeout 만큼 기다린 뒤 실패한다
            raise TimeoutError('timed out')
        c = mod.PublicApiClient(key='k', timeout=8, tries=2, budget=180, breaker=3, backoff=1.5,
                                opener=opener, sleep_fn=clock.sleep, clock=clock)
        for _ in range(6):
            with self.assertRaises(mod.PublicApiError):
                c.get('https://apis.data.go.kr/x', {'a': 1})
        self.assertEqual(len(calls), 6, '회로가 열린 뒤에는 네트워크를 타지 않는다(3건×2회)')
        self.assertTrue(c.tripped)
        self.assertEqual(c.stats, {'ok': 0, 'failed': 3, 'skipped': 3})
        self.assertLess(clock.t, 60, '전면 시간 초과라도 대기 합계를 1분 안쪽으로 묶는다')

    def test_budget_caps_total_time_even_without_breaker(self):
        clock = FakeClock()
        calls = []
        def opener(url, timeout=None):
            calls.append(timeout)
            clock.t += timeout
            raise TimeoutError('timed out')
        c = mod.PublicApiClient(key='k', timeout=30, tries=1, budget=50, breaker=99, backoff=1.5,
                                opener=opener, sleep_fn=clock.sleep, clock=clock)
        kinds = []
        for _ in range(4):
            try:
                c.get('https://apis.data.go.kr/x', {})
            except mod.PublicApiError as e:
                kinds.append(e.kind)
        self.assertEqual(len(calls), 2, '예산을 넘기 전까지만 시도한다')
        self.assertEqual(kinds[0], 'failed')
        self.assertEqual(kinds[1], 'failed')
        self.assertIn('budget', kinds[2:])
        self.assertTrue(c.tripped)
        self.assertLessEqual(clock.t, 50)

    def test_success_resets_consecutive_failures(self):
        clock = FakeClock()
        seq = [TimeoutError('t'), None, TimeoutError('t'), TimeoutError('t')]
        def opener(url, timeout=None):
            clock.t += timeout
            item = seq.pop(0)
            if item is None:
                return _Resp({'ok': True})
            raise item
        c = mod.PublicApiClient(key='secret-key', timeout=5, tries=1, budget=999, breaker=2, backoff=1,
                                opener=opener, sleep_fn=clock.sleep, clock=clock)
        with self.assertRaises(mod.PublicApiError):
            c.get('u', {})
        self.assertEqual(c.get('u', {}), {'ok': True})
        self.assertEqual(c.consecutive_failures, 0)
        with self.assertRaises(mod.PublicApiError):
            c.get('u', {})
        with self.assertRaises(mod.PublicApiError):
            c.get('u', {})
        self.assertTrue(c.tripped)
        with self.assertRaises(mod.PublicApiError):
            c.get('u', {})
        self.assertEqual(c.stats['skipped'], 1)

    def test_error_message_redacts_key(self):
        def opener(url, timeout=None):
            raise TimeoutError('failed for secret-key-xyz')
        c = mod.PublicApiClient(key='secret-key-xyz', timeout=1, tries=1, budget=99, breaker=5,
                                opener=opener, sleep_fn=lambda s: None, clock=FakeClock())
        with self.assertRaises(mod.PublicApiError) as cm:
            c.get('u', {})
        self.assertNotIn('secret-key-xyz', str(cm.exception))
        self.assertIn('***', str(cm.exception))


class MainFallbackTests(unittest.TestCase):
    def setUp(self):
        self.roots = []

    def tearDown(self):
        for r in self.roots:
            shutil.rmtree(r, ignore_errors=True)

    def _root(self, prev=PREV):
        r = make_root(prev)
        self.roots.append(r)
        return r

    def _run_main(self, root, urlopen, ens_run):
        buf = io.StringIO()
        with mock.patch.object(mod, 'ROOT', root), \
             mock.patch('urllib.request.urlopen', side_effect=urlopen), \
             mock.patch('subprocess.run', side_effect=ens_run), \
             mock.patch('shutil.which', return_value='/fake/node'), \
             mock.patch('time.sleep', lambda s: None), \
             mock.patch('sys.stdout', buf):
            mod.main()
        return buf.getvalue()

    def test_data_go_kr_timeout_still_saves_fresh_ensemble_and_keeps_prev(self):
        root = self._root()
        out = self._run_main(root, _raise_timeout, ensemble_run_ok)
        snap = _read_json(os.path.join(root, 'data', 'env_today.json'))

        # 1) 새 앙상블은 저장된다
        self.assertEqual(snap['ensemble']['_meta']['generated_at'], '2026-12-18T01:00')
        # 2) 시설 예보는 이전 스냅샷 값으로 물려받고 stale 표시·오류를 남긴다
        for sid in ('T01', 'T02'):
            rec = snap['sites'][sid]
            self.assertTrue(rec['days'], sid + ' 이전 예보 유지')
            self.assertTrue(rec.get('stale'))
            self.assertEqual(rec.get('stale_since'), PREV['generated_at'])
            self.assertIsNone(rec['error'], '물려받은 값은 error=None이어야 프런트엔드가 실시간 프리셋에 쓴다')
            self.assertTrue('timed out' in rec['stale_reason'] or 'circuit open' in rec['stale_reason'], rec['stale_reason'])
            self.assertEqual(rec['pm25']['pm25_median'], PREV['sites'][sid]['pm25']['pm25_median'])
            # 승계한 값은 원래 수집 시각(time)을 그대로 지켜야 엔진이 그 수집 날짜에만 쓴다(오늘 날짜로 덧칠하지 않음)
            self.assertEqual(rec['pm25']['time'], PREV['sites'][sid]['pm25']['time'])
            self.assertTrue(rec['pm25'].get('stale'))
        # 3) 발표 시각은 물려받은 예보와 맞는 이전 값 유지
        self.assertEqual(snap['forecast_base'], PREV['forecast_base'])
        self.assertEqual(snap['public_api']['status'], 'unavailable')
        self.assertEqual(snap['public_api']['ensemble'], 'fresh')
        self.assertTrue(snap['public_api']['circuit_open'])
        self.assertEqual(snap['public_api']['forecast']['carried_over_sites'], 2)
        self.assertLessEqual(snap['public_api']['calls']['failed'], snap['public_api']['breaker_after'])
        self.assertIn('WARNING', out)
        self.assertIn('NOTE', out)
        self.assertIn('sites with forecast: 2/2', out)

    def test_all_fail_exits_nonzero_and_leaves_existing_file_untouched(self):
        root = self._root()
        path = os.path.join(root, 'data', 'env_today.json')
        before = _read_text(path)
        buf = io.StringIO()
        with mock.patch.object(mod, 'ROOT', root), \
             mock.patch('urllib.request.urlopen', side_effect=_raise_timeout), \
             mock.patch('subprocess.run', side_effect=ensemble_run_fail), \
             mock.patch('shutil.which', return_value='/fake/node'), \
             mock.patch('time.sleep', lambda s: None), \
             mock.patch('sys.stdout', buf):
            with self.assertRaises(SystemExit) as cm:
                mod.main()
        self.assertEqual(cm.exception.code, 1)
        self.assertEqual(_read_text(path), before)
        self.assertIn('ERROR', buf.getvalue())

    def test_fresh_ensemble_without_prev_still_exits_cleanly(self):
        root = self._root(prev=None)
        out = self._run_main(root, _raise_timeout, ensemble_run_ok)
        snap = _read_json(os.path.join(root, 'data', 'env_today.json'))
        self.assertIn('ensemble', snap)
        self.assertEqual(snap['sites']['T01']['days'], [])
        self.assertIn('error', snap['sites']['T01'])
        self.assertNotIn('stale', snap['sites']['T01'])
        self.assertEqual(snap['public_api']['status'], 'unavailable')
        self.assertIn('NOTE', out)

    def test_normal_success_refreshes_sites_without_stale(self):
        root = self._root()
        out = self._run_main(root, kma_urlopener, ensemble_run_ok)
        snap = _read_json(os.path.join(root, 'data', 'env_today.json'))
        for sid in ('T01', 'T02'):
            rec = snap['sites'][sid]
            self.assertEqual(rec['error'], None)
            self.assertNotIn('stale', rec)
            self.assertNotIn('stale', rec['pm25'])
            self.assertEqual(rec['days'][0]['date'], '2026-12-18')
            self.assertEqual(rec['pm25']['pm25_median'], 23.0)
        self.assertNotEqual(snap['forecast_base'], PREV['forecast_base'])
        self.assertEqual(snap['public_api']['status'], 'ok')
        self.assertEqual(snap['public_api']['forecast']['fresh_sites'], 2)
        self.assertEqual(snap['public_api']['pm25']['ok_sido'], 2)
        self.assertIn('sites with forecast: 2/2 (fresh 2, carried over 0)', out)

    def test_partial_pm_failure_uses_prev_pm_but_marks_fresh_forecast(self):
        root = self._root()
        def opener(url, timeout=None):
            if 'getCtprvnRltmMesureDnsty' in url and 'sidoName=%EC%84%9C%EC%9A%B8' in url:
                raise TimeoutError('timed out')   # 서울 PM만 실패
            return kma_urlopener(url, timeout)
        out = self._run_main(root, opener, ensemble_run_ok)
        snap = _read_json(os.path.join(root, 'data', 'env_today.json'))
        seoul = snap['sites']['T01']
        self.assertEqual(seoul['error'], None)
        self.assertNotIn('stale', seoul)
        self.assertTrue(seoul['pm25'].get('stale'))
        self.assertEqual(seoul['pm25']['pm25_median'], 21.0)
        self.assertEqual(seoul['pm25']['time'], PREV['sites']['T01']['pm25']['time'])
        self.assertEqual(snap['sites']['T02']['pm25']['time'], '2026-12-18 01:00')
        self.assertEqual(snap['public_api']['status'], 'partial')
        self.assertIn('WARNING', out)

    def test_frontend_env_from_today_still_reads_carried_over_snapshot(self):
        """물려받은(stale) 스냅샷이어도 화면의 실시간 프리셋(envFromToday)이 값을 읽어야 한다."""
        node = shutil.which('node')
        if not node:
            self.skipTest('node 없음')
        root = self._root()
        self._run_main(root, _raise_timeout, ensemble_run_ok)
        snap = _read_json(os.path.join(root, 'data', 'env_today.json'))
        js = ("const D=require(process.argv[1]);"
              "const j=JSON.parse(require('fs').readFileSync(0,'utf8'));"
              "console.log(JSON.stringify(D.envFromToday(j)));")
        r = subprocess.run([node, '-e', js, os.path.join(REPO, 'engine', 'demo-model.js')],
                           input=json.dumps(snap, ensure_ascii=False), capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr[-300:])
        live = json.loads(r.stdout)
        self.assertIsNotNone(live, 'stale 값이 실시간 프리셋에서 빠지면 안 된다')
        self.assertEqual(live['sites'], 2)
        self.assertEqual(live['generatedAt'], snap['generated_at'])
        self.assertEqual(live['forecastBase'], PREV['forecast_base'])

    def test_partial_forecast_failure_marks_status_partial_not_ok(self):
        root = self._root()
        kma_calls = []
        def opener(url, timeout=None):
            if 'getVilageFcst' in url:
                kma_calls.append(url)
                if len(kma_calls) > 1:
                    raise TimeoutError('timed out')   # 두 번째 격자부터 실패
            return kma_urlopener(url, timeout)
        out = self._run_main(root, opener, ensemble_run_ok)
        snap = _read_json(os.path.join(root, 'data', 'env_today.json'))
        self.assertEqual(snap['sites']['T01']['error'], None)
        self.assertNotIn('stale', snap['sites']['T01'])
        self.assertTrue(snap['sites']['T02'].get('stale'))
        self.assertEqual(snap['public_api']['status'], 'partial')
        self.assertEqual(snap['public_api']['forecast'], {'fresh_sites': 1, 'carried_over_sites': 1, 'failed_sites': 0})
        self.assertIn('sites with forecast: 2/2 (fresh 1, carried over 1)', out)


if __name__ == '__main__':
    unittest.main(verbosity=2)
