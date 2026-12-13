/** Chromium responsive + real service worker tests against disposable local Worker/D1.
 * BROWSER_TOOLS_DIR=.cache/browser-tools npm run test:mobile:browser
 * Optional test tooling: playwright-core@1.65.0 @sparticuz/chromium@153.0.0 tailwindcss@3.4.19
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
  const publicContext=await contextFor(),adminContext=await contextFor(admin),staffContext=await contextFor(staff);
  const publicPage=await publicContext.newPage(),adminPage=await adminContext.newPage(),staffPage=await staffContext.newPage();
  for(const width of [320,390,768,1280]){
    await test('public, staff and admin screens have no document overflow at '+width+'px with actual Tailwind utilities',async()=>{
      for(const [page,paths] of [[publicPage,['/','/register','/login','/me/login']],[staffPage,['/staff','/staff/history','/staff/shift']],[adminPage,['/admin','/admin/customers','/admin/invoices','/admin/shifts','/admin/settings','/admin/fallback','/admin/reports','/admin/logs','/admin/staff','/admin/system','/admin/launch']]]){
        await page.setViewportSize({width,height:844});for(const path of paths){const response=await page.goto(BASE+path);assert.equal(response.status(),200,path);await page.waitForLoadState('domcontentloaded');const overflow=await page.evaluate(()=>({doc:document.documentElement.scrollWidth,viewport:innerWidth,offenders:[...document.querySelectorAll('body *')].filter(el=>{const r=el.getBoundingClientRect();return r.width&&(r.right>innerWidth+2||r.left < -2)&&!el.closest('.table-wrap')&&getComputedStyle(el).position!=='fixed';}).slice(0,5).map(el=>el.tagName+'#'+el.id+'.'+el.className+' '+Math.round(el.getBoundingClientRect().width))}));assert(overflow.doc<=width+2,path+' '+JSON.stringify(overflow));}
      }
    });
  }
  for(const width of [320,390,768,1280]){
    await test('v17 every settings section is usable without horizontal overflow at '+width+'px',async()=>{
      await adminPage.setViewportSize({width,height:844});await adminPage.goto(BASE+'/admin/settings');const ids=await adminPage.locator('[data-settings-link]').evaluateAll(nodes=>nodes.map(n=>n.dataset.settingsLink));assert.equal(ids.length,9);
      for(const id of ids){if(width<768)await adminPage.locator('#settings-nav-toggle').click();await adminPage.locator('[data-settings-link="'+id+'"]').click();assert(await adminPage.locator('#'+id).isVisible());assert.equal(await adminPage.locator('.settings-panel:visible').count(),1);assert(await adminPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'overflow '+width+' '+id);}
    });
  }
  await test('v17 closed legacy modals stay hidden regardless of stylesheet load order',async()=>{
    for(const [path,modal,open,close] of [['/admin/customers','#add-modal','#open-add','#close-add'],['/admin/staff','#staff-modal','#open-add-staff','#close-staff']]){
      await adminPage.goto(BASE+path);assert(!(await adminPage.locator(modal).isVisible()));await adminPage.locator(open).click();assert(await adminPage.locator(modal).isVisible());await adminPage.locator(close).click();assert(!(await adminPage.locator(modal).isVisible()));
    }
  });
  await adminPage.setViewportSize({width:390,height:844});await adminPage.goto(BASE+'/admin/fallback');
  if(process.env.MOBILE_SCREENSHOTS_DIR)await adminPage.screenshot({path:join(process.env.MOBILE_SCREENSHOTS_DIR,'admin-mobile.png')});
  await test('mobile More reaches every admin section, Escape closes it and focus returns',async()=>{
    const open=adminPage.locator('#mobile-menu-open');await open.click();const menu=adminPage.locator('#mobile-menu');assert(await menu.isVisible());for(const path of ['/admin/settings','/admin/fallback','/admin/staff','/admin/reports','/admin/system'])assert(await menu.locator('a[href="'+path+'"]').isVisible());assert.equal(await menu.locator('[aria-current="page"]').count(),1);await adminPage.keyboard.press('Escape');assert(!await menu.isVisible());assert(await open.evaluate(el=>document.activeElement===el));
  });
  await test('install guide opens from mobile menu without a stacked dialog and closes by keyboard',async()=>{
    await adminPage.locator('#mobile-menu-open').click();await adminPage.locator('#mobile-menu .app-install-open').click();assert(!await adminPage.locator('#mobile-menu').isVisible());assert(await adminPage.locator('#app-install-dialog').isVisible());await adminPage.keyboard.press('Escape');assert(!await adminPage.locator('#app-install-dialog').isVisible());
  });
  await test('confirmation dialog traps focus, supports Escape and fits a short mobile screen',async()=>{
    await adminPage.setViewportSize({width:320,height:480});await adminPage.evaluate(()=>{window.confirmResult='pending';confirmAction({title:'آزمون تأیید',message:'پیام آزمایشی '.repeat(35)}).then(r=>window.confirmResult=r);});assert(await adminPage.locator('.confirm-dialog').isVisible());assert.equal(await adminPage.evaluate(()=>document.activeElement.dataset.act),'cancel');await adminPage.keyboard.press('Tab');assert.equal(await adminPage.evaluate(()=>document.activeElement.dataset.act),'ok');await adminPage.keyboard.press('Tab');assert.equal(await adminPage.evaluate(()=>document.activeElement.dataset.act),'cancel');assert(await adminPage.locator('.confirm-dialog').evaluate(el=>el.scrollWidth<=innerWidth));await adminPage.keyboard.press('Escape');assert.equal(await adminPage.evaluate(()=>window.confirmResult),false);
  });
  await test('failed logout stays on the account page and explains that logout is unconfirmed',async()=>{
    await adminPage.setViewportSize({width:390,height:844});await adminPage.route('**/api/auth/logout',route=>route.abort());await adminPage.evaluate(()=>logout());assert(new URL(adminPage.url()).pathname.startsWith('/admin'));assert((await adminPage.locator('#toast-host').innerText()).includes('خروج تأیید نشد'));await adminPage.unroute('**/api/auth/logout');
  });
  await publicPage.setViewportSize({width:390,height:844});await publicPage.goto(BASE+'/');
  if(process.env.MOBILE_SCREENSHOTS_DIR)await publicPage.screenshot({path:join(process.env.MOBILE_SCREENSHOTS_DIR,'public-mobile.png')});
  await test('browser parses the actual manifest and service worker controls the page',async()=>{
    await publicPage.evaluate(()=>navigator.serviceWorker.ready);await publicPage.waitForFunction(()=>navigator.serviceWorker.controller!==null);const session=await publicContext.newCDPSession(publicPage);const manifest=await session.send('Page.getAppManifest');assert.equal(manifest.errors.length,0,JSON.stringify(manifest.errors));assert.equal(JSON.parse(manifest.data).display,'standalone');
  });
  await test('install prompt accepts explicit interaction only and dismissal leaves the website usable',async()=>{
    await publicPage.locator('.app-install-open').click();await publicPage.evaluate(()=>{window.prompted=0;const event=new Event('beforeinstallprompt',{cancelable:true});event.prompt=async()=>{window.prompted++;};event.userChoice=Promise.resolve({outcome:'dismissed'});window.dispatchEvent(event);});assert.equal(await publicPage.evaluate(()=>window.prompted),0);await publicPage.locator('#app-install-action').click();assert.equal(await publicPage.evaluate(()=>window.prompted),1);assert((await publicPage.locator('#app-install-state').innerText()).includes('لغو'));await publicPage.keyboard.press('Escape');
  });
  await test('iOS install instructions are available without relying on an unsupported install prompt',async()=>{
    const ios=await contextFor();await ios.addInitScript(()=>Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Safari/604.1'}));const page=await ios.newPage();await page.goto(BASE+'/');await page.locator('.app-install-open').click();assert(await page.locator('#app-install-ios').isVisible());assert((await page.locator('#app-install-ios').innerText()).includes('Add to Home Screen'));await ios.close();
  });
  await test('offline navigation is a generic 503; no private cache, invoice replay or background sync exists',async()=>{
    await adminPage.goto(BASE+'/admin');await adminPage.evaluate(()=>navigator.serviceWorker.ready);await adminPage.waitForFunction(()=>navigator.serviceWorker.controller!==null);assert.deepEqual(await adminPage.evaluate(()=>caches.keys()),[]);await adminContext.setOffline(true);const response=await adminPage.goto(BASE+'/admin/customers?private=do-not-echo');assert.equal(response.status(),503);const text=await adminPage.locator('body').innerText();assert(text.includes('اتصال'));assert(!text.includes('do-not-echo'));assert(!text.includes('0912'));await adminContext.setOffline(false);await adminPage.reload();assert.equal(await adminPage.locator('h1').count(),1);assert.deepEqual(await adminPage.evaluate(()=>caches.keys()),[]);
  });
  await test('all responsive/PWA flows have zero uncaught browser exceptions',async()=>assert.deepEqual(errors,[]));
  console.log(`\n${passed}/${passed} mobile/PWA Chromium checks passed; 108 page/section/viewport combinations, local equivalent Tailwind, no live installation.`);
}finally{await browser?.close();await rm(dir,{recursive:true,force:true});}
