const CACHE = 'calc-market-feeds-v1';
const MAX_FEED_BYTES = 16_000_000;

export async function fetchFeed(url, {timeout = 8000, gzip = false} = {}) {
 const response = await fetch(url, {cache: 'no-cache', signal: AbortSignal.timeout(timeout)});
 if (!response.ok) throw Error('Feed HTTP '+response.status);
 if (Number(response.headers.get('content-length')) > MAX_FEED_BYTES) throw Error('Feed too large');
 const body = gzip ? response.body.pipeThrough(new DecompressionStream('gzip')) : response.body;
 const reader = body.getReader();
 const decoder = new TextDecoder();
 let length = 0, text = '';
 try {
  while (true) {
   const {done,value} = await reader.read();
   if (done) return text+decoder.decode();
   length += value.byteLength;
   if (length > MAX_FEED_BYTES) throw Error('Feed too large');
   text += decoder.decode(value,{stream:true});
  }
 } finally {
  await reader.cancel().catch(()=>{});
 }
}

export async function readStoredFeed(key) {
 try {
  const cache = await caches.open(CACHE);
  return (await cache.match(new URL('./data/cache-'+key,location.href)))?.text();
 } catch { return null; }
}

export async function storeFeed(key, text) {
 try {
  const cache = await caches.open(CACHE);
  await cache.put(new URL('./data/cache-'+key,location.href),new Response(text));
 } catch { /* Storage can be disabled or full. */ }
}

export async function firstUsableFeed(candidates, parse) {
 for (const [origin,read] of candidates) {
  try {
   const text = await read();
   if (typeof text === 'string' && text.trim()) return {origin,text,data:parse(text)};
  } catch (error) {
   console.warn('Calc '+origin+' feed unavailable',error.message);
  }
 }
 throw Error('No usable feed');
}

export const elveFields = ['v','f_v','r_v','fr_v','n_v','n_f_v','n_r_v','nfr_v','m_v','m_f_v','m_r_v','mfr_v'];
export const demandFields = ['d','nd','md'];
export const variantCodes = ['r0','rf','rr','rfr','n0','nf','nr','nfr','m0','mf','mr','mfr'];
export const ridePotFields = variantCodes.map(code=>'amvgg_ride_pot_'+code);
export const petKey = name=>String(name??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
export const coverage = (rows,fields)=>rows.reduce((n,row)=>n+fields.filter(key=>Number(row[key])>0).length,0);

export function usableCoverage(rows, fields, minimum, previous = []) {
 return coverage(rows,fields)>=Math.max(minimum,coverage(previous,fields)*.8);
}

export function withProviderRows(base, source, fields) {
 const byName = new Map();
 for (const row of base) byName.set(petKey(row.n), {...row});
 for (const row of byName.values()) for (const key of fields) delete row[key];
 for (const row of source) {
  const key=petKey(row.n);
  if (!key || !fields.some(field=>Number(row[field])>0)) continue;
  const target=byName.get(key)??{n:row.n};
  for (const field of fields) if (Object.hasOwn(row,field)) target[field]=row[field];
  byName.set(key,target);
 }
 return [...byName.values()];
}
