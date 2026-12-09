import {icon} from './layout';

export const SETTINGS_SECTIONS = [
  {id:'general',title:'اطلاعات کافه',description:'نام و شهر کافه؛ هویت باشگاه شما',icon:'coffee',keywords:'نام شهر هویت عمومی'},
  {id:'points',title:'امتیاز و سطح‌ها',description:'روش امتیازدهی، سطح مشتریان و پاداش معرفی',icon:'star',keywords:'امتیاز مبلغ فاکتور حضور سطح معرفی'},
  {id:'rewards',title:'هدیه و عضویت',description:'تبدیل امتیاز، ورود مشتری و هدیهٔ تولد',icon:'gift',keywords:'باشگاه مشتری تولد تخفیف کوپن ورود کد'},
  {id:'cash',title:'صندوق و شیفت',description:'شرایط بازبودن صندوق برای ثبت فاکتور نقدی',icon:'wallet',keywords:'صندوق شیفت نقد حساب'},
  {id:'templates',title:'متن پیام‌ها',description:'متن و پیش‌نمایش پیام‌های مشتری',icon:'chat',keywords:'قالب پیامک خوش آمد تولد متن'},
  {id:'automation',title:'برنامه‌های خودکار',description:'وضعیت و اجرای کنترل‌شدهٔ کارهای زمان‌بندی‌شده',icon:'refresh',keywords:'جاب کرون cron خودکار کمپین'},
  {id:'integrations',title:'اتصال سرویس‌ها',description:'پنل پیامک و آب‌وهوا؛ کلیدها و بررسی اتصال',icon:'key',keywords:'sms sms.ir api کلید پیامک آب هوا'},
  {id:'fallback',title:'تلگرام و بله',description:'مقصد پیام‌ها، اولویت‌ها و کارهای ارسال دستی؛ ذخیرهٔ جداگانه',icon:'chat',keywords:'ادمین بات ربات ارسال جایگزین پیام صف مقصد'},
  {id:'menu',title:'منوی کافه',description:'محصول‌ها، دسته‌بندی و قیمت‌های ثبت فاکتور',icon:'receipt',keywords:'منو کالا محصول قیمت دسته'},
] as const;

export const settingsNavigation = `<nav id="settings-navigation" class="settings-navigation" aria-label="بخش‌های تنظیمات">
  <button id="settings-nav-toggle" type="button" class="settings-nav-toggle" aria-expanded="false" aria-controls="settings-nav-content"><span><small>بخش تنظیمات</small><b id="settings-current-label">اطلاعات کافه</b></span><span>تغییر بخش ↓</span></button>
  <div id="settings-nav-content" class="settings-nav-content">
  <div class="settings-nav-heading"><b>دسته‌بندی تنظیمات</b><span>هر بار، یک بخش روشن و ساده</span></div>
  <label class="label" for="settings-section-search">پیداکردن بخش</label>
  <input id="settings-section-search" class="field" type="search" placeholder="مثلاً تولد، امتیاز، منو…" autocomplete="off" aria-controls="settings-section-links" />
  <div id="settings-section-links" class="settings-section-links">${SETTINGS_SECTIONS.map((s,i)=>`<a id="settings-link-${s.id}" data-settings-link="${s.id}" data-settings-keywords="${s.keywords}" href="#${s.id}" title="${s.description}" class="settings-section-link" aria-controls="${s.id}"><span class="settings-section-icon">${icon(s.icon,'w-4 h-4')}</span><span>${s.title}</span><span class="settings-section-number">${String(i+1).replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[+d])}</span></a>`).join('')}</div>
  <p id="settings-search-empty" class="hint" role="status" hidden>بخشی پیدا نشد؛ واژهٔ دیگری امتحان کنید.</p>
  <button id="settings-show-all" type="button" class="btn btn-ghost btn-sm" aria-pressed="false">نمایش همهٔ بخش‌ها</button>
  <p class="hint">جابه‌جایی بین بخش‌ها، تغییرات شما را پاک نمی‌کند.</p>
  </div>
</nav>`;

