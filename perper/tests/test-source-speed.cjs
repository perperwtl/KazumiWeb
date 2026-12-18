const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const values = new Map();
let now = 100000;
const context = vm.createContext({
 localStorage: { getItem:k=>values.get(k), setItem:(k,v)=>values.set(k,v) },
 Date: { now:()=>now }, performance: { now:()=>now++ }, URL, URLSearchParams, AbortController, DOMException, TextDecoder, Uint8Array, setTimeout, clearTimeout,
 location: { origin:'https://anime.test' }, console,
});
vm.runInContext(readFileSync('web/source-speed.js','utf8')+';globalThis.speed=SourceSpeed',context);
const s=context.speed;
s.save('fx','MXdm','123',10300,'playback');s.save('fx','sorani','456',1300,'playback');
assert(s.score(s.get('fx','sorani','456')) < s.score(s.get('fx','MXdm','123')));
assert.equal(s.get('different-title','MXdm','123'),null);
assert.equal(s.get('fx','MXdm','different-season'),null);
assert.equal(s.score(null),Infinity);
s.save('fx','failed','x',null,'probe',true);assert.equal(s.score(s.get('fx','failed','x')),Infinity);
now+=86400001;assert.equal(s.get('fx','MXdm','123'),null);
let calls=[];
context.fetch=async (url)=>{
 calls.push(String(url));
 if(String(url).startsWith('/api/episodes')) return {ok:true,json:async()=>({roads:[{name:'cht',episodes:[{src:'/cht1'}]},{name:'chs',episodes:[{src:'/ep1'}]}]})};
 if(String(url).startsWith('/api/probe')) return {ok:true,json:async()=>({estimateMs:2300,resolveMs:400})};
 throw new Error('unexpected '+url);
};
(async()=>{
 // The phone only fetches the episode list and asks the server to measure (no video bytes on the phone).
 await s.probe({bid:'fx',plugin:'probe',src:'x',chooseRoad:()=>1});
 assert.equal(s.get('fx','probe','x').ms,2300);
 assert.equal(calls.length,2);assert(calls[1].startsWith('/api/probe?'));
 assert.equal(new URL(calls[1],'https://t').searchParams.get('episodeUrl'),'/ep1');
 assert.equal(s.label(s.get('fx','probe','x')),'起播约 2.3 秒');
 context.fetch=async(url)=>String(url).startsWith('/api/episodes')?{ok:true,json:async()=>({roads:[{episodes:[{src:'/ep'}]}]})}:{ok:false,status:502,json:async()=>({})};
 await assert.rejects(s.probe({bid:'fx',plugin:'bad',src:'x',chooseRoad:()=>0}));
 assert(s.get('fx','bad','x').failed);
 context.fetch=async(url)=>String(url).startsWith('/api/episodes')?{ok:true,json:async()=>({roads:[{episodes:[{src:'/ep'}]}]})}:{ok:false,status:503,json:async()=>({})};
 await assert.rejects(s.probe({bid:'fx',plugin:'busy',src:'x',chooseRoad:()=>0}));
 assert.equal(s.get('fx','busy','x'),null);
 console.log('PASS: playback ranking, title isolation, unknown/failure handling, expiry, server-side probing, failure and parser-busy handling');
})().catch(e=>{console.error(e);process.exit(1)});
