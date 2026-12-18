// Run from the repo root: node perper/tests/test-danmaku-match.cjs  (dandanplay data captured 25 Oct 2026)
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const app = fs.readFileSync('web/app.js', 'utf8');
const player = fs.readFileSync('web/player.js', 'utf8');
const cut = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));
const store = new Map(); const calls = [];
let api = {};
const ctx = {
  localStorage: { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) }, URLSearchParams,
  fetchJson: async (u) => api[u](), fetchJsonOnce: async (u) => { calls.push(u); const f = api[u.split('&alt=')[0].replace(/&episode=\d+$/, '')] || api[u]; if (!f && u.includes('/api/danmaku/search')) return { items: [] }; if (!f) { const e = new Error('404'); e.status = 404; throw e; } return f(); },
};
vm.createContext(ctx);
vm.runInContext(cut(app, 'function alternateSeasonSearchKeyword(', 'async function pluginSearchSingle(') +
  cut(app, 'function episodeLabel(', '// ctx: { plugin') +
  cut(player, 'function danmakuChoices()', 'function danmakuSearchHistory()') + ';this.auto=autoMatchDanmaku;this.save=saveDanmakuChoice;', ctx);
const S = (kw) => '/api/danmaku/search?keyword=' + encodeURIComponent(kw);
(async () => {
  // JOJO: no Bangumi mapping on dandanplay; found by searching 飙马野郎. sorani lists it as 2..6, so
  // its 1st item ("2") must load dandanplay episode 2, not 1.
  api = {
    '/api/bangumi/639938': () => ({ nameCn: '飙马野郎 JOJO的奇妙冒险 第二&第三赛段', name: 'スティール・ボール・ラン', alias: [] }),
    [S('飙马野郎')]: () => ({ items: [{ animeId: 19287, animeTitle: 'JOJO的奇妙冒险 飙马野郎' }] }),
    [S('JOJO的奇妙冒险')]: () => ({ items: [{ animeId: 10206, animeTitle: 'JOJO的奇妙冒险 星尘斗士' }] }),
    '/api/danmaku/episodes?animeId=19287': () => ({ items: [1, 2, 3].map((n) => ({ episodeId: 1928700 + n, episodeNumber: String(n), episodeTitle: '第' + n + '话' })) }),
    '/api/danmaku/episode?episodeId=1928702': () => ({ items: [{ time: 1, message: 'ok' }] }),
  };
  let dm = await ctx.auto('639938', '2', 1);
  assert.equal(dm.episodeTitle, '第2话'); assert.equal(dm.animeTitle, 'JOJO的奇妙冒险 飙马野郎');
  // The match is remembered: the next episode skips the title search.
  const before = calls.filter((c) => c.includes('search')).length;
  api['/api/danmaku/episode?episodeId=1928703'] = () => ({ items: [] });
  await ctx.auto('639938', '3', 2);
  assert.equal(calls.filter((c) => c.includes('search')).length, before);

  // 大理寺日志 第三季: pick 第3季, not the first season or 贰.
  api = {
    '/api/bangumi/449346': () => ({ nameCn: '大理寺日志 第三季', name: '大理寺日志 第三季', alias: [] }),
    [S('大理寺日志')]: () => ({ items: [{ animeId: 15514, animeTitle: '大理寺日志' }, { animeId: 17853, animeTitle: '大理寺日志 贰' }, { animeId: 20478, animeTitle: '大理寺日志 第3季' }] }),
    '/api/danmaku/episodes?animeId=20478': () => ({ items: [{ episodeId: 2047801, episodeNumber: '1', episodeTitle: 'ep1' }] }),
    '/api/danmaku/episode?episodeId=2047801': () => ({ items: [] }),
  };
  dm = await ctx.auto('449346', '第01集', 1);
  assert.equal(dm.animeTitle, '大理寺日志 第3季');

  // A manual choice wins over everything for later episodes.
  ctx.save('449346', { animeId: 15514, animeTitle: '大理寺日志', manual: true });
  api['/api/danmaku/episodes?animeId=15514'] = () => ({ items: [{ episodeId: 1551401, episodeNumber: '1', episodeTitle: 'old' }] });
  api['/api/danmaku/episode?episodeId=1551401'] = () => ({ items: [] });
  dm = await ctx.auto('449346', '第01集', 1);
  assert.equal(dm.animeTitle, '大理寺日志');
  console.log('PASS danmaku: mapping fallback by title/season, source episode labels, remembered and manual choices');
})().catch((e) => { console.error(e); process.exit(1); });
