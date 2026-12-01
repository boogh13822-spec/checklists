/** Offline, deterministic PWA/security and shared UI regressions. No database or provider needed. */
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
const dir=await mkdtemp(join(tmpdir(),'pwa-tests-'));
let passed=0;
async function test(name,fn){await fn();passed++;console.log('✅ '+name);}
try{
  const file=join(dir,'app.mjs');
  await build({stdin:{contents:`export {default as worker} from './src/index';export * from './src/ui/pwa';export {CORE_JS,appShell,publicShell} from './src/ui/layout';export {fetchWeather} from './src/lib/sms';export {DEFAULT_SETTINGS} from './src/lib/settings';`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',outfile:file});
  const m=await import(pathToFileURL(file));
  let queries=0;
  const env={DB:{prepare(){queries++;throw Error('Database must not be used');}},JWT_SECRET:'local-test-only'};
  async function request(path,method='GET'){
    const tasks=[];const response=await m.worker.fetch(new Request('https://app.test'+path,{method,headers:{Cookie:'cc_session=invalid'}}),env,{waitUntil:p=>tasks.push(p)});await Promise.all(tasks);return response;
  }
  await test('manifest is public, RTL Persian, standalone, same-origin and has stable root scope/id',async()=>{
    const r=await request('/manifest.webmanifest');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/manifest\+json/);const manifest=await r.json();assert.equal(manifest.id,'/');assert.equal(manifest.scope,'/');assert.equal(manifest.start_url,'/');assert.equal(manifest.dir,'rtl');assert.equal(manifest.lang,'fa');assert.equal(manifest.display,'standalone');assert.equal(manifest.icons.length,2);assert(!manifest.shortcuts);assert.equal(queries,0);
  });
  await test('both PNG icons have true 192/512 dimensions and safe public cache headers',async()=>{
    for(const size of [192,512]){const r=await request('/app-icon-'+size+'.png');assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/png');const data=Buffer.from(await r.arrayBuffer());assert.equal(data.subarray(1,4).toString(),'PNG');assert.equal(data.readUInt32BE(16),size);assert.equal(data.readUInt32BE(20),size);assert.match(r.headers.get('cache-control'),/public/);}assert.equal(queries,0);
  });
  await test('service worker is no-store JavaScript with explicit scope and restrictive install policies',async()=>{
    const r=await request('/sw.js');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/javascript/);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('service-worker-allowed'),'/');assert.match(r.headers.get('content-security-policy'),/worker-src 'self'/);assert.match(r.headers.get('content-security-policy'),/manifest-src 'self'/);assert.equal(queries,0);new vm.Script(await r.text());new vm.Script(m.PWA_JS);new vm.Script(m.CORE_JS);
  });
  await test('public install assets support HEAD without authentication or any DB queries',async()=>{
    for(const path of ['/sw.js','/manifest.webmanifest','/app-icon-192.png']){const r=await request(path,'HEAD');assert.equal(r.status,200);assert.equal(await r.text(),'');}assert.equal(queries,0);
  });
  function workerSandbox(fetch){const events={};let claimed=0,skips=0;const self={location:{origin:'https://app.test'},clients:{claim(){claimed++;return Promise.resolve();}},skipWaiting(){skips++;},addEventListener(name,fn){events[name]=fn;}};vm.runInNewContext(m.SERVICE_WORKER,{self,URL,fetch,Response});return {events,get claimed(){return claimed;},get skips(){return skips;}};}
  const navigation={method:'GET',mode:'navigate',url:'https://app.test/admin/customers/123?secret=private'};
  await test('offline navigation gets only a generic no-store 503 screen, never the private URL/data',async()=>{
    const sw=workerSandbox(async()=>{throw Error('network down');});let pending;sw.events.fetch({request:navigation,respondWith(p){pending=p;}});const r=await pending;assert.equal(r.status,503);assert.match(r.headers.get('cache-control'),/no-store/);const html=await r.text();assert(html.includes('اتصال'));assert(!html.includes('secret'));assert(!html.includes('/admin/'));assert(!html.includes('123'));assert(!html.includes('tailwind'));
  });
  await test('successful and error HTTP responses are preserved, never replaced by offline content',async()=>{
    for(const status of [200,401,403,500]){const source=new Response('server-response',{status});const sw=workerSandbox(async()=>source);let pending;sw.events.fetch({request:navigation,respondWith(p){pending=p;}});assert.equal(await pending,source);}
  });
  await test('API, non-GET, cross-origin and assets are never intercepted or queued by the worker',async()=>{
    const sw=workerSandbox(()=>{throw Error('unexpected fetch');});for(const req of [{...navigation,method:'POST'},{...navigation,mode:'cors',url:'https://app.test/api/staff/invoices'},{...navigation,mode:'same-origin',url:'https://app.test/api/auth/me'},{...navigation,url:'https://other.test/'},{...navigation,mode:'no-cors',url:'https://app.test/app-icon-192.png'}])sw.events.fetch({request:req,respondWith(){throw Error('must pass through');}});assert(!/caches\.|indexedDB|addEventListener\(['"]sync/.test(m.SERVICE_WORKER));
  });
  await test('activation only claims pages; updates require an explicit same-origin window message',async()=>{
    const sw=workerSandbox();let pending;sw.events.activate({waitUntil(p){pending=p;}});await pending;assert.equal(sw.claimed,1);assert.equal(sw.skips,0);for(const source of [undefined,{type:'window',url:'https://evil.test/'},{type:'serviceworker',url:'https://app.test/'}])sw.events.message({source,data:'ACTIVATE_UPDATE'});assert.equal(sw.skips,0);sw.events.message({source:{type:'window',url:'https://app.test/admin'},data:'ACTIVATE_UPDATE'});assert.equal(sw.skips,1);
  });
  await test('money formatter groups thousands and preserves Persian/Arabic numeric entry',async()=>{
    const context={};context.window=context;vm.runInNewContext(m.CORE_JS,context);assert.equal(context.money(1234567),'1,234,567');assert.equal(context.moneyFa(1234567),'۱,۲۳۴,۵۶۷');assert.equal(context.money(-12345),'-12,345');assert.equal(context.parseFaNumber('١٢٬٥٠٠'),12500);assert.equal(context.parseFaNumber('۱۲٬۵۰۰'),12500);
  });
  await test('expired customer session returns to customer login, while staff/admin retain personnel login',async()=>{
    for(const path of ['/me','/me/history','/staff','/admin']){
      const timers=[],context={location:{pathname:path,search:'?tab=test'},document:{getElementById(){return null;}},setTimeout(fn){timers.push(fn);},fetch:async()=>new Response(JSON.stringify({ok:false,code:'UNAUTHORIZED'}),{status:401})};context.window=context;vm.runInNewContext(m.CORE_JS,context);await assert.rejects(()=>context.api('/api/auth/me'),/UNAUTHORIZED/);timers.forEach(fn=>fn());assert(context.location.href.startsWith(path.startsWith('/me')?'/me/login?':'/login?'));
    }
  });
  await test('admin mobile menu includes every previously unreachable destination and keeps active state',async()=>{
    const html=m.appShell({title:'مدیر',role:'admin',active:'messages',userName:'آزمون',cafeName:'کافه',body:''});const menu=html.split('<dialog id="mobile-menu"')[1].split('</dialog>')[0];for(const path of ['/admin/fallback','/admin/settings','/admin/staff','/admin/coupons','/admin/reports','/admin/sms','/admin/logs','/admin/system'])assert(menu.includes('href="'+path+'"'));assert(html.includes('id="mobile-menu-open"'));assert(menu.includes('aria-current="page"'));
  });
  await test('staff navigation never reveals ungranted sections; portal/public have install entry points',async()=>{
    const restricted=m.appShell({title:'کارمند',role:'staff',active:'invoice',userName:'آزمون',cafeName:'کافه',permissions:[],body:''});assert(!restricted.includes('href="/staff/history"'));assert(!restricted.includes('href="/staff/shift"'));assert(!restricted.includes('href="/admin/'));for(const html of [restricted,m.publicShell({title:'ورود',cafeName:'کافه',body:''})]){assert(html.includes('rel="manifest"'));assert(html.includes('id="app-install-dialog"'));assert(html.includes('id="main-content"'));}
  });
  await test('weather rejects missing, malformed and impossible readings instead of claiming clear/zero',async()=>{
    const original=globalThis.fetch;try{for(const payload of [{},{weather:[{id:800}]},{weather:[{id:800}],main:{temp:'20'}},{weather:[{id:800}],main:{temp:1000}},{weather:[{id:0}],main:{temp:0}},null]){globalThis.fetch=async()=>new Response(JSON.stringify(payload));const info=await m.fetchWeather({OPENWEATHER_API_KEY:'test-key'},m.DEFAULT_SETTINGS);assert.equal(info.ok,false);}globalThis.fetch=async()=>new Response(JSON.stringify({weather:[{id:800}],main:{temp:0}}));const info=await m.fetchWeather({OPENWEATHER_API_KEY:'test-key'},m.DEFAULT_SETTINGS);assert.equal(info.ok,true);assert.equal(info.temp,0);}finally{globalThis.fetch=original;}
  });
  console.log(`\n${passed}/${passed} PWA, mobile shell and bug regression checks passed.`);
}finally{await rm(dir,{recursive:true,force:true});}
