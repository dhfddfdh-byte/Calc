import {buildSeries,combineValueHistory} from './pet-history.mjs';

const DAY=86400000;
const normalize=name=>String(name??'').normalize('NFKC').trim().toLowerCase();
const positive=value=>Number.isFinite(value)&&value>0;
const relative=(next,previous)=>next/previous-1;
const signedPercent=value=>(value>=0?'+':'')+(value*100).toFixed(1)+'%';
const median=values=>{
 const sorted=[...values].sort((a,b)=>a-b);
 const middle=Math.floor(sorted.length/2);
 return (sorted[middle]+sorted[Math.floor((sorted.length-1)/2)])/2;
};

function periodTrend(days,period,minSpan){
 const periods=new Map();
 for(const point of days){
  const key=Math.floor(point.t/period);
  const bucket=periods.get(key)??[];
  bucket.push(point);
  periods.set(key,bucket);
 }
 const timeline=[...periods.values()].map(bucket=>({t:bucket.at(-1).t,value:median(bucket.map(p=>p.value))}));
 if(timeline.length<4||timeline.at(-1).t-timeline[0].t<minSpan)return null;
 const moves=timeline.slice(1).map((point,i)=>relative(point.value,timeline[i].value));
 const slope=relative(timeline.at(-1).value,timeline[0].value);
 const agreement=moves.filter(move=>Math.sign(move)===Math.sign(slope)).length/moves.length;
 return Math.abs(slope)>=.15&&agreement>=.67?(slope>0?'rising':'falling'):null;
}

export function summarizeTimeline(points,now){
 const byDay=new Map();
 for(const point of points){
  if(positive(point.value)&&Number.isFinite(point.t)&&point.t<=now)byDay.set(Math.floor(point.t/DAY),point);
 }
 const days=[...byDay.values()].sort((a,b)=>a.t-b.t);
 if(!days.length)return {count:0};
 const first=days[0],last=days.at(-1);
 const span=(last.t-first.t)/DAY;
 const fresh=now-last.t<=30*DAY;
 const recentMovement=fresh?periodTrend(days.filter(p=>p.t>=last.t-90*DAY),7*DAY,28*DAY):null;
 const longMovement=fresh?periodTrend(days,30*DAY,90*DAY):null;
 const movement=recentMovement??longMovement;

 let spike=null;
 if(fresh){
  const recent=days.filter(point=>point.t>=last.t-28*DAY);
  for(const point of recent){
   if(point.t<now-14*DAY||last.value<point.value*.9)continue;
   const baseline=recent.filter(prior=>prior.t<point.t&&prior.t>=point.t-14*DAY);
   if(!baseline.length)continue;
   const previous=baseline.at(-1);
   const jump=relative(point.value,previous.value);
   if(jump>=.25&&(spike===null||jump>spike))spike=jump;
  }
 }
 return {count:days.length,first:first.t,last:last.t,span,fresh,change:relative(last.value,first.value),movement,spike};
}

function byPet(rows){
 const index=new Map();
 for(const row of rows){
  const name=normalize(row.name||row['pet name']);
  const entries=index.get(name)??[];
  entries.push(row);
  index.set(name,entries);
 }
 return index;
}

export function createHistoryLookup(legacy,providerRows,observations,factor,now=Date.now()){
 const old=byPet(legacy),providers=byPet(providerRows),cache=new Map();
 return pet=>{
  const name=normalize(pet.n);
  const key=JSON.stringify([name,pet.type||'reg',!!pet.f_st,!!pet.r_st]);
  if(cache.has(key))return cache.get(key);
  const known=old.get(name)??[],imported=providers.get(name)??[];
  const elve=buildSeries(pet,'value',known,observations,imported,'elve');
  const amvgg=buildSeries(pet,'ride-pot',[],observations,imported,'amvgg');
  const a=summarizeTimeline(elve.points,now),b=summarizeTimeline(amvgg.points,now);
  const paired=summarizeTimeline(combineValueHistory(elve.points,amvgg.points,factor),now);
  const distinct=[a,b].filter(s=>s.count);
  const first=Math.min(...distinct.map(s=>s.first));
  const report={
   name:pet.n,
   variant:elve.variant,
   elve:a,amvgg:b,paired,
   recent:first!==Infinity&&now-first<=14*DAY,
   spike:[a,b,paired].some(s=>s.spike!=null),
   rising:paired.movement==='rising'&&!distinct.some(s=>s.movement==='falling'||s.spike!=null),
   falling:paired.movement==='falling'||(distinct.some(s=>s.movement==='falling')&&!distinct.some(s=>s.movement==='rising')),
   covered:paired.count>=4&&paired.span>=21&&paired.fresh,
  };
  if(cache.size>=120)cache.delete(cache.keys().next().value);
  cache.set(key,report);
  return report;
 };
}

