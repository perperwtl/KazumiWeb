const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx=vm.createContext({AbortController,DOMException,Date,performance,URL,URLSearchParams,Uint8Array,TextDecoder,setTimeout,clearTimeout,location:{origin:'https://test'},localStorage:{getItem:()=>null,setItem:()=>{}}});
vm.runInContext(fs.readFileSync('web/source-speed.js','utf8')+';globalThis.discovery=SourceDiscovery;globalThis.speed=SourceSpeed',ctx);
const names=['giriGiriLove','sorani','browserA','browserB','browserC'];let searches=[],started=[],finish={};
ctx.fetch=async()=>({ok:true,json:async()=>names.map(name=>({name}))});
ctx.speed.probe=({plugin,signal})=>new Promise((resolve,reject)=>{started.push(plugin);finish[plugin]=resolve;signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true})});
const options={chooseRoad:()=>0,search:async(name)=>{searches.push(name);return[{src:'1'}]}};
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
 const job=ctx.discovery.start({id:1,name:'Title'},options);let updates=0;job.subscribe(()=>updates++);
 assert.equal(ctx.discovery.start({id:1,name:'Title'},options),job);
 await job.ready;await tick();
 assert.equal(searches.length,5);assert.equal(started.length,4);assert.equal(job.states.browserC.queued,true);
 finish.sorani(123);await tick();assert.equal(job.states.sorani.testing,false);assert.equal(job.complete,false);
 finish.browserA(456);await tick();assert(started.includes('browserC'));
 ctx.discovery.stop();await job.done;assert(job.controller.signal.aborted);assert.equal(job.complete,true);
 const next=ctx.discovery.start({id:1,name:'Title'},options);assert.notEqual(next,job);await next.ready;await tick();ctx.discovery.stop();await next.done;
 console.log('PASS automatic parallel discovery, shared picker run, progressive fast results, two parser slots, navigation cancellation and fresh revisit');
})().catch(e=>{console.error(e);process.exit(1)});
