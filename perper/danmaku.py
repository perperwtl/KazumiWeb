"""Read-only dandanplay adapter. Credentials and signed requests stay on the server."""
import base64
import hashlib
import json
import math
import os
import threading
import time
from collections import OrderedDict
from pathlib import Path
import requests

CREDENTIALS = {}
CACHE = OrderedDict()
LOCK = threading.Lock()
FETCH_LOCKS = [threading.Lock() for _ in range(8)]
CACHE_BYTES = 0
MAX_BYTES = 16 * 1024 * 1024

class DanmakuError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message

def configure():
    path = os.environ.get('KAZUMI_DANDAN_CONFIG', '/opt/kazumi/secrets/dandanplay.json')
    CREDENTIALS.update(json.loads(Path(path).read_text()))

def positive(value):
    if not str(value).isascii() or not str(value).isdigit() or not 0 < int(value) < 10**12:
        raise DanmakuError(400, '番剧或分集编号无效')
    return str(int(value))

def upstream(path, params=None):
    global CACHE_BYTES
    key = (path, tuple(sorted((params or {}).items())))
    # Coalesce concurrent identical requests without serializing unrelated video work.
    with FETCH_LOCKS[hash(key) % len(FETCH_LOCKS)]:
        with LOCK:
            hit = CACHE.get(key)
            if hit and hit[0] > time.monotonic():
                CACHE.move_to_end(key)
                return json.loads(hit[1])
        app = CREDENTIALS.get('DANDANAPI_APPID', '')
        secret = CREDENTIALS.get('DANDANAPI_KEY', '')
        if not app or not secret:
            raise DanmakuError(503, '弹幕服务尚未配置')
        timestamp = str(int(time.time()))
        signature = base64.b64encode(hashlib.sha256((app + timestamp + path + secret).encode()).digest()).decode()
        try:
            response = requests.get('https://api.dandanplay.net' + path, params=params,
                headers={'X-AppId': app, 'X-Timestamp': timestamp, 'X-Signature': signature}, timeout=(4, 18))
            if response.status_code == 404:
                raise DanmakuError(404, '未找到对应弹幕，可在弹幕设置中手动选择')
            if response.status_code == 429:
                raise DanmakuError(503, '弹幕服务繁忙，请稍后重试')
            response.raise_for_status()
            data = response.json()
            if data.get('success') is False:
                raise DanmakuError(404, '未找到对应弹幕，可在弹幕设置中手动选择')
        except (requests.RequestException, ValueError):
            raise DanmakuError(502, '弹幕暂时无法加载，不影响视频播放') from None
        payload = json.dumps(data, ensure_ascii=False).encode()
        if len(payload) <= MAX_BYTES:
            with LOCK:
                old = CACHE.pop(key, None)
                if old: CACHE_BYTES -= len(old[1])
                CACHE[key] = (time.monotonic() + 4 * 3600, payload)
                CACHE_BYTES += len(payload)
                while CACHE_BYTES > MAX_BYTES or len(CACHE) > 128:
                    _, old = CACHE.popitem(last=False)
                    CACHE_BYTES -= len(old[1])
        return data

def comments(episode_id):
    data = upstream('/api/v2/comment/' + positive(episode_id), {'withRelated': 'true'})
    items = []
    for comment in data.get('comments', []):
        try:
            parts = comment['p'].split(',')
            timestamp, kind, color = float(parts[0]), int(parts[1]), int(parts[2])
            message = comment['m']
            if not math.isfinite(timestamp) or timestamp < 0 or kind not in (1,4,5) or not isinstance(message, str): continue
            items.append({'time': timestamp, 'type': kind, 'color': color & 0xffffff, 'message': message})
        except (KeyError, IndexError, TypeError, ValueError): continue
    return sorted(items, key=lambda item: item['time'])

def handle(path, params):
    try:
        if path == '/api/danmaku/search':
            keyword = params.get('keyword', '').strip()
            if not keyword or len(keyword) > 120: raise DanmakuError(400, '请输入番剧名称')
            data = upstream('/api/v2/search/anime', {'keyword': keyword})
            return 200, {'items': [{k: a.get(k) for k in ('animeId','animeTitle','typeDescription','episodeCount')} for a in data.get('animes', [])]}
        if path == '/api/danmaku/episodes':
            anime_id = positive(params.get('animeId', ''))
            bangumi = upstream('/api/v2/bangumi/' + anime_id).get('bangumi') or {}
            return 200, {'animeId': int(anime_id), 'items': bangumi.get('episodes', [])}
        if path == '/api/danmaku/episode':
            episode_id = positive(params.get('episodeId', ''))
            return 200, {'episodeId': int(episode_id), 'items': comments(episode_id)}
        if path == '/api/danmaku':
            bid = positive(params.get('bangumiId', ''))
            number = positive(params.get('episode', ''))
            # The source's own episode label first (e.g. 第05集), then its position in the list:
            # sources that continue numbering across seasons label differently from their position.
            numbers = [number] + ([positive(params['alt'])] if params.get('alt') else [])
            bangumi = upstream('/api/v2/bangumi/bgmtv/' + bid).get('bangumi') or {}
            # Use the official episode number, never an assumed ID or array offset:
            # specials, trailers and openings may be interspersed in this list.
            episodes = bangumi.get('episodes', [])
            episode = next((e for n in numbers for e in episodes if str(e.get('episodeNumber')) == n), None)
            if not episode: raise DanmakuError(404, '本集暂未匹配到弹幕，可手动选择弹幕源')
            episode_id = positive(episode.get('episodeId', ''))
            return 200, {'bangumiId': int(bid), 'episode': int(episode.get('episodeNumber') or number), 'episodeId': int(episode_id),
                         'animeTitle': bangumi.get('animeTitle', ''), 'episodeTitle': episode.get('episodeTitle', ''),
                         'items': comments(episode_id)}
        return 404, {'error': 'not_found', 'message': '接口不存在'}
    except DanmakuError as error:
        return error.status, {'error': 'danmaku_unavailable', 'message': error.message}