export function evaluateTradeAdvice(give,receive,{value,demand,history,factor,sheetUpdatedAt,now=Date.now()}){
 const sides=[give,receive].map(pets=>pets.map(pet=>({
  pet,elve:value(pet,'value'),amvgg:value(pet,'baseless'),demand:demand(pet),history:history(pet)
 })));
 const totals=source=>sides.map(items=>items.length&&items.every(item=>positive(item[source]))
  ? items.reduce((sum,item)=>sum+item[source],0):null);
 const elve=totals('elve'),amvgg=totals('amvgg');
 const elveGain=elve.every(positive)?relative(elve[1],elve[0]):null;
 const amvggGain=amvgg.every(positive)?relative(amvgg[1],amvgg[0]):null;
 const comparable=positive(factor)&&elveGain!==null&&amvggGain!==null;
 const prices=sides.map((items,side)=>items.map(item=>comparable?(item.elve+item.amvgg*factor)/2
  :elveGain!==null?item.elve:amvggGain!==null?item.amvgg:0));
 const bundle=prices.map(values=>values.reduce((sum,value)=>sum+value,0));
 const gain=bundle.every(positive)?relative(bundle[1],bundle[0]):null;
 const ratio=(side,predicate)=>bundle[side]>0?sides[side].reduce((sum,item,index)=>sum+(predicate(item.history)?prices[side][index]:0),0)/bundle[side]:0;
 const demandTotals=sides.map((items,side)=>bundle[side]>0&&items.every(item=>Number.isFinite(item.demand))
  ?items.reduce((sum,item,index)=>sum+item.demand*prices[side][index],0)/bundle[side]:null);
 const demandChange=demandTotals.every(Number.isFinite)?demandTotals[1]-demandTotals[0]:null;
 const disagree=elveGain!==null&&amvggGain!==null&&(
  Math.abs(elveGain-amvggGain)>=.2||Math.min(elveGain,amvggGain)<=-.03&&Math.max(elveGain,amvggGain)>=.03
 );
 const details={sides,elveGain,amvggGain,gain,comparable,demandChange};
 const outcome=(label,reason,tone='wait')=>({...details,label,reason,tone});
 if(gain===null)return outcome('Check first','Exact values are missing for this trade.');
 if(elveGain!==null&&amvggGain!==null&&Math.max(elveGain,amvggGain)<-.08&&(demandChange===null||demandChange<2)){
  return outcome('Pass','Both providers show a meaningful value loss.','pass');
 }
 if(ratio(1,h=>h.spike)>=.2)return outcome('Wait','A major part of what you receive just jumped in value.');
 if(disagree)return outcome('Check first','Elvebredd and AMVGG disagree on the size or direction of the trade.');
 if(ratio(1,h=>h.recent)>=.2)return outcome('Wait','A major part of what you receive has two weeks of price records or less.');
 if(ratio(1,h=>h.falling)>=.3&&gain<.15)return outcome('Pass','A major part of what you receive has been falling over several weeks.','pass');
 if(demandChange!==null&&demandChange<=-2&&gain<.2)return outcome('Pass','The pets you receive have lower demand and too little extra value to offset it.','pass');
 if(!comparable)return outcome('Check first','A combined check needs comparable exact values from both providers.');
 if(Math.min(ratio(0,h=>h.covered),ratio(1,h=>h.covered))<.75)return outcome('Check first','Too little overlapping Elvebredd and AMVGG history for a confident call.');
 if(!positive(sheetUpdatedAt)||now-sheetUpdatedAt>7*DAY)return outcome('Check first','The latest spreadsheet update is older than a week or its date is unknown.');
 if(demandChange===null)return outcome('Check first','Demand is missing for at least one exact variant.');
 if(ratio(0,h=>h.rising)>=.45&&ratio(1,h=>h.rising)<.3&&gain<.1)return outcome('Wait','Much of what you give is steadily rising and the gain is small.');
 if(gain>=.05&&Math.min(elveGain,amvggGain)>=0&&demandChange>=-1){
  return outcome('Worth considering',ratio(1,h=>h.rising)>=.35
   ?'You gain value and much of what you receive is steadily rising.'
   :'You gain value across both providers and keep similar or better demand.','go');
 }
 if(gain>=-.03&&Math.min(elveGain,amvggGain)>=-.05&&demandChange>=0&&ratio(1,h=>h.rising)>=.5){
  return outcome('Worth considering','The values are close and most of what you receive has been rising steadily.','go');
 }
 if(gain>=-.03&&demandChange>=1&&Math.min(elveGain,amvggGain)>=-.05){
  return outcome('Worth considering','The values are close and what you receive has stronger demand.','go');
 }
 return outcome('Wait','The gain is too small for the demand and price history in this offer.');
}

export function describeHistory(stats){
 if(!stats.count)return 'No recorded values';
 const when=t=>new Date(t).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});
 const change=stats.count>1?' · '+signedPercent(stats.change)+' over the recorded period':'';
 return stats.count+' recorded days · '+when(stats.first)+(stats.count>1?' to '+when(stats.last):'')+change;
}
