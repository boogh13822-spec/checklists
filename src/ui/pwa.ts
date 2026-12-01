/** Installable, online-only PWA. No private HTML/API caching, offline writes, or background sync. */
export const APP_MANIFEST = {
  id: '/', name: 'باشگاه مشتریان کافه', short_name: 'باشگاه کافه', lang: 'fa', dir: 'rtl',
  start_url: '/', scope: '/', display: 'standalone', background_color: '#0b0705', theme_color: '#0b0705',
  description: 'باشگاه مشتریان کافه؛ ورود مشتریان، کارکنان و مدیر',
  icons: [
    {src:'/app-icon-192.png?v=13',sizes:'192x192',type:'image/png',purpose:'any'},
    {src:'/app-icon-512.png?v=13',sizes:'512x512',type:'image/png',purpose:'any maskable'},
  ],
};

// Intentionally self-contained: even the offline screen has no CDN, name, phone, account data or URL echo.
export const OFFLINE_HTML = `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0b0705"><title>اتصال برقرار نیست | باشگاه کافه</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0705;color:#f6ecdd;font:16px/2 Tahoma,system-ui;padding:24px}main{max-width:440px;border:1px solid #54402b;border-radius:24px;padding:32px}h1{font-size:22px;color:#e8b45a}p{color:#d6c5af}button,a{font:inherit;display:inline-block;padding:10px 18px;border-radius:12px;border:1px solid #e8b45a;cursor:pointer}button{background:#e8b45a;color:#231509}a{color:#e8b45a;text-decoration:none;margin:8px}button:focus-visible,a:focus-visible{outline:3px solid white;outline-offset:3px}</style><main><h1>برای ادامه، به اینترنت وصل شوید</h1><p>اطلاعات حساب و فاکتورها آفلاین ذخیره نمی‌شوند. این صفحه هیچ عملیاتی را ثبت یا تکرار نمی‌کند.</p><p>اگر هنگام ثبت فاکتور یا ارسال پیام ارتباط قطع شد، بعد از اتصال ابتدا وضعیت همان درخواست را بررسی کنید تا تکراری ثبت نشود.</p><button type="button" onclick="location.reload()">تلاش برای اتصال</button><a href="/">صفحهٔ اصلی</a></main></html>`;

export const SERVICE_WORKER = `
'use strict';
// No CacheStorage / IndexedDB / background sync. Only a generic network-failure navigation screen.
self.addEventListener('activate',function(event){event.waitUntil(self.clients.claim());});
self.addEventListener('message',function(event){
  if(event.source && event.source.type==='window' && new URL(event.source.url).origin===self.location.origin && event.data==='ACTIVATE_UPDATE')self.skipWaiting();
});
self.addEventListener('fetch',function(event){
  if(event.request.method!=='GET'||event.request.mode!=='navigate'||new URL(event.request.url).origin!==self.location.origin)return;
  event.respondWith(fetch(event.request).catch(function(){return new Response(${JSON.stringify(OFFLINE_HTML)},{status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff'}});}));
});
`;

export const INSTALL_BUTTON = '<button type="button" class="btn btn-ghost btn-sm app-install-open" aria-haspopup="dialog" aria-controls="app-install-dialog">نصب برنامه</button>';
export const PWA_CHROME = `
<div id="connection-status" class="connection-status" role="status" aria-live="polite" hidden>اتصال اینترنت قطع است؛ عملیات ثبت نشده را پس از اتصال از وضعیت همان درخواست پیگیری کنید.</div>
<dialog id="app-install-dialog" class="app-dialog" aria-labelledby="app-install-title">
  <div class="dialog-heading"><h2 id="app-install-title">نصب باشگاه کافه</h2><button type="button" class="btn btn-ghost btn-sm" data-close-dialog aria-label="بستن راهنمای نصب">بستن</button></div>
  <p>باشگاه را مثل یک برنامه، از صفحهٔ اصلی گوشی یا پنجرهٔ مستقل لپ‌تاپ باز کنید.</p>
  <p id="app-install-state" role="status">در Chrome یا Edge از منوی مرورگر، «نصب برنامه / Install app» را انتخاب کنید.</p>
  <button id="app-install-action" type="button" class="btn btn-primary" hidden>نصب روی این دستگاه</button>
  <p id="app-install-ios" hidden>در آیفون و آیپد: در Safari دکمهٔ اشتراک‌گذاری (Share) را بزنید، سپس «افزودن به صفحهٔ اصلی / Add to Home Screen» و «افزودن / Add» را انتخاب کنید.</p>
  <p class="hint">نصب اختیاری است و دسترسی جدیدی نمی‌دهد. استفاده از حساب، فاکتور و پیام‌ها به اینترنت نیاز دارد. روی دستگاه مشترک، پس از پایان کار از حساب خارج شوید.</p>
  <button id="app-update-action" type="button" class="btn btn-ghost" hidden>نسخهٔ تازه آماده است؛ بررسی و به‌روزرسانی</button>
</dialog>`;

