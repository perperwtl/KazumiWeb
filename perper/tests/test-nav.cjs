// Run from the repo root: node perper/tests/test-nav.cjs
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync('web/app.js', 'utf8');
const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
const ctx = {
  location: { hash: '#/home', replace(h) { this.hash = h; } }, history: { length: 5, backs: 0, back() { this.backs++; } },
  sessionStorage: { getItem: () => null, setItem() {} }, decodeURIComponent, encodeURIComponent,
};
vm.createContext(ctx);
vm.runInContext(cut('function parseRoute()', 'function go(') + cut('function sessionJson(', 'const ROUTE_SCROLL') +
  cut('// ====== 导航栈', '// ====== Dispatch ======') + ';this.t=trackNavigation;this.b=goBack;this.N=NAV;', ctx);
const visit = (h) => { ctx.location.hash = h; return ctx.t(); };
assert.equal(visit('#/home'), false);
assert.equal(visit('#/search?f=x'), false);
assert.equal(visit('#/bangumi?id=1'), false);
assert.equal(visit('#/search?f=x'), true, 'returning to the previous page is a back navigation');
assert.equal(visit('#/bangumi?id=2'), false);
ctx.b(); assert.equal(ctx.history.backs, 1, 'with history, back uses the browser history');
// After iOS reloads the home-screen app the history is gone: go to a sensible parent instead of doing nothing.
ctx.N.stack = ['#/play?bid=554779&episode=1']; ctx.location.hash = '#/play?bid=554779&episode=1';
ctx.b(); assert.equal(ctx.location.hash, '#/bangumi?id=554779');
ctx.N.stack = ['#/bangumi?id=554779']; ctx.b(); assert.equal(ctx.location.hash, '#/home');
console.log('PASS back/forward detection, history back, parent fallback after reload');
