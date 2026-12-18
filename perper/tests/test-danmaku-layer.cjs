const fs = require('fs'), vm = require('vm'), assert = require('assert');
let queued = new Map(), next = 0, config = {};
const context = {
  document: { createElement: () => ({className:'',classList:{toggle(){}},getContext:()=>({setTransform(){},scale(){},measureText:()=>({width:50}),clearRect(){},fillText(){},strokeText(){},drawImage(){}}),getBoundingClientRect:()=>({width:408,height:230}),remove(){}})},
  localStorage: {getItem:()=>JSON.stringify(config),setItem:(k,v)=>{config=JSON.parse(v)}},
  ResizeObserver: class {observe(){} disconnect(){}}, window:{devicePixelRatio:3},
  requestAnimationFrame: f=>{queued.set(++next,f);return next},cancelAnimationFrame:id=>queued.delete(id)
};
vm.createContext(context);
vm.runInContext(fs.readFileSync('web/player.js','utf8').split('let activeDanmaku = null;')[0]+'\nthis.Layer=DanmakuLayer;',context);
const video={currentTime:0,paused:false};const layer=new context.Layer(video,{append(){}});
assert.equal(queued.size,1);
layer.load([{time:1,type:1,color:0,message:'hello'}]);
video.currentTime=1;layer.update(.01);assert.equal(layer.activeRolling.length,1);assert.equal(layer.activeRolling[0].color,'#000000');layer.render();
layer.setConfig({enabled:false});assert.equal(queued.size,0);assert.equal(config.enabled,false);
layer.setConfig({enabled:true});assert.equal(queued.size,1);assert.equal(layer.canvas.width,1224);
video.currentTime=30;layer.update(.01);assert.equal(layer.activeRolling.length,0);
let aborted=false;layer.request={abort(){aborted=true}};layer.dispose();assert.equal(queued.size,0);assert(aborted);assert(layer.disposed);
console.log('PASS synchronized video time, black comments, off stops rendering, on resizes at phone DPR, seek and disposal');
