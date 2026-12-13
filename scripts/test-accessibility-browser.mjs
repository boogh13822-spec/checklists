/** Automated axe WCAG scans using actual Chromium and local equivalent Tailwind.
 * BROWSER_TOOLS_DIR=.cache/browser-tools npm run test:accessibility:browser
 * Optional test tooling: playwright-core@1.65.0 @sparticuz/chromium@153.0.0 tailwindcss@3.4.19 axe-core@4.10.3
 * CDN is fulfilled with locally compiled equivalent Tailwind utilities, fonts are blocked.
 * No live bot, external weather, production data, native installation or real iOS is used.
 */
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {brotliDecompressSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
const tools=createRequire(process.env.BROWSER_TOOLS_DIR?join(resolve(process.env.BROWSER_TOOLS_DIR),'package.json'):import.meta.url);
const {default:chromium}=await import(pathToFileURL(tools.resolve('@sparticuz/chromium')));
const pw=await import(pathToFileURL(tools.resolve('playwright-core')));const playwright=pw.chromium||pw.default.chromium;
const axePath=tools.resolve('axe-core/axe.min.js');
const postcss=tools('postcss'),tailwind=tools('tailwindcss');
const BASE=process.env.BASE_URL||'http://127.0.0.1:8787';assert(['127.0.0.1','localhost'].includes(new URL(BASE).hostname),'Local disposable database only');
const dir=await mkdtemp(join(tmpdir(),'mobile-pwa-'));let browser,passed=0;
async function test(name,fn){await fn();passed++;console.log('✅ '+name);}
async function login(phone,password){const r=await fetch(BASE+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','CF-Connecting-IP':'198.51.100.'+Math.floor(20+Math.random()*200)},body:JSON.stringify({phone,password})});assert(r.ok,'local login '+r.status);return r.headers.get('set-cookie').split(';')[0];}
try{
  const admin=await login(process.env.ADMIN_PHONE||'09120000000',process.env.ADMIN_PASSWORD||'Admin@12345');
  const staff=await login(process.env.STAFF_PHONE||'09120000001',process.env.STAFF_PASSWORD||'Staff@12345');
  const css=(await postcss([tailwind({content:['./src/ui/**/*.ts'],theme:{extend:{colors:{coffee:{950:'#160d08'},cream:'#f6ecdd',gold:'#e8b45a'},opacity:Object.fromEntries(Array.from({length:101},(_,i)=>[i,String(i/100)]))}},corePlugins:{preflight:true}})]).process('@tailwind base;@tailwind components;@tailwind utilities;',{from:undefined})).css;
  const archive=join(dir,'lib.tar');await writeFile(archive,brotliDecompressSync(await readFile(join(dirname(tools.resolve('@sparticuz/chromium')),'../bin/al2023.tar.br'))));execFileSync('tar',['-xf',archive,'-C',dir]);
  browser=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(a=>!['--disable-web-security','--disable-site-isolation-trials','--single-process'].includes(a)),env:{...process.env,LD_LIBRARY_PATH:join(dir,'lib')+':'+(process.env.LD_LIBRARY_PATH||'')},headless:true});
  const errors=[];
  async function contextFor(cookie,width=390){const context=await browser.newContext({viewport:{width,height:844}});if(cookie)await context.addCookies([{name:cookie.split('=')[0],value:cookie.slice(cookie.indexOf('=')+1),url:BASE}]);await context.route('**/*',route=>{const url=route.request().url();if(url.startsWith('https://cdn.tailwindcss.com'))return route.fulfill({contentType:'text/javascript',body:'document.head.appendChild(Object.assign(document.createElement("style"),{textContent:'+JSON.stringify(css)+'}));'});return new URL(url).origin===new URL(BASE).origin?route.continue():route.abort();});context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)));return context;}
  const context=await contextFor(admin,1440),page=await context.newPage();
  const paths=['/','/register','/login','/me/login','/staff','/staff/history','/staff/shift','/admin','/admin/customers','/admin/invoices','/admin/shifts','/admin/staff','/admin/coupons','/admin/reports','/admin/fallback','/admin/sms','/admin/logs','/admin/system','/admin/launch',...['general','points','rewards','cash','templates','automation','integrations','fallback','menu'].map(id=>'/admin/settings#'+id)];
  for(const path of paths)await test('WCAG automatic checks: '+path,async()=>{
    const r=await page.goto(BASE+path);if(r)assert.equal(r.status(),200,path);if(path.includes('/settings#'))await page.waitForFunction(id=>document.getElementById('settings-editor').dataset.settingsSection===id,path.split('#')[1]);await page.waitForLoadState('domcontentloaded');await page.addScriptTag({path:axePath});
    const violations=await page.evaluate(async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}});return r.violations.map(v=>({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)}));});assert.deepEqual(violations,[],path+' '+JSON.stringify(violations));
  });
  console.log(`\n${passed}/${passed} automated accessibility scans passed (Chromium, equivalent local CSS). Not a full WCAG certification or assistive-technology user test.`);
}finally{if(browser)await browser.close();await rm(dir,{recursive:true,force:true});}
