const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const code=fs.readFileSync('web/source-speed.js','utf8')+';globalThis.discovery=SourceDiscovery;globalThis.speed=SourceSpeed';
const storage=new Map();let now=1000000,searches=0,probes=0,version='1';
function realm(){
 const c=vm.createContext({AbortController,DOMException,Date:{now:()=>now},performance,URL,URLSearchParams,Uint8Array,TextDecoder,setTimeout,clearTimeout,location:{origin:'https://test'},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
 vm.runInContext(code,c);
 c.fetch=async()=>({ok:true,json:async()=>['sorani','moonci','AGE','empty'].map(name=>({name,version:name==='moonci'?version:'1',baseUrl:'https://'+name+'.test'}))});
 c.speed.probe=async({bid,plugin,src})=>{probes++;c.speed.save(bid,plugin,src,1200,'probe');return 1200};
 c.options={chooseRoad:()=>0,search:async(name)=>{searches++;if(name==='AGE')throw new Error('403');return name==='empty'?[]:[{src:'1'}]}};
 return c;
}
async function run(c,id=1){const j=c.discovery.start({id,name:'Title'},c.options);await j.ready;await j.done;c.discovery.stop();return j;}
(async()=>{
 let c=realm();await run(c);assert.equal(searches,4);assert.equal(probes,2);
 const sampleAt=c.speed.get(1,'sorani','1').at;
 let job=await run(c);assert.equal(job.cacheHits,4);assert.equal(searches,4);assert.equal(probes,2);
 now+=12*3600000;storage.delete('kazumi-source-speed-v1');c=realm();job=await run(c);
 assert.equal(job.cacheHits,4);assert.equal(searches,4);assert.equal(probes,2);assert.equal(c.speed.get(1,'sorani','1').at,sampleAt);
 version='2';job=await run(c);assert.equal(job.cacheHits,3);assert.equal(searches,5);assert.equal(probes,3);
 now=sampleAt+24*3600000+1;job=await run(c);assert.equal(job.cacheHits,1);assert.equal(searches,8);assert.equal(probes,4);
 await run(c,2);assert.equal(searches,12);assert.equal(probes,6);
 console.log('PASS 24h cache skips search/probe, failures and empty results cached, reload persistence, fixed expiry, provider-change invalidation and anime isolation');
})().catch(e=>{console.error(e);process.exit(1)});