export const PWA_JS = String.raw`
(function(){
  var panel=document.getElementById('app-install-dialog'), action=document.getElementById('app-install-action');
  var state=document.getElementById('app-install-state'), update=document.getElementById('app-update-action');
  if(!panel)return;
  document.querySelectorAll('.table-wrap').forEach(function(table){if(table.querySelector('table')){table.tabIndex=0;table.setAttribute('role','region');if(!table.getAttribute('aria-label'))table.setAttribute('aria-label','جدول؛ برای دیدن ستون‌های دیگر به چپ و راست پیمایش کنید');}});
  var promptEvent=null, registration=null, reloadForUpdate=false;
  function standalone(){return window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;}
  function refresh(){
    var installed=standalone();
    action.hidden=installed||!promptEvent;
    state.textContent=installed?'برنامه در پنجرهٔ مستقل اجرا شده است.':promptEvent?'این مرورگر امکان نصب مستقیم دارد.':'اگر دکمهٔ نصب نمایش داده نمی‌شود، از منوی Chrome یا Edge گزینهٔ Install app را بررسی کنید. در مرورگرهای دیگر ممکن است فقط افزودن میان‌بر در دسترس باشد.';
    document.querySelectorAll('.app-install-open').forEach(function(button){button.textContent=installed?'راهنمای برنامه':'نصب برنامه';});
    document.getElementById('app-install-ios').hidden=!(/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1))||installed;
  }
  document.querySelectorAll('.app-install-open').forEach(function(button){button.addEventListener('click',function(){refresh();panel.showModal();});});
  panel.querySelector('[data-close-dialog]').addEventListener('click',function(){panel.close();});
  window.addEventListener('beforeinstallprompt',function(event){event.preventDefault();promptEvent=event;refresh();});
  window.addEventListener('appinstalled',function(){promptEvent=null;refresh();state.textContent='نصب انجام شد؛ برنامه را از فهرست برنامه‌ها یا صفحهٔ اصلی باز کنید.';});
  action.addEventListener('click',async function(){
    var current=promptEvent;if(!current)return;promptEvent=null;action.disabled=true;
    try{await current.prompt();var result=await current.userChoice;state.textContent=result.outcome==='accepted'?'درخواست نصب پذیرفته شد.':'نصب لغو شد؛ همچنان می‌توانید از سایت استفاده کنید.';}
    catch{state.textContent='نصب مستقیم در دسترس نیست؛ از منوی مرورگر اقدام کنید.';}
    finally{action.disabled=false;action.hidden=true;}
  });
  function connection(){document.getElementById('connection-status').hidden=navigator.onLine!==false;}
  window.addEventListener('online',connection);window.addEventListener('offline',connection);connection();refresh();
  if('serviceWorker' in navigator&&window.isSecureContext){
    navigator.serviceWorker.addEventListener('controllerchange',function(){if(reloadForUpdate)window.location.reload();});
    navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).then(function(reg){
      registration=reg;function ready(){if(reg.waiting){update.hidden=false;document.querySelectorAll('.app-install-open').forEach(function(b){b.textContent='به‌روزرسانی برنامه';});}}
      ready();reg.addEventListener('updatefound',function(){var worker=reg.installing;if(worker)worker.addEventListener('statechange',ready);});
    }).catch(function(){state.textContent='فعال‌سازی برنامه انجام نشد؛ سایت همچنان قابل استفاده است. اتصال امن HTTPS و تنظیم مرورگر را بررسی کنید.';});
  }
  update.addEventListener('click',async function(){
    if(!registration||!registration.waiting)return;
    panel.close();
    if(!await confirmAction({title:'به‌روزرسانی برنامه',message:'صفحه دوباره باز می‌شود. ابتدا فاکتور، متن پیام یا تغییرات ذخیره‌نشده را تعیین تکلیف کنید. آماده‌اید؟',confirmText:'بله، به‌روزرسانی شود'})){panel.showModal();return;}
    if(registration.waiting){reloadForUpdate=true;registration.waiting.postMessage('ACTIVATE_UPDATE');}
  });
})();`;
