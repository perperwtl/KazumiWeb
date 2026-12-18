// Run from the repo root: node perper/tests/test-title-match.cjs
// Real names returned by the sources for 飙马野郎 JOJO的奇妙冒险 第二&第三赛段 (25 Oct 2026).
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync('web/app.js', 'utf8');
const block = src.slice(src.indexOf('function alternateSeasonSearchKeyword('), src.indexOf('async function pluginSearchSingle('));
const responses = {};
const context = { pluginSearchSingle: async (plugin, kw) => (responses[plugin] || {})[kw] || [] };
vm.createContext(context);
vm.runInContext(block + ';this.api={titleSeasons,titleCore,matchTier,searchKeywords,searchSourceForBangumi,decodeEntities};', context);
const { titleSeasons, titleCore, matchTier, searchKeywords, searchSourceForBangumi } = context.api;

const jojo = '飙马野郎 JOJO的奇妙冒险 第二&第三赛段';
assert.deepEqual([...titleSeasons(jojo)].sort(), [2, 3]);
assert.deepEqual([...titleSeasons('JOJO的奇妙冒险 飙马野郎 第二•第三赛段')].sort(), [2, 3]);
assert.equal(titleCore(jojo), '飙马野郎 JOJO的奇妙冒险');
assert.deepEqual([...titleSeasons('赛博朋克：边缘行者 2')], [2]);
assert.deepEqual([...titleSeasons('JOJO的奇妙冒险 石之海 Part.3')], [3]);

const T = [jojo];
assert.equal(matchTier(T, '飙马野郎 JOJO的奇妙冒险 第二&amp;第三赛段'), 0);       // mutefun, entity-encoded
assert.equal(matchTier(T, 'JOJO的奇妙冒险 飙马野郎 第二•第三赛段'), 0);            // 7sefun, other word order
assert.equal(matchTier(T, 'JOJO的奇妙冒险 飙马野郎'), 1);                         // giriGiriLove: no season marked
assert.equal(matchTier(T, '飙马野郎 JOJO的奇妙冒险 第一赛段'), -1);                 // different stage
assert.equal(matchTier(T, 'JOJO的奇妙冒险 星尘斗士'), -1);                         // different part
assert.equal(matchTier(['青之箱 第二季'], '青之箱'), 1);
assert.equal(matchTier(['青之箱'], '青之箱 第二季'), -1);
assert.equal(matchTier(['学生会也有洞！'], '学生会也有洞'), 0);

const kws = searchKeywords({ nameCn: jojo, alias: [] });
assert.deepEqual(kws.slice(0, 4), [jojo, '飙马野郎 JOJO的奇妙冒险', 'JOJO的奇妙冒险', '飙马野郎']);

(async () => {
  // giriGiriLove: the full name finds nothing; the series name finds the entry (and other parts, which are rejected).
  responses.giriGiriLove = { 'JOJO的奇妙冒险': [
    { name: 'JOJO的奇妙冒险 飙马野郎', src: 'a' }, { name: 'JOJO的奇妙冒险 星尘斗士', src: 'b' }, { name: 'JOJO的奇妙冒险', src: 'c' }] };
  let r = await searchSourceForBangumi('giriGiriLove', { nameCn: jojo, alias: [] });
  assert.deepEqual(r.map((x) => x.name), ['JOJO的奇妙冒险 飙马野郎']);
  // 7sefun: the full name returns the 1st stage first; keep searching and rank the matching stage first.
  responses['7sefun'] = {
    [jojo]: [{ name: 'JOJO的奇妙冒险 飙马野郎', src: 's1' }],
    'JOJO的奇妙冒险': [{ name: 'JOJO的奇妙冒险 飙马野郎', src: 's1' }, { name: 'JOJO的奇妙冒险 飙马野郎 第二•第三赛段', src: 's23' }],
  };
  r = await searchSourceForBangumi('7sefun', { nameCn: jojo, alias: [] });
  assert.equal(r[0].src, 's23'); assert.equal(r[0].tier, 0);
  // Nothing recognisable: keep the raw first results as unverified rather than "no result".
  responses.odd = { 'Some Show': [{ name: 'ズレた名前', src: 'z' }] };
  r = await searchSourceForBangumi('odd', { nameCn: 'Some Show', alias: [] });
  assert.equal(r[0].tier, 2);
  console.log('PASS season parsing, word-order/entity matching, wrong-season rejection, keyword fallbacks, ranking');
})().catch((e) => { console.error(e); process.exit(1); });
