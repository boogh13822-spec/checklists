/** Real Chromium + local Worker/D1, with external CDN blocked and messenger HTTP/UI fixtures.
 * Optional tooling: npm install --prefix .cache/browser-tools --no-package-lock playwright-core@1.65.0 @sparticuz/chromium@153.0.0
 * BROWSER_TOOLS_DIR=.cache/browser-tools npm run test:workflow:browser
 * Only runs against localhost. Temporarily changes local points/menu settings, restored in finally.
 * This verifies behavior, NOT Tailwind CDN rendering or live Telegram/Bale receipt.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
const tools=createRequire(process.env.BROWSER_TOOLS_DIR?join(resolve(process.env.BROWSER_TOOLS_DIR),'package.json'):import.meta.url);
const {default:chromium}=await import(pathToFileURL(tools.resolve('@sparticuz/chromium')));
const playwrightModule=await import(pathToFileURL(tools.resolve('playwright-core')));
const playwright=playwrightModule.chromium||playwrightModule.default.chromium;
const BASE=process.env.BASE_URL||'http://127.0.0.1:8787';
assert(['127.0.0.1','localhost'].includes(new URL(BASE).hostname),'Use a disposable local database only.');
const dir=await mkdtemp(join(tmpdir(),'cafe-browser-'));
let browser,original,admin,passed=0,employeeId,employeeCookie,employeePage,adminPage,customerId,customerPhone;
async function test(label,fn){await fn();passed++;console.log('✅ '+label);}
async function request(path,{cookie=admin,method='GET',body}={}){
  const r=await fetch(BASE+path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const data=await r.json();assert(r.ok,JSON.stringify(data));return {data:data.data,cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
try{
  admin=(await request('/api/auth/login',{cookie:'',method:'POST',body:{phone:process.env.ADMIN_PHONE||'09120000000',password:process.env.ADMIN_PASSWORD||'Admin@12345'}})).cookie;
  const staff=(await request('/api/auth/login',{cookie:'',method:'POST',body:{phone:process.env.STAFF_PHONE||'09120000001',password:process.env.STAFF_PASSWORD||'Staff@12345'}})).cookie;
  original=(await request('/api/admin/settings')).data;
  const menu=Array.from({length:1000},(_,i)=>({name:'محصول آزمون '+i,price:1000+i,category:'گروه '+(i%10)}));
  await request('/api/admin/settings',{method:'PUT',body:{points_mode:'invoice',invoice_points:23,require_shift:0,sms_enabled:0,tier_labels:{bronze:'دوست کافه',silver:'همراه',gold:'ویژه',vip:'خانواده'},menu_items:menu}});
  const archive=join(dir,'libraries.tar');await writeFile(archive,brotliDecompressSync(await readFile(join(dirname(tools.resolve('@sparticuz/chromium')),'../bin/al2023.tar.br'))));execFileSync('tar',['-xf',archive,'-C',dir]);
  browser=await playwright.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(a=>!['--disable-web-security','--disable-site-isolation-trials','--single-process'].includes(a)),env:{...process.env,LD_LIBRARY_PATH:join(dir,'lib')+':'+(process.env.LD_LIBRARY_PATH||'')},headless:true});
  const errors=[];
  async function pageFor(cookie, options={}){
    const context=await browser.newContext({viewport:{width:1280,height:900},...options});if(cookie)await context.addCookies([{name:cookie.split('=')[0],value:cookie.slice(cookie.indexOf('=')+1),url:BASE}]);
    await context.route('**/*',r=>new URL(r.request().url()).origin===new URL(BASE).origin?r.continue():r.abort());
    await context.addInitScript(()=>document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent='.hidden{display:none!important}html{scroll-behavior:auto!important}*,*::before,*::after{animation:none!important;transition:none!important}';document.head.appendChild(s);}));
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));return page;
  }
  async function fillLogin(page){await page.locator('#phone').fill(process.env.ADMIN_PHONE||'09120000000');await page.locator('#password').fill(process.env.ADMIN_PASSWORD||'Admin@12345');}
  const password='Local-browser-test@123';
  const uniquePhone=()=> '0912'+String(Math.floor(Math.random()*9000000)+1000000);
  const employeePhone=uniquePhone();
  await test('admin creates staff through real checkbox UI without directory/search/history/shift grants',async()=>{
    adminPage=await pageFor(admin);await adminPage.goto(BASE+'/admin/staff');await adminPage.locator('#open-add-staff').click();
    assert(await adminPage.locator('#s-permissions input[value="customer.create"]').isChecked());assert(!(await adminPage.locator('#s-permissions input[value="customer.list"]').isChecked()));
    await adminPage.locator('#s-name').fill('پرسنل آزمون رابط');await adminPage.locator('#s-phone').fill(employeePhone);await adminPage.locator('#s-password').fill(password);
    for(const key of ['invoice.history','shift.manage'])await adminPage.locator('#s-permissions input[value="'+key+'"]').uncheck();
    const waiting=adminPage.waitForResponse(r=>r.url().endsWith('/api/admin/staff')&&r.request().method()==='POST');await adminPage.locator('#staff-submit').click();const response=await waiting;const result=await response.json();assert.equal(response.status(),201,JSON.stringify(result));employeeId=result.data.id;await adminPage.locator('.modal-backdrop [data-act="ok"]').click();await adminPage.waitForSelector('[data-permissions-id="'+employeeId+'"]');
    employeeCookie=(await request('/api/auth/login',{cookie:'',method:'POST',body:{phone:employeePhone,password}})).cookie;
  });
  await test('restricted staff sees creation/invoicing, but directory controls and forbidden navigation are hidden',async()=>{
    employeePage=await pageFor(employeeCookie);await employeePage.goto(BASE+'/staff');assert(await employeePage.locator('[data-invoice-only]').first().isVisible());assert(await employeePage.locator('#quick-customer').isVisible());assert(!(await employeePage.locator('#customer-list').isVisible()));assert.equal(await employeePage.locator('nav a[href="/staff/history"]').count(),0);assert.equal(await employeePage.locator('a[href="/staff/shift"]').count(),0);
    assert.equal((await employeePage.context().request.get(BASE+'/api/staff/customers')).status(),403);
  });
  await test('inline customer registration retains phone, nickname and unchecked opt-in, without navigating or listing customers',async()=>{
    customerPhone=uniquePhone();await employeePage.locator('#phone-input').fill(customerPhone);await employeePage.locator('#quick-customer summary').click();await employeePage.locator('#quick-name').fill('مشتری سریع مرورگر');await employeePage.locator('#quick-nickname').fill('آشنای همیشگی');assert(!(await employeePage.locator('#quick-sms').isChecked()));
    const created=employeePage.waitForResponse(r=>r.url().endsWith('/api/staff/customers')&&r.request().method()==='POST');await employeePage.locator('#quick-save').click();const response=await created;const result=await response.json();assert.equal(response.status(),201,JSON.stringify(result));customerId=result.data.id;
    await employeePage.waitForFunction(()=>!document.getElementById('customer-card').classList.contains('hidden'));assert((await employeePage.locator('#c-name').innerText()).includes('آشنای همیشگی'));assert.equal(await employeePage.locator('#phone-input').inputValue(),customerPhone);assert.equal(new URL(employeePage.url()).pathname,'/staff');
  });
  await test('same-page invoice submits the selected customer and full-phone proof with exact Persian amount',async()=>{
    await employeePage.locator('#manual-amount').fill('۳۵٬۰۰۰');await employeePage.locator('#manual-amount').blur();const waiting=employeePage.waitForResponse(r=>r.url().endsWith('/api/staff/invoices')&&r.request().method()==='POST');await employeePage.locator('#submit-invoice').click();const response=await waiting;const out=await response.json();assert.equal(response.status(),201,JSON.stringify(out));assert.equal(response.request().postDataJSON().customerPhone,customerPhone);assert.equal(out.data.amount,35000);assert.equal((await request('/api/admin/invoices/'+out.data.invoiceId)).data.user_id,customerId);await employeePage.waitForSelector('#receipt-modal:not(.hidden)');assert((await employeePage.locator('#r-tier').innerText()).includes('دوست کافه'));await employeePage.evaluate(()=>window.print=()=>{window.PRINT_CALLED=true;});await employeePage.locator('#print-receipt').click();assert(await employeePage.evaluate(()=>window.PRINT_CALLED&&!document.body.classList.contains('printing-receipt')));await employeePage.locator('#new-invoice').click();
  });
  await test('editing lookup phone invalidates old customer before an invoice can be sent',async()=>{
    await employeePage.locator('#phone-input').fill(customerPhone);await employeePage.locator('#search-btn').click();await employeePage.waitForSelector('#customer-card:not(.hidden)');await employeePage.locator('#phone-input').fill('123');assert(await employeePage.locator('#customer-card').evaluate(n=>n.classList.contains('hidden')));let invoices=0;const listener=r=>{if(r.method()==='POST'&&r.url().endsWith('/api/staff/invoices'))invoices++;};employeePage.on('request',listener);await employeePage.locator('#submit-invoice').click();assert.equal(invoices,0);employeePage.off('request',listener);
  });
  await test('changing nickname does not invent a birthday for quick-registered customer',async()=>{
    const detail=await pageFor(admin);await detail.goto(BASE+'/admin/customers/'+customerId);assert.equal(await detail.locator('#e-nickname').inputValue(),'آشنای همیشگی');assert(!(await detail.locator('#e-birth-known').isChecked()));assert(await detail.locator('#e-year').isDisabled());await detail.locator('#e-nickname').fill('لقب تازه');const waiting=detail.waitForResponse(r=>r.url().endsWith('/api/admin/customers/'+customerId)&&r.request().method()==='PUT');await detail.locator('#save-btn').click();const response=await waiting;assert.equal(response.status(),200);assert.equal(response.request().postDataJSON().birth_date,'');
  });
  await test('permission editor grants search immediately to existing session without granting directory',async()=>{
    adminPage=await pageFor(admin);await adminPage.goto(BASE+'/admin/staff');
    await adminPage.locator('[data-permissions-id="'+employeeId+'"]').click();await adminPage.locator('#permission-fields input[value="customer.search"]').check();await adminPage.locator('#save-permissions').click();await adminPage.waitForFunction(()=>document.getElementById('permissions-modal').classList.contains('hidden'));
    employeePage=await pageFor(employeeCookie);await employeePage.goto(BASE+'/staff');await employeePage.locator('#phone-input').fill('لقب تازه');await employeePage.locator('#search-btn').click();await employeePage.waitForSelector('#customer-choices button');assert((await employeePage.locator('#customer-choices').innerText()).includes(customerPhone));assert(!(await employeePage.locator('#customer-list').isVisible()));await employeePage.locator('#customer-choices button').first().click();await employeePage.waitForSelector('#customer-card:not(.hidden)');assert((await employeePage.locator('#c-name').innerText()).includes('لقب تازه'));
  });
  await test('an out-of-order older full-phone response cannot replace a newer selected customer',async()=>{
    const phone2=uniquePhone();const second=(await request('/api/admin/customers',{method:'POST',body:{name:'مشتری دوم مرورگر',phone:phone2,sms_opt_in:false}})).data;
    let release;const wait=new Promise(r=>release=r);const path='**/api/staff/customer?phone='+customerPhone;let delivered;
    await employeePage.route(path,async route=>{await wait;await route.fulfill({json:{ok:true,data:{found:true,customer:{id:customerId,name:'پاسخ قدیمی',phone:customerPhone,points:0,tier:'bronze',coupons:[]}}}});});
    const firstRequest=employeePage.waitForRequest(r=>r.url().endsWith('phone='+customerPhone));await employeePage.locator('#phone-input').fill(customerPhone);await employeePage.locator('#search-btn').click();await firstRequest;
    await employeePage.locator('#phone-input').fill(phone2);await employeePage.locator('#search-btn').click();await employeePage.waitForFunction(()=>document.getElementById('c-name').textContent.includes('مشتری دوم'));
    delivered=employeePage.waitForResponse(r=>r.url().endsWith('phone='+customerPhone));release();await delivered;await employeePage.waitForTimeout(100);assert((await employeePage.locator('#c-name').innerText()).includes('مشتری دوم'));await employeePage.unroute(path);
  });
  await test('lost invoice response keeps the exact request across reload and retry returns the same invoice',async()=>{
    await employeePage.locator('#manual-amount').fill('۱۲۰۰۰');await employeePage.locator('#manual-amount').blur();let captured,committedId;
    const invoicePattern='**/api/staff/invoices';await employeePage.route(invoicePattern,async route=>{if(route.request().method()!=='POST')return route.continue();captured=route.request().postDataJSON();const response=await route.fetch();const data=await response.json();assert.equal(response.status(),201,JSON.stringify(data));committedId=data.data.invoiceId;await route.abort('failed');});
    await employeePage.locator('#submit-invoice').click();await employeePage.waitForFunction(()=>document.getElementById('invoice-request-state').textContent.includes('نامعلوم'));assert(await employeePage.locator('#phone-input').isDisabled());assert(await employeePage.locator('#manual-amount').isDisabled());await employeePage.unroute(invoicePattern);await employeePage.reload();await employeePage.waitForFunction(()=>document.getElementById('invoice-request-state').textContent.includes('تعیین‌تکلیف'));assert(await employeePage.locator('#phone-input').isDisabled());
    const waiting=employeePage.waitForResponse(r=>r.url().endsWith('/api/staff/invoices')&&r.request().method()==='POST');await employeePage.locator('#submit-invoice').click();const response=await waiting;const out=await response.json();assert.equal(response.status(),201,JSON.stringify(out));assert.equal(out.data.invoiceId,committedId);assert(out.data.duplicate);assert.deepEqual(response.request().postDataJSON(),captured);await employeePage.waitForSelector('#receipt-modal:not(.hidden)');assert(!(await employeePage.locator('#phone-input').isDisabled()));assert.equal(await employeePage.evaluate(id=>sessionStorage.getItem('cc.invoice.pending:'+id),employeeId),null);await employeePage.locator('#new-invoice').click();
  });
  await test('revoked invoice permission blocks a stale open tab before any write',async()=>{
    await employeePage.locator('#phone-input').fill(customerPhone);await employeePage.locator('#search-btn').click();await employeePage.waitForSelector('#customer-card:not(.hidden)');await employeePage.locator('#manual-amount').fill('1000');await employeePage.locator('#manual-amount').blur();await request('/api/admin/staff/'+employeeId,{method:'PUT',body:{permissions:['customer.create']}});
    const waiting=employeePage.waitForResponse(r=>r.url().endsWith('/api/staff/invoices')&&r.request().method()==='POST');await employeePage.locator('#submit-invoice').click();assert.equal((await waiting).status(),403);await employeePage.reload();assert(!(await employeePage.locator('[data-invoice-only]').first().isVisible()));assert(await employeePage.locator('#quick-customer').isVisible());assert(!(await employeePage.locator('#search-btn').isVisible()));
  });
  await test('admin list add-customer modal continues straight to invoice with phone preselected',async()=>{
    adminPage=await pageFor(admin);await adminPage.goto(BASE+'/admin/customers');await adminPage.locator('#open-add').click();assert(await adminPage.locator('#add-invoice-now').isChecked());assert(!(await adminPage.locator('#add-birth-known').isChecked()));const phone=uniquePhone();await adminPage.locator('#add-name').fill('مشتری فرم مدیر');await adminPage.locator('#add-phone').fill(phone);await adminPage.locator('#add-nickname').fill('مدیرپسند');await adminPage.locator('#add-submit').click();await adminPage.waitForURL(u=>u.pathname==='/staff');await adminPage.waitForSelector('#customer-card:not(.hidden)');assert.equal(await adminPage.locator('#phone-input').inputValue(),phone);assert((await adminPage.locator('#c-name').innerText()).includes('مدیرپسند'));assert.equal(new URL(adminPage.url()).search,'');
  });
  await test('tier label settings have all four editable names and correct personalized threshold labels',async()=>{
    await adminPage.goto(BASE+'/admin/settings');for(const [key,value] of Object.entries({bronze:'دوست کافه',silver:'همراه',gold:'ویژه',vip:'خانواده'}))assert.equal(await adminPage.locator('#tier_label_'+key).inputValue(),value);assert.equal((await adminPage.locator('label[for="tier_gold"]').innerText()).trim(),'ویژه');
  });
  // Messenger UI fixtures below never save credentials or invoke provider HTTP in the Worker.
  const panel=await pageFor(admin);let manualAttempts=[],cfg={enabled:false,notifyEnabled:false,notifyErrors:true,encryptionKeyConfigured:true,channels:[{channel:'telegram',chatId:'123',hasToken:true,tokenSource:'env'},{channel:'bale',chatId:'456',hasToken:true,tokenSource:'env'}]},fixtureItems=[],loseManualResponse=true;
  const text='پیام کامل قابل کپی — '+ 'متن آزمایشی '.repeat(25);
  await panel.route('**/api/admin/fallback**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;let data;
    if(path.endsWith('/forwarded')){fixtureItems.forEach(item=>{item.manual_sent_at='2026-10-21 12:30:00';item.manual_sent_by=1;});data={recorded:true};}
    else if(path.endsWith('/send')){manualAttempts.push(req.postDataJSON());if(loseManualResponse){loseManualResponse=false;return route.abort('failed');}fixtureItems=['telegram','bale'].map((channel,i)=>({id:'manual-fixture-'+i,channel,chat_id:i?'456':'123',type:'manual',reason:'manual',status:'pending',attempts:0,created_at:'2026-10-21 12:00:00',expires_at:Date.now()+86400000,content:{message:text,phone:'',requestedAt:new Date().toISOString()}}));data={ids:fixtureItems.map(j=>j.id),message:'در صف قرار گرفت'};}
    else if(path.endsWith('/history'))data={items:fixtureItems,total:fixtureItems.length,page:1,stats:{pending:fixtureItems.filter(j=>j.status==='pending').length,sent:fixtureItems.filter(j=>j.status==='sent').length,failed:fixtureItems.filter(j=>j.status==='failed').length}};
    else if(req.method()==='PUT'){cfg={...cfg,...req.postDataJSON()};data={saved:true};}else data=cfg;
    await route.fulfill({status:path.endsWith('/send')?202:200,json:{ok:true,data}});
  });
  await test('manual composer requires confirmation, preserves request on network loss and distinguishes queued from sent',async()=>{
    await panel.goto(BASE+'/admin/fallback');await panel.waitForFunction(()=>!document.getElementById('fallback-save').disabled);assert(await panel.locator('#fallback-errors').isChecked());await panel.locator('summary').filter({hasText:'نوشتن و ارسال پیام دستی'}).click();await panel.locator('#fb-manual-text').fill(text);await panel.locator('#fb-manual-send').click();assert.equal(manualAttempts.length,0);await panel.locator('#fb-manual-confirm').check();await panel.locator('#fb-manual-send').click();await panel.waitForFunction(()=>document.getElementById('fb-manual-result').textContent.includes('همان دکمه'));assert(await panel.locator('#fb-manual-text').isDisabled());await panel.locator('#fb-manual-send').click();await panel.waitForFunction(()=>document.getElementById('fb-manual-result').textContent.includes('در صف'));assert.equal(manualAttempts.length,2);assert.deepEqual(manualAttempts[0],manualAttempts[1]);await panel.waitForFunction(()=>!document.getElementById('fb-manual-fields').disabled);assert(!(await panel.locator('#fb-manual-text').isDisabled()));assert.equal(await panel.locator('#fb-manual-text').inputValue(),'');
  });
  await test('manual tracking shows success/failure per messenger and full text copies without truncation',async()=>{
    fixtureItems[0].status='sent';fixtureItems[0].provider_id='98765';fixtureItems[1].status='failed';fixtureItems[1].error='FETCH_FAILED: بررسی خطا';await panel.locator('#fallback-refresh').click();await panel.waitForFunction(()=>document.getElementById('fb-manual-result').textContent.includes('98765'));const result=await panel.locator('#fb-manual-result').textContent();assert(result.includes('تلگرام'));assert(result.includes('بله'));assert(result.includes('ناموفق'));assert(result.includes('FETCH_FAILED'));
    await panel.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>window.COPIED_TEXT=text}}));await panel.locator('[data-copy-message]').first().click();assert.equal(await panel.evaluate(()=>window.COPIED_TEXT),text);
  });
  await test('invoice detail opens with a Jalali timestamp instead of a missing browser formatter error',async()=>{
    const page=await pageFor(admin);await page.goto(BASE+'/admin/invoices');const id=await page.locator('[data-detail-id]').first().getAttribute('data-detail-id');await page.locator('[data-detail-id="'+id+'"]').click();await page.waitForSelector('#detail-modal:not(.hidden)');assert((await page.locator('#detail-body').innerText()).includes('زمان ثبت'));
    const dates=await page.evaluate(()=>[formatJalaliDateTimeClient('2024-03-20 00:00:00'),formatJalaliDateTimeClient('2024-03-20T00:00:00Z'),formatJalaliDateTimeClient('2024-03-20T03:30:00+03:30'),formatJalaliDateTimeClient(null),formatJalaliDateTimeClient('bad')]);assert.equal(dates[0],dates[1]);assert.equal(dates[1],dates[2]);assert(dates[0].includes('۱۴۰۳'));assert(dates[0].includes('۰۳:۳۰'));assert.equal(dates[3],'—');assert.equal(dates[4],'—');await page.close();
  });
  await test('voided invoice details also render the cancellation date safely',async()=>{
    const sale=(await request('/api/staff/invoices',{method:'POST',body:{userId:customerId,customerPhone,amount:12000,clientRequestId:crypto.randomUUID()}})).data;
    await request('/api/admin/invoices/'+sale.invoiceId+'/void',{method:'POST',body:{reason:'آزمون تاریخ جزئیات ابطال',allowClosedShift:true}});
    const page=await pageFor(admin);await page.goto(BASE+'/admin/invoices?status=voided');await page.locator('[data-detail-id="'+sale.invoiceId+'"]').click();await page.waitForSelector('#detail-modal:not(.hidden)');assert((await page.locator('#detail-body').innerText()).includes('آزمون تاریخ جزئیات ابطال'));await page.close();
  });
  let birthdayPhone,birthdayId;
  await test('staff enters optional Jalali birthday during registration and continues to invoice on the same page',async()=>{
    await request('/api/admin/staff/'+employeeId,{method:'PUT',body:{permissions:['customer.create','invoice.create']}});
    const page=await pageFor(employeeCookie);await page.goto(BASE+'/staff');birthdayPhone=uniquePhone();await page.locator('#phone-input').fill(birthdayPhone);await page.locator('#quick-customer summary').click();await page.locator('#quick-name').fill('مشتری تولد و پرسنل');assert(await page.locator('#quick-year').isDisabled());await page.locator('#quick-birth-known').check();await page.locator('#quick-year').selectOption('1370');await page.locator('#quick-month').selectOption('1');await page.locator('#quick-day').selectOption('13');
    const waiting=page.waitForResponse(r=>r.url().endsWith('/api/staff/customers')&&r.request().method()==='POST');await page.locator('#quick-save').click();const response=await waiting;assert.equal(response.status(),201);assert.equal(response.request().postDataJSON().birth_date,'1991-04-02');birthdayId=(await response.json()).data.id;await page.waitForSelector('#customer-card:not(.hidden)');assert.equal(await page.locator('#phone-input').inputValue(),birthdayPhone);assert.equal(new URL(page.url()).pathname,'/staff');await page.close();
    const detail=await pageFor(admin);await detail.goto(BASE+'/admin/customers/'+birthdayId);assert(await detail.locator('#e-birth-known').isChecked());assert.equal(await detail.locator('#e-year').inputValue(),'1370');assert.equal(await detail.locator('#e-month').inputValue(),'1');assert.equal(await detail.locator('#e-day').inputValue(),'13');await detail.close();
  });
  await test('admin can cancel linking an existing customer, then explicitly add personnel while preserving membership',async()=>{
    const page=await pageFor(admin);await page.goto(BASE+'/admin/staff');await page.locator('#open-add-staff').click();await page.locator('#s-name').fill('نام فرم نباید مشتری را عوض کند');await page.locator('#s-phone').fill(birthdayPhone);await page.locator('#s-password').fill(password);
    await page.locator('#staff-submit').click();await page.waitForSelector('.modal-backdrop [data-act="cancel"]');await page.locator('.modal-backdrop [data-act="cancel"]').click();await page.waitForFunction(()=>!document.getElementById('staff-submit').disabled);assert.equal(await page.locator('[data-permissions-id="'+birthdayId+'"]').count(),0);
    await page.locator('#staff-submit').click();await page.locator('.modal-backdrop [data-act="ok"]').click();await page.waitForSelector('.modal-backdrop h3:text("کارمند ایجاد شد")');await page.locator('.modal-backdrop [data-act="ok"]').click();await page.waitForSelector('[data-permissions-id="'+birthdayId+'"]');assert((await page.locator('[data-permissions-id="'+birthdayId+'"]').locator('xpath=ancestor::tr').innerText()).includes('عضو باشگاه'));
    for(const attribute of ['data-permissions-id','data-reset','data-delete'])assert.equal(await page.locator('['+attribute+'="'+birthdayId+'"]').getAttribute('data-name'),'مشتری تولد و پرسنل');
    await page.locator('[data-permissions-id="'+birthdayId+'"]').click();await page.waitForSelector('#permissions-modal:not(.hidden)');await page.locator('#permission-fields input[value="customer.search"]').check();await page.locator('#save-permissions').click();await page.waitForFunction(()=>document.getElementById('permissions-modal').classList.contains('hidden'));await page.close();
    const worker=await pageFor('');await worker.goto(BASE+'/login');await worker.locator('#phone').fill(birthdayPhone);await worker.locator('#password').fill(password);await worker.locator('#login-btn').click();await worker.waitForURL(BASE+'/staff');await worker.waitForLoadState('domcontentloaded');const me=await worker.context().request.get(BASE+'/api/auth/me');const session=(await me.json()).data;assert.equal(session.user.name,'مشتری تولد و پرسنل');assert.equal(session.user.role,'staff');await worker.close();
    const adminView=await pageFor(admin);await adminView.goto(BASE+'/admin/customers/'+birthdayId);assert.equal(await adminView.locator('#e-year').inputValue(),'1370');await adminView.close();
  });
  await test('recommended admin mode saves explicitly and connection settings collapse after saving',async()=>{
    await panel.locator('#fallback-recommend').click();assert.equal(await panel.locator('#fallback-mode').inputValue(),'admin');await panel.locator('#fallback-save').click();await panel.waitForFunction(()=>!document.getElementById('fallback-connection').open);assert.equal(cfg.deliveryMode,'admin');assert((await panel.locator('#fallback-state').innerText()).includes('حالت ادمین فعال است'));
  });
  await test('manual handoff UI copies only customer text and records a human declaration for both channels',async()=>{
    const message='سلام، این متن فقط برای مشتری است ☕';fixtureItems=['telegram','bale'].map((channel,i)=>({id:'handoff-'+i,channel,chat_id:'123',type:'welcome',reason:'admin_handoff',handoff_key:'same-customer-message',status:'sent',attempts:1,created_at:'2026-10-21 12:00:00',expires_at:Date.now()+86400000,content:{phone:'09123334444',message}}));
    await panel.locator('#fallback-refresh').click();await panel.waitForSelector('[data-manual-done]');await panel.locator('[data-copy-message]').first().click();assert.equal(await panel.evaluate(()=>window.COPIED_TEXT),message);await panel.locator('[data-copy-phone]').first().click();assert.equal(await panel.evaluate(()=>window.COPIED_TEXT),'09123334444');
    await panel.locator('[data-manual-done]').first().click();await panel.locator('.modal-backdrop [data-act="ok"]').click();await panel.waitForFunction(()=>document.querySelectorAll('[data-manual-done]').length===0);assert((await panel.locator('#fallback-history').innerText()).includes('اظهار مدیر، نه رسید تحویل'));
  });
  await test('suggested warm templates are drafts only and never save without the main settings action',async()=>{
    const page=await pageFor(admin);await page.goto(BASE+'/admin/settings');let writes=0;page.on('request',r=>{if(r.url().endsWith('/api/admin/settings')&&r.method()==='PUT')writes++;});await page.locator('#templates-suggest').click();await page.locator('.modal-backdrop [data-act="ok"]').click();await page.waitForFunction(()=>document.getElementById('tpl-invoice').value.includes('ممنون که امروز'));assert(!(await page.locator('#tpl-churn').inputValue()).includes('۱۰٪'));assert.equal(writes,0);await page.close();
  });
  await test('receipt recovery UI distinguishes pending preparation from customer delivery and makes one explicit request',async()=>{
    let checks=0;await panel.route('**/api/admin/receipts**',async route=>{var recover=route.request().url().endsWith('/recover');if(recover)checks++;await route.fulfill({json:{ok:true,data:recover?{checked:true}:{counts:[{status:'pending',n:1}],items:[{invoice_id:77,status:'pending',error:'QUEUE_PREPARATION_FAILED'}]}}});});await panel.locator('#fallback-refresh').click();await panel.waitForFunction(()=>document.getElementById('receipt-progress').textContent.includes('۷۷'));await panel.locator('summary').filter({hasText:'رسیدهای خرید در انتظار آماده‌سازی'}).click();assert.equal(checks,0);await panel.locator('#receipt-recover').click();await panel.waitForFunction(()=>!document.getElementById('receipt-recover').disabled);assert.equal(checks,1);assert((await panel.locator('#receipt-progress').innerText()).includes('نیازمند آماده‌سازی'));
  });
  await test('campaign UI reports permanent data defects without exposing or interpreting HTML',async()=>{
    await panel.route('**/api/admin/campaigns',route=>route.fulfill({json:{ok:true,data:{items:[{job:'birthday',status:'done',queued:2,issues:1}],issues:[{user_id:88,code:'INVALID_PHONE'}]}}}));await panel.locator('#fallback-refresh').click();await panel.waitForFunction(()=>document.getElementById('campaign-progress').textContent.includes('INVALID_PHONE'));assert((await panel.locator('#campaign-progress').textContent()).includes('۸۸'));
  });
  await test('leaving admin mode requires cancellation consent; dismissing never saves the mode change',async()=>{
    await panel.locator('#fallback-connection').evaluate(n=>n.open=true);await panel.locator('#fallback-mode').selectOption('sms');panel.once('dialog',dialog=>dialog.dismiss());await panel.locator('#fallback-save').click();await panel.waitForFunction(()=>!document.getElementById('fallback-save').disabled);assert.equal(cfg.deliveryMode,'admin');await panel.locator('#fallback-mode').selectOption('admin');
  });
  await test('committed sale displays a separate durable-message warning without claiming the invoice failed',async()=>{
    const page=await pageFor(admin);await page.route('**/api/staff/invoices',async route=>{const response=await route.fetch(),out=await response.json();out.data.deliveryWarning='خرید ثبت شد؛ پیام ادمین هنوز آماده نشده است.';out.data.receiptStatus='pending';await route.fulfill({response,json:out});});await page.goto(BASE+'/staff?phone='+customerPhone);await page.waitForSelector('#customer-card:not(.hidden)');await page.locator('#manual-amount').fill('۱۲۰۰۰');await page.locator('#manual-amount').blur();await page.locator('#submit-invoice').click();await page.waitForSelector('#receipt-modal:not(.hidden)');assert((await page.locator('#r-points-note').innerText()).includes('خرید ثبت شد؛ پیام ادمین'));await page.close();
  });
  await test('bulk form requires both consents and explicit confirmation, keeps the same request on network loss',async()=>{
    const attempts=[];let lose=true,items=[];
    await panel.route('**/api/admin/broadcasts**',async route=>{const r=route.request();if(r.method()==='GET')return route.fulfill({json:{ok:true,data:{audience:{customers:21,eligible:17},items}}});
      if(r.url().endsWith('/stop')){items[0].status='cancelled';return route.fulfill({json:{ok:true,data:{stopped:true}}});}
      if(r.url().endsWith('/continue'))return route.fulfill({json:{ok:true,data:{checked:true}}});
      attempts.push(r.postDataJSON());if(lose){lose=false;return route.abort('failed');}items=[{id:attempts[0].requestId,status:'running',audience:17,queued:3,skipped:0,created_at:'2026-10-21 12:00:00',expires_at:Date.now()+86400000,delivery:{pending:6}}];return route.fulfill({status:202,json:{ok:true,data:{id:items[0].id,duplicate:true}}});});
    await panel.locator('#bulk-panel').evaluate(n=>n.open=true);await panel.locator('#bulk-refresh').click();await panel.waitForFunction(()=>document.getElementById('bulk-audience').textContent.includes('۱۷'));await panel.locator('#bulk-text').fill('پیام همگانی مرورگر <script>نباید اجرا شود</script> ☕');await panel.locator('#bulk-start').click();assert.equal(attempts.length,0);await panel.locator('#bulk-audience-confirm').check();await panel.locator('#bulk-admin-confirm').check();await panel.locator('#bulk-start').click();assert.equal(attempts.length,0);await panel.locator('.modal-backdrop [data-act="ok"]').click();await panel.waitForFunction(()=>document.getElementById('bulk-result').textContent.includes('همان درخواست محفوظ'));assert(await panel.locator('#bulk-text').isDisabled());await panel.locator('#bulk-start').click();await panel.waitForFunction(()=>!document.getElementById('bulk-fields').disabled);assert.equal(attempts.length,2);assert.deepEqual(attempts[0],attempts[1]);assert.equal(await panel.locator('#bulk-text').inputValue(),'');assert.equal(await panel.evaluate(()=>sessionStorage.getItem('cc-broadcast-pending')),null);assert((await panel.locator('#bulk-list').innerText()).includes('آماده برای ادمین: ۳'));
  });
  await test('bulk status shows separate API counts and stop requires explicit confirmation',async()=>{
    assert((await panel.locator('#bulk-list').innerText()).includes('منتظر: ۶'));await panel.locator('[data-bulk-next]').click();await panel.waitForFunction(()=>!document.querySelector('[data-bulk-next]').disabled);await panel.locator('[data-bulk-stop]').click();await panel.locator('.modal-backdrop [data-act="cancel"]').click();assert.equal(await panel.locator('[data-bulk-stop]').count(),1);await panel.locator('[data-bulk-stop]').click();await panel.locator('.modal-backdrop [data-act="ok"]').click();await panel.waitForFunction(()=>document.getElementById('bulk-list').textContent.includes('لغوشده'));assert.equal(await panel.locator('[data-bulk-next]').count(),0);
  });
  await test('automatic campaign continuation has a dedicated bounded action without starting a fresh campaign',async()=>{
    let calls=0;await panel.route('**/api/admin/campaigns/weather/continue',async route=>{assert.equal(route.request().method(),'POST');calls++;return route.fulfill({json:{ok:true,data:{checked:true}}});});await panel.locator('#campaign-continue').locator('xpath=ancestor::details').evaluate(n=>n.open=true);await panel.locator('#campaign-job').selectOption('weather');await panel.locator('#campaign-continue').click();await panel.waitForFunction(()=>!document.getElementById('campaign-continue').disabled);assert.equal(calls,1);
  });
  await test('tested workflow pages produce no uncaught JavaScript errors',async()=>assert.deepEqual(errors,[]));
  console.log(`\n${passed}/${passed} workflow Chromium checks passed (local real D1 flows; messenger UI fixtures, CDN blocked).`);
}finally{
  if(original&&admin)await request('/api/admin/settings',{method:'PUT',body:original}).catch(e=>console.error('Restore local test settings failed:',e.message));
  if(browser){if(process.exitCode)console.error('browser test failed');await browser.close();}await rm(dir,{recursive:true,force:true});
}