/** Progressive enhancement: without JavaScript every original section stays visible. */
export const settingsNavigationScripts = String.raw`
(function(){
  var root=document.getElementById('settings-editor'),nav=document.getElementById('settings-navigation');
  if(!root||!nav)return;nav.classList.add('is-collapsed');
  var links=Array.from(nav.querySelectorAll('[data-settings-link]'));
  var panels=links.map(function(link){return document.getElementById(link.dataset.settingsLink);});
  var allButton=document.getElementById('settings-show-all'),search=document.getElementById('settings-section-search');
  var active='general',showAll=false,toggle=document.getElementById('settings-nav-toggle');
  toggle.addEventListener('click',function(){var collapsed=nav.classList.toggle('is-collapsed');toggle.setAttribute('aria-expanded',String(!collapsed));});
  function sectionFromURL(){
    var hash='';try{hash=decodeURIComponent(location.hash.slice(1));}catch{}
    var query=new URLSearchParams(location.search).get('tab');
    if(query==='messages')query='fallback';
    return links.some(function(a){return a.dataset.settingsLink===hash;})?hash:links.some(function(a){return a.dataset.settingsLink===query;})?query:'general';
  }
  function normalized(value){return value.replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\u200e\u200f]/g,' ').replace(/\s+/g,' ').trim().toLowerCase();}
  function filter(){
    var query=normalized(search.value),count=0;
    links.forEach(function(link){var match=!query||normalized(link.textContent+' '+link.dataset.settingsKeywords).includes(query);link.hidden=!match;if(match)count++;});
    document.getElementById('settings-search-empty').hidden=count!==0;
  }
  function choose(id,updateURL,focus){
    if(!links.some(function(link){return link.dataset.settingsLink===id;}))return;
    active=id;
    panels.forEach(function(panel){if(!panel)return;panel.hidden=!showAll&&panel.id!==active;panel.classList.add('settings-panel');});
    links.forEach(function(link){var selected=link.dataset.settingsLink===active;link.classList.toggle('is-active',selected);if(selected)link.setAttribute('aria-current','location');else link.removeAttribute('aria-current');});
    allButton.setAttribute('aria-pressed',String(showAll));allButton.textContent=showAll?'نمایش یک بخش در هر بار':'نمایش همهٔ بخش‌ها';
    root.dataset.settingsSection=active;
    document.getElementById('settings-current-label').textContent=showAll?'همهٔ بخش‌ها':links.find(function(link){return link.dataset.settingsLink===active;}).querySelector('span:nth-child(2)').textContent;
    if(focus){nav.classList.add('is-collapsed');toggle.setAttribute('aria-expanded','false');}
    var separate=active==='fallback'&&!showAll;
    ['save-settings','settings-savebar'].forEach(function(key){var node=document.getElementById(key);if(node)node.hidden=separate;});
    if(updateURL){var url=new URL(location.href);url.hash=id;url.searchParams.delete('tab');try{history.pushState(null,'',url.pathname+url.search+url.hash);}catch{}}
    if(focus){var panel=document.getElementById(active);if(panel){panel.tabIndex=-1;panel.focus({preventScroll:true});panel.scrollIntoView({block:'start',behavior:'auto'});}}
    document.dispatchEvent(new CustomEvent('settings-section-change',{detail:{section:active,all:showAll}}));
  }
  links.forEach(function(link){link.addEventListener('click',function(event){if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;event.preventDefault();choose(link.dataset.settingsLink,true,true);});});
  allButton.addEventListener('click',function(){showAll=!showAll;choose(active,false,false);});
  search.addEventListener('input',filter);
  window.addEventListener('hashchange',function(){choose(sectionFromURL(),false,false);});
  window.addEventListener('popstate',function(){choose(sectionFromURL(),false,false);});
  // Failed native validation must not try to focus a control inside a hidden section.
  root.addEventListener('invalid',function(event){var section=event.target.closest('.settings-panel');if(section)choose(section.id,false,false);},true);
  document.addEventListener('settings-reveal-field',function(event){var field=document.getElementById(event.detail);if(!field)return;var panel=field.closest('.settings-panel');if(panel)choose(panel.id,true,false);for(var p=field.parentElement;p&&p!==root;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;field.focus();field.scrollIntoView({block:'center',behavior:'auto'});});
  choose(sectionFromURL(),false,false);
})();`;
