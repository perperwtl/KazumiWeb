// Run from the repo root: node perper/tests/test-v3-helpers.cjs
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync('web/app.js', 'utf8');
const pick = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
const context = { window: { devicePixelRatio: 3 }, URL, URLSearchParams, APP_SETTINGS: { imageMirror: true } };
vm.createContext(context);
vm.runInContext(
  pick('const IMG_STEPS', 'function coverImg(') +
  pick('function episodeLabel(', '// ctx: { plugin') +
  pick('function episodeTitleShort(', '// 角色资料 sheet') +
  'this.api = { imgWidth, bangumiImageUrl, episodeLabel, episodeTitleShort };', context);
const { imgWidth, bangumiImageUrl, episodeLabel, episodeTitleShort } = context.api;

// Posters are resized for the device instead of downloading 1–2 MB originals.
assert.equal(imgWidth(120), 360);
const u = new URL(bangumiImageUrl('https://lain.bgm.tv/r/400/pic/cover/l/17/c7/554779_oPitO.jpg', 120));
assert.equal(u.host, 'wsrv.nl');
assert.equal(u.searchParams.get('url'), 'lain.bgm.tv/pic/cover/l/17/c7/554779_oPitO.jpg');
assert.equal(u.searchParams.get('w'), '360');
assert.equal(u.searchParams.get('output'), 'webp');
assert.equal(bangumiImageUrl('https://example.com/a.jpg', 120), 'https://example.com/a.jpg');

// Episode grid labels.
assert.deepEqual({ ...episodeLabel('第01集', 0) }, { short: '1', long: false });
assert.deepEqual({ ...episodeLabel('EP 12', 0) }, { short: '12', long: false });
assert.deepEqual({ ...episodeLabel('', 4) }, { short: '5', long: false });
assert.equal(episodeLabel('剧场版 特别篇', 0).long, true);
assert.equal(episodeTitleShort('01', 0), '第 1 集');

// Resume-to-timestamp is gone: the player never seeks to a saved progress position.
const player = fs.readFileSync('web/player.js', 'utf8');
assert(!/progresses[^\n]*progressMs[^\n]*\n[^\n]*currentTime\s*=/.test(player));
assert(!player.includes('继续播放"'), 'no "resumed from mm:ss" toast');
// Web fullscreen is position:fixed inside .page: nothing on the page wrapper may keep a transform
// (a filling transform animation made the page the containing block and pushed the video down on iOS).
const css = fs.readFileSync('web/styles.css', 'utf8');
const pageIn = /@keyframes page-in \{([^}]*)\}/.exec(css)[1];
assert(!/transform/.test(pageIn), 'page-in animation must not animate transform');
assert(!/\.content > \*[^}]*animation:[^;]*\b(both|forwards)\b/.test(css), 'page-in must not fill forwards');
// Danmaku canvas is a replaced element: width/height:auto would make it its own pixel size (disappears in fullscreen).
assert(!/danmaku-canvas[^{]*\{[^}]*width:\s*auto/.test(css), 'danmaku canvas must be sized explicitly');
// Auto-next is opt-in.
assert(player.includes('let autoNext = prefs.autoNext === true;'));
console.log('PASS responsive images, episode labels, no timestamp resume, fullscreen containing block, auto-next opt-in');
