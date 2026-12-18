"""Loopback-only Kazumi compatibility and persistent-login service.
Caddy authenticates protected routes using /auth/check; media stays in Caddy/Dart.
"""
import concurrent.futures
import queue
import base64, hashlib, hmac, html, json, os, re, secrets, threading, time
from collections import OrderedDict
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit, unquote
import bcrypt
import requests
import danmaku

BACKEND = 'http://127.0.0.1:8333'
ORIGINS = ('https://anime.perperwtl.com', 'https://tv.perperwtl.com')  # tv = LibreTV, same login
COOKIE = '__Host-kazumi_session'
TTL = 365 * 86400  # two trusted users: stay signed in for a year
CONFIG = {}
CACHE = OrderedDict()
ALT_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=3)
CACHE_LOCK = threading.Lock()
PARSERS = queue.Queue()
PARSERS.put((BACKEND, ''))
PARSERS.put(('http://127.0.0.1:8335', '/worker/1'))
FAILURES = {}
FAILURE_LOCK = threading.Lock()
HEADERS = {'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'zh-CN,zh;q=0.9'}

def safe_next(value):
    return value if value.startswith('/') and not value.startswith('//') and '\\' not in value and not any(ord(c)<32 for c in value) else '/'

def token(now=None):
    payload = str(int(now or time.time()) + TTL) + '.' + secrets.token_hex(16)
    signature = hmac.new(bytes.fromhex(CONFIG['key']), payload.encode(), hashlib.sha256).hexdigest()
    return payload + '.' + signature

def valid_token(value, now=None):
    try:
        expiry, nonce, signature = value.split('.')
        expected = hmac.new(bytes.fromhex(CONFIG['key']), (expiry+'.'+nonce).encode(), hashlib.sha256).hexdigest()
        return int(expiry) > (now or time.time()) and hmac.compare_digest(expected, signature)
    except (ValueError, TypeError):
        return False

def is_media(url):
    p = urlsplit(url)
    return p.scheme in ('http', 'https') and bool(re.search(r'\.(?:mp4|m3u8|m4v|webm)$', p.path, re.I))

def unwrap_player(url):
    """Rule episodePage wrappers (giriGiriLove 2.7: atom.php?url=<media>) carry the media URL itself."""
    if is_media(url): return url
    wrapped = parse_qs(urlsplit(url).query).get('url', [''])[0]
    return wrapped if is_media(wrapped) else url

def extract_media(text, page_url):
    """Only read player metadata; never execute provider JavaScript."""
    match = re.search(r'\bvar\s+player_\w+\s*=\s*(\{)', text)
    if match:
        try:
            player, _ = json.JSONDecoder().raw_decode(text[match.start(1):])
            value = player.get('url', '')
            encryption = str(player.get('encrypt', 0))
            if encryption == '1': value = unquote(value)
            elif encryption == '2': value = unquote(base64.b64decode(value).decode())
            elif encryption != '0': value = ''
            value = urljoin(page_url, html.unescape(value)) if value else ''
            if is_media(value): return value
        except (ValueError, TypeError, UnicodeError):
            pass
    # Explicit player/video fields, not arbitrary links or ads on the page.
    for pattern in [r"\burl\s*:\s*['\"]([^'\"]+)['\"]", r'<(?:video|source)\b[^>]*\bsrc=[\'"]([^\'\"]+)[\'"]']:
        for value in re.findall(pattern, text, re.I):
            value = urljoin(page_url, html.unescape(value.replace('\\/', '/')))
            if is_media(value): return value
    return None

def validate_media(url, referer):
    """A .m3u8 URL may actually serve HTML; do not hand it to the HLS proxy."""
    try:
        with requests.get(url, headers={**HEADERS, 'Referer':referer, 'Range':'bytes=0-2047'}, timeout=(3,4), stream=True) as response:
            if not response.ok: return False
            chunk = next(response.iter_content(2048), b'')
            return chunk.lstrip().startswith(b'#EXTM3U') or b'ftyp' in chunk[:32] or chunk.startswith(b'\x1a\x45\xdf\xa3')
    except requests.RequestException:
        return False

def alternate_media(name, full, plugin):
    # Use the provider's own episode lists; only substitute the same episode index.
    patterns = {'MXdm':r'/play/(\d+)-\d+-(\d+)', 'akianime':r'/bgmplay/([A-Za-z0-9]+)-\d+-(\d+)\.html'}
    match = re.fullmatch(patterns.get(name, r'(?!)'), urlsplit(full).path)
    if not match: return None
    src = '/detail/'+match[1]+'/' if name=='MXdm' else full
    status, data = api('/api/episodes', {'plugin':name, 'src':src}, timeout=8)
    if status!=200: return None
    index=int(match[2])-1
    if index<0:return None
    pages=[]
    for road in data.get('roads',[]):
        episodes=road.get('episodes',[])
        if index<len(episodes):
            page=urljoin(plugin['baseUrl'],episodes[index]['src'])
            if page!=full and urlsplit(page).hostname==urlsplit(full).hostname:pages.append(page)
    def probe(page):
        try:
            response=requests.get(page,headers=HEADERS,timeout=(3,4))
            if response.ok:
                candidate=extract_media(response.text,response.url)
                if candidate and validate_media(candidate,plugin['baseUrl']):return candidate
        except requests.RequestException: pass
        return None
    futures=[ALT_POOL.submit(probe,page) for page in pages[:3]]
    try:
        for future in concurrent.futures.as_completed(futures):
            result=future.result()
            if result:return result
        return None
    finally:
        for future in futures:future.cancel()

def api(path, params, timeout=25):
    response = requests.get(BACKEND + path, params=params, timeout=timeout)
    return response.status_code, response.json()

def cached_plugins():
    # Plugin list is cheap and stays current after imports/removals.
    return requests.get(BACKEND+'/api/plugins', timeout=3).json()

# Sorani's play API needs an account. The owner logs in on sorani.net (captcha) and copies the browser's
# token here; the refresh token rotates on every refresh, so the newest pair is written back.
# ponytail: refreshes only when a play request is refused; if sorani goes unused longer than the
# refresh token's lifetime, log in again and re-copy the token.
SORANI_STATE = Path(os.environ.get('STATE_DIRECTORY', '/var/lib/kazumi-gateway')) / 'sorani.json'
SORANI_LOCK = threading.Lock()

def sorani_token(force=False):
    with SORANI_LOCK:
        try: state = json.loads(SORANI_STATE.read_text())
        except (OSError, ValueError): return None
        if not force: return state.get('accessToken')
        try:
            response = requests.post('https://api.sorani.cc/sorani-cms/api/auth/refresh', timeout=(3,5),
                headers={**HEADERS, 'Origin':'https://www.sorani.net', 'Authorization':'Bearer '+state['refreshToken']})
            data = response.json().get('data') or {}
        except (requests.RequestException, ValueError, KeyError, AttributeError): return None
        if not (data.get('token') and data.get('refreshToken')): return None
        tmp = SORANI_STATE.with_suffix('.tmp')
        tmp.write_text(json.dumps({'accessToken':data['token'], 'refreshToken':data['refreshToken']})); tmp.chmod(0o600)
        tmp.replace(SORANI_STATE)
        return data['token']

def sorani_play(url, headers):
    playback = {}
    for force in (False, True):
        token = sorani_token(force)
        if not token: break
        playback = requests.get(url, headers={**headers, 'Authorization':'Bearer '+token}, timeout=(3,4)).json()['data']
        if playback.get('canPlay'): return playback
    return playback or requests.get(url, headers=headers, timeout=(3,4)).json()['data']

def resolve(params):
    start = time.monotonic()
    name, episode = params.get('plugin',''), unwrap_player(params.get('episodeUrl',''))
    params = {**params, 'episodeUrl':episode}
    if name == 'aafun':
        name = 'moonci'; params = {**params, 'plugin':name}
    plugins = {p['name']:p for p in cached_plugins()}
    if name not in plugins: return 404, {'error':'plugin_not_found','message':'来源不存在'}
    full = urljoin(plugins[name]['baseUrl'], episode)
    if urlsplit(full).hostname != urlsplit(plugins[name]['baseUrl']).hostname and not is_media(full):
        return 400, {'error':'invalid_episode','message':'剧集地址不属于此来源'}
    key = (name,full)
    with CACHE_LOCK:
        hit = CACHE.get(key)
        if hit and hit[0]>time.time():
            CACHE.move_to_end(key)
            result=dict(hit[1]); result['timing']={'resolveMs':round((time.monotonic()-start)*1000),'method':'cache'}
            return 200,result
    method = 'direct' if is_media(full) else 'browser'
    media = full if is_media(full) else None
    if not media and name == 'sorani':
        match = re.fullmatch(r'/anime/mal/(\d+)/episode/([0-9.]+)', urlsplit(full).path)
        if match:
            try:
                base = 'https://api.sorani.cc/sorani-cms/api/video'
                headers = {**HEADERS, 'Origin':'https://www.sorani.net', 'Referer':'https://www.sorani.net/'}
                detail = requests.get(base+'/'+match[1], headers=headers, timeout=(3,4)).json()['data']
                item = next(e for e in detail['episodes'] if float(e['episodeOrder']) == float(match[2]))
                playback = sorani_play(base+'/episode/'+str(item['episodeId'])+'/play', headers)
                if playback.get('canPlay') and is_media(playback.get('playUrl') or ''):
                    media = playback['playUrl']; method = 'provider-api'
            except (requests.RequestException, ValueError, KeyError, StopIteration, TypeError):
                pass
    if not media:
        try:
            # HTTP metadata has its own short deadline; browser fallback remains available.
            response = requests.get(full, headers={**HEADERS, 'Referer':plugins[name]['baseUrl']}, timeout=(3,5))
            if response.status_code == 403:
                return 424, {'error':'source_restricted','message':'来源站拒绝服务器访问（HTTP 403），请切换来源'}
            if response.ok:
                candidate = extract_media(response.text, response.url)
                if candidate and validate_media(candidate, plugins[name]['baseUrl']):
                    media = candidate; method='metadata'
        except requests.RequestException:
            pass
    fallback=False
    if not media and name in ('MXdm','akianime'):
        try:
            media=alternate_media(name,full,plugins[name])
            if media: method='alternate-route'; fallback=True
        except requests.RequestException: pass
    if media:
        status,result = api('/api/resolve', {'plugin':name,'episodeUrl':media}, timeout=5)
    else:
        # Never queue behind another user's 20-second parser job.
        try:
            worker, prefix = PARSERS.get(timeout=2)
            worker_prefix = prefix
        except queue.Empty:
            return 503, {'error':'parser_busy','message':'其他视频正在解析，请稍后重试或选择其他来源'}
        try:
            # New rules absent from the isolated worker fall back to the main registry.
            response=requests.get(worker+'/api/resolve',params=params,timeout=24)
            status,result=response.status_code,response.json()
            if status==404 and result.get('error')=='plugin_not_found' and prefix:
                status,result=api('/api/resolve',params,timeout=24); prefix=''
        finally: PARSERS.put((worker,worker_prefix))
    if fallback: result['routeFallback']=True
    result['timing']={'resolveMs':round((time.monotonic()-start)*1000),'method':method}
    if status==200:
        with CACHE_LOCK:
            CACHE[key]=(time.time()+300,dict(result)); CACHE.move_to_end(key)
            while len(CACHE)>128:CACHE.popitem(last=False)
    return status,result

# ---- Source start-up probe ----
# All video is streamed through this server's proxy, so the part that differs between sources is
# server <-> provider. Measure it here (no data cost for the phone): resolve the episode, then fetch
# the playlist chain and the first media segment (up to PROBE_BYTES) the same way a player would.
PROBE_BYTES = 1536 * 1024  # roughly what a player buffers before it starts
PROBE_CACHE = OrderedDict()
PROBE_TTL = 6 * 3600
WORKER = 'http://127.0.0.1:8335'

def probe(params):
    name, episode = params.get('plugin', ''), params.get('episodeUrl', '')
    key = (name, episode)
    with CACHE_LOCK:
        hit = PROBE_CACHE.get(key)
        if hit and hit[0] > time.time():
            return 200, {**hit[1], 'cached': True}
    started = time.monotonic()
    status, data = resolve({'plugin': name, 'episodeUrl': episode})
    if status != 200:
        return status, data
    resolve_ms = (time.monotonic() - started) * 1000
    path, base = data.get('playUrl', ''), BACKEND
    deadline = started + 30
    try:
        for _ in range(4):
            if not path.startswith('/proxy/'):
                return 502, {'error': 'probe_failed', 'message': '视频地址无效'}
            response = requests.get(base + path, headers={'Range': 'bytes=0-%d' % (PROBE_BYTES - 1)}, stream=True, timeout=(3, 8))
            if response.status_code == 410 and base == BACKEND:
                response.close(); base = WORKER
                response = requests.get(base + path, headers={'Range': 'bytes=0-%d' % (PROBE_BYTES - 1)}, stream=True, timeout=(3, 8))
            with response:
                if not response.ok:
                    return 502, {'error': 'probe_failed', 'message': '视频请求失败（HTTP %d）' % response.status_code}
                media_start = time.monotonic()
                playlist, size = None, 0
                for chunk in response.iter_content(65536):
                    if not size:
                        head = chunk[:256].lstrip()
                        if head.startswith(b'#EXTM3U'): playlist = bytearray()
                        elif head.lower().startswith((b'<!doctype', b'<html')):
                            return 502, {'error': 'probe_failed', 'message': '来源返回了网页而不是视频'}
                    size += len(chunk)
                    if playlist is not None:
                        playlist += chunk
                        if size > 512 * 1024: break
                    elif size >= PROBE_BYTES or time.monotonic() > deadline: break
                if playlist is not None:
                    line = next((l.strip() for l in playlist.decode('utf-8', 'replace').splitlines() if l.strip() and not l.startswith('#')), '')
                    if not line:
                        return 502, {'error': 'probe_failed', 'message': '播放列表没有视频分片'}
                    parts = urlsplit(urljoin(path, line))
                    path = parts.path + ('?' + parts.query if parts.query else '')
                    continue
                if size < 1024:
                    return 502, {'error': 'probe_failed', 'message': '未获取到有效视频数据'}
                done = time.monotonic()
                result = {
                    'estimateMs': round((done - started) * 1000),
                    'resolveMs': round(resolve_ms),
                    'mediaMs': round((done - started) * 1000 - resolve_ms),
                    'bytes': size,
                    'kbps': round(size * 8 / max(0.001, done - media_start) / 1000),
                    'streamType': data.get('streamType', ''),
                }
                with CACHE_LOCK:
                    PROBE_CACHE[key] = (time.time() + PROBE_TTL, result); PROBE_CACHE.move_to_end(key)
                    while len(PROBE_CACHE) > 512: PROBE_CACHE.popitem(last=False)
                return 200, result
        return 502, {'error': 'probe_failed', 'message': '播放列表层级过多'}
    except requests.Timeout:
        return 504, {'error': 'upstream_timeout', 'message': '视频响应超时'}

LOGIN = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="theme-color" content="#0d0e12"><link rel="manifest" href="/assets/manifest.json"><link rel="apple-touch-icon" href="/assets/icon-180.png"><title>登录 · Kazumi</title><style>*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;background:radial-gradient(1200px 600px at 10% -10%,rgba(255,79,139,.22),transparent 60%),radial-gradient(900px 500px at 110% 110%,rgba(176,76,255,.2),transparent 60%),#0d0e12;color:#f1f1f5;font:16px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}main{width:min(100%,380px);padding:32px 28px;border-radius:24px;background:rgba(21,22,28,.78);border:1px solid rgba(255,255,255,.06);box-shadow:0 30px 80px rgba(0,0,0,.45);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px)}h1{margin:0 0 6px;font-size:30px;font-weight:800;letter-spacing:-.5px;background:linear-gradient(135deg,#ff4f8b,#b04cff);-webkit-background-clip:text;background-clip:text;color:transparent}p{margin:0 0 8px;font-size:14px;color:#9c9eae}label{display:block;margin:18px 0 8px;font-size:13px;font-weight:600;color:#c9cad4}input{width:100%;height:50px;padding:0 16px;border-radius:14px;border:1.5px solid transparent;background:#22232b;color:inherit;font:inherit;outline:none;transition:border-color .2s}input:focus{border-color:#ff5c93}button{width:100%;height:52px;margin-top:26px;border:0;border-radius:999px;background:linear-gradient(135deg,#ff4f8b,#b04cff);color:#fff;font:inherit;font-weight:800;font-size:16px;box-shadow:0 10px 28px rgba(255,79,139,.3);cursor:pointer}button:active{transform:scale(.98)}.error{margin-top:12px;padding:10px 14px;border-radius:12px;background:rgba(255,123,134,.12);color:#ff9aa4;font-size:14px}</style><main><h1>Kazumi</h1><p>登录后此设备将保持登录 1 年。</p>{error}<form method="post" action="/auth/login"><input type="hidden" name="next" value="{next}"><label for="username">用户名</label><input id="username" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" required><button type="submit">登录</button></form></main></html>'''

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass # No credentials, query strings or signed URLs in logs.
    def send(self,status,body=b'',headers=None):
        if isinstance(body,str): body=body.encode()
        self.send_response(status)
        for k,v in {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Content-Length':str(len(body)),**(headers or {})}.items():self.send_header(k,v)
        self.end_headers()
        if self.command!='HEAD':self.wfile.write(body)
    def json(self,status,data):self.send(status,json.dumps(data,ensure_ascii=False))
    def logged_in(self):
        try:
            cookies=SimpleCookie();cookies.load(self.headers.get('Cookie',''))
            return COOKIE in cookies and valid_token(cookies[COOKIE].value)
        except Exception:return False
    def do_GET(self):
        route=urlsplit(self.path);params={k:v[0] for k,v in parse_qs(route.query).items()}
        if route.path=='/auth/check':
            if self.logged_in():return self.send(204)
            uri=safe_next(self.headers.get('X-Forwarded-Uri','/'))
            if uri.startswith(('/api/','/proxy/')):return self.json(401,{'error':'login_required','message':'请重新登录'})
            return self.send(303,headers={'Location':'/auth/login?'+urlencode({'next':uri})})
        if route.path=='/auth/login':
            body=LOGIN.replace('{error}','').replace('{next}',html.escape(safe_next(params.get('next','/')),quote=True))
            return self.send(200,body,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; img-src 'self'; manifest-src 'self'; frame-ancestors 'none'"})
        try:
            started=time.monotonic()
            if route.path in ('/api/danmaku','/api/danmaku/search','/api/danmaku/episodes','/api/danmaku/episode'):
                if not self.logged_in(): return self.json(401, {'error':'login_required','message':'请重新登录'})
                status,data=danmaku.handle(route.path,params)
            elif route.path=='/api/resolve': status,data=resolve(params)
            elif route.path=='/api/probe':
                if params.get('plugin')=='aafun': params['plugin']='moonci'
                status,data=probe(params)
            elif route.path=='/api/search':
                if params.get('plugin')=='aafun': params['plugin']='moonci'
                status,data=api(route.path,params)
            elif route.path=='/api/episodes':
                n,src=params.get('plugin'),params.get('src','')
                if src.isdigit() and n in ('moonci','LMM','aafun'):
                    params['src']=('https://www.lmm85.com/vod/detail/id/'+src+'.html') if n=='LMM' else 'https://www.moonci.com/anime/'+src+'.html'
                if n=='aafun': params['plugin']='moonci'
                status,data=api(route.path,params)
            else:return self.send(404)
            data.setdefault('timing',{})['totalMs']=round((time.monotonic()-started)*1000)
            return self.json(status,data)
        except requests.Timeout:return self.json(504,{'error':'upstream_timeout','message':'来源响应超时，请选择其他来源'})
        except Exception:return self.json(502,{'error':'upstream_unavailable','message':'来源暂时无法访问，请重试或切换来源'})
    def do_POST(self):
        route=urlsplit(self.path)
        if route.path not in ('/auth/login','/auth/logout'):return self.send(404)
        if self.headers.get('Origin') not in ORIGINS:return self.send(403)
        if route.path=='/auth/logout':
            return self.send(303,headers={'Location':'/auth/login','Set-Cookie':COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'})
        try:
            length=int(self.headers.get('Content-Length','0'))
            if length<1 or length>4096:return self.send(413)
            data={k:v[0] for k,v in parse_qs(self.rfile.read(length).decode()).items()}
        except (ValueError,UnicodeError):return self.send(400)
        ip=self.headers.get('X-Forwarded-For',self.client_address[0]).split(',')[0].strip()
        with FAILURE_LOCK:
            now=time.time(); history=[x for x in FAILURES.get(ip,[]) if now-x<300]
            if len(history)>=10:return self.send(429,'请稍后再试',{'Retry-After':'300','Content-Type':'text/plain; charset=utf-8'})
            FAILURES[ip]=history+[now]
            if len(FAILURES)>4096:
                for k in list(FAILURES):
                    if not FAILURES[k] or now-FAILURES[k][-1]>300:FAILURES.pop(k,None)
        password=data.get('password','').encode()
        password_ok=len(password)<=72 and bcrypt.checkpw(password,CONFIG['password_hash'].encode())
        if hmac.compare_digest(data.get('username','').encode(),CONFIG['username'].encode()) and password_ok:
            with FAILURE_LOCK:FAILURES.pop(ip,None)
            return self.send(303,headers={'Location':safe_next(data.get('next','/')),'Set-Cookie':COOKIE+'='+token()+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+str(TTL)})
        page=LOGIN.replace('{error}','<div class="error">用户名或密码不正确</div>').replace('{next}',html.escape(safe_next(data.get('next','/')),quote=True))
        return self.send(401,page,{'Content-Type':'text/html; charset=utf-8'})

if __name__=='__main__':
    CONFIG.update(json.loads(Path(os.environ.get('KAZUMI_AUTH_CONFIG','/opt/kazumi/secrets/web-auth.json')).read_text()))
    danmaku.configure()
    ThreadingHTTPServer(('127.0.0.1',8334),Handler).serve_forever()
