import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSeries,combineValueHistory} from '../src/v2/pet-history.mjs';
import {createHistoryLookup,evaluateTradeAdvice,summarizeTimeline} from '../src/v2/trade-advice.mjs';

const day=86400000;
const now=Date.parse('2026-11-28T18:00:00Z');
const points=pairs=>pairs.map(([days,value])=>({t:now-days*day,value}));
const price=(pet,mode)=>mode==='value'?pet.elve:pet.amvgg;
const give={n:'Give',elve:100,amvgg:10};
const receive={n:'Receive',elve:110,amvgg:11};
const run=(risk={},item=receive,options={})=>evaluateTradeAdvice([give],[item],{
 value:price,demand:()=>6,history:pet=>({covered:true,...(pet===item?risk:{})}),
 factor:10,sheetUpdatedAt:now-day,now,...options
});

test('paired price history uses earlier points only and skips long gaps',()=>{
 const result=combineValueHistory(points([[70,100],[30,120],[4,130]]),points([[29,10],[3,14]]),10);
 assert.deepEqual(result.map(({t,value})=>[t,value]),[[now-29*day,110],[now-3*day,135]]);
});

test('combined chart uses dated imports and matches exact variants',()=>{
 const pet={n:'Dog',type:'neon',f_st:true,r_st:true};
 const rows=[
  {name:'Dog',timestamp:new Date(now-3*day).toISOString(),provider_source:'elve',provider_unit:'elve-sheet',provider_variant:'NFR',provider_value:12},
  {name:'Dog',timestamp:new Date(now-2*day).toISOString(),provider_source:'amvgg',provider_unit:'amvgg-ride-pot',provider_variant:'NFR',provider_value:1.4},
  {name:'Dog',timestamp:new Date(now-day).toISOString(),provider_source:'amvgg',provider_unit:'amvgg-ride-pot',provider_variant:'RFR',provider_value:900},
  {name:'Dog',timestamp:new Date(now-day).toISOString(),provider_source:'amvgg',provider_unit:'amvgg-frost',provider_variant:'NFR',provider_value:0.04,provider_demand:3}
 ];
 const series=buildSeries(pet,'combined',[],[],rows,'amvgg',10);
 assert.equal(series.points.filter(point=>point.value!==null).length,1);
 assert.equal(series.points[0].value,13);
 assert.equal(series.points[1].demand,3);
 assert.equal(series.points[1].value,null);
 const result=createHistoryLookup([],rows,[],10,now)(pet);
 assert.equal(result.amvgg.count,1);
 assert.equal(result.recent,true);
 assert.equal(result.covered,false);
});

test('price history distinguishes multi-week moves, a sudden jump and old data',()=>{
 assert.equal(summarizeTimeline(points([[42,100],[35,105],[28,111],[21,116],[14,124],[7,131],[1,138]]),now).movement,'rising');
 const spike=summarizeTimeline(points([[21,100],[12,100],[3,138],[1,137]]),now);
 assert.ok(spike.spike>.35);
 assert.equal(spike.movement,null);
 assert.equal(summarizeTimeline(points([[70,100],[42,140]]),now).fresh,false);
});

test('recommendation weighs demand, missing histories, source disagreement and possible spikes',()=>{
 assert.equal(run({rising:true}).label,'Worth considering');
 assert.equal(run({rising:true},{...receive,elve:99,amvgg:10}).label,'Worth considering');
 assert.equal(run({spike:true}).label,'Wait');
 assert.equal(run({recent:true}).label,'Wait');
 assert.equal(run({covered:false}).label,'Check first');
 assert.equal(run({}, {...receive,amvgg:9}).label,'Check first');
 assert.equal(run({}, {...receive,elve:82,amvgg:8.2}).label,'Pass');
 assert.equal(run({},receive,{sheetUpdatedAt:0}).label,'Check first');
});
