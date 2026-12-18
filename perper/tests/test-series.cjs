// Run from the repo root: node perper/tests/test-series.cjs  (Bangumi relations captured 27 Oct 2026)
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync('web/app.js', 'utf8');
const block = src.slice(src.indexOf('const SERIES_CACHE'), src.indexOf('function seriesCard('));
const R = (relation, id, nameCn) => ({ relation, bangumi: { id, nameCn } });
const rel = {
  486347: [R('续集', 568244, '药屋少女的呢喃 第三季'), R('前传', 403238, '药屋少女的呢喃')],
  403238: [R('续集', 486347, '药屋少女的呢喃 第二季')],
  568244: [R('前传', 486347, '药屋少女的呢喃 第二季'), R('续集', 599893, '药屋少女的呢喃 第三季 第2部分'),
           R('番外篇', 599894, '剧场版 药屋少女的呢喃 亡妃的秘宝'), R('衍生', 707667, '猫猫的呢喃 第三季')],
  599893: [R('前传', 568244, '药屋少女的呢喃 第三季')],
  639938: [R('前传', 551918, '飙马野郎 JOJO的奇妙冒险 第一赛段')],
  551918: [R('不同世界观', 43558, 'JOJO的奇妙冒险'), R('续集', 639938, '飙马野郎 JOJO的奇妙冒险 第二&第三赛段')],
};
const ctx = { fetchJson: async (u) => ({ items: rel[Number(/\/bangumi\/(\d+)\//.exec(u)[1])] || [] }) };
vm.createContext(ctx);
vm.runInContext(block + ';this.load=loadSeries;', ctx);
(async () => {
  let r = await ctx.load({ id: 568244, nameCn: '药屋少女的呢喃 第三季' });
  assert.deepEqual(r.seasons.map((s) => s.id), [403238, 486347, 568244, 599893]);
  assert.deepEqual(r.extras.map((x) => x.bangumi.id), [599894]);          // movie kept, spin-off (衍生) left out
  assert.strictEqual(await ctx.load({ id: 403238 }), r);                    // shared by every member of the chain
  r = await ctx.load({ id: 639938, nameCn: '飙马野郎 JOJO的奇妙冒险 第二&第三赛段' });
  assert.deepEqual(r.seasons.map((s) => s.id), [551918, 639938]);           // season name without a number
  assert.deepEqual(r.extras.map((x) => x.relation), ['不同世界观']);
  console.log('PASS series chain order by prequel/sequel IDs, extras, shared cache, unnumbered season names');
})().catch((e) => { console.error(e); process.exit(1); });
