/** Read-only release checks. No network, mutations, bot tests or claims of Cloudflare configuration access. */
import type {Bindings} from '../types';
import {loadAdminSettings} from './settings';
import {loadFallbackConfig,safeFallbackConfig,unseal} from './fallback';
import {validBotToken,validChatId} from './fallback-adapters';
export type LaunchCheck={id:string;state:'pass'|'blocker'|'warning'|'manual';title:string;detail:string;href?:string};
export async function launchChecks(env:Bindings,url:string,knownDefaultHashes:string[]){
  const checks:LaunchCheck[]=[];
  const add=(id:string,state:LaunchCheck['state'],title:string,detail:string,href?:string)=>checks.push({id,state,title,detail,...(href?{href}:{})});
  const {settings}=await loadAdminSettings(env);
  add('https',new URL(url).protocol==='https:'?'pass':'blocker','اتصال امن HTTPS','ورود امن و نصب وب‌اپ روی دامنهٔ اصلی باید با HTTPS آزمایش شوند.');
  add('jwt',typeof env.JWT_SECRET==='string'&&env.JWT_SECRET.length>=32?'pass':'blocker','Secret امضای ورود','JWT_SECRET باید تصادفی و حداقل ۳۲ کاراکتر باشد؛ مقدار کلید نمایش داده نمی‌شود.');
  const defaults=knownDefaultHashes.length?await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE is_active=1 AND (role IN ('admin','staff') OR (staff_role IN ('admin','staff') AND staff_active=1)) AND password_hash IN (${knownDefaultHashes.map(()=>'?').join(',')})`).bind(...knownDefaultHashes).first<{n:number}>():{n:0};
  add('passwords',defaults?.n?'blocker':'pass','رمزهای نمونهٔ شناخته‌شده',defaults?.n?'حداقل یک حساب پرسنلی هنوز هش رمز نمونهٔ عمومی دارد؛ رمز را عوض یا حساب نمونه را حذف دسترسی کنید.':'هش رمز نمونهٔ شناخته‌شده پیدا نشد؛ یکتا و قوی بودن سایر رمزها باید جدا بررسی شود.','/admin/staff');
  add('timezone',!env.TZ_NAME||env.TZ_NAME==='Asia/Tehran'?'pass':'warning','منطقهٔ زمانی','تولد و Cron با تهران هماهنگ‌اند؛ TZ_NAME را Asia/Tehran قرار دهید.');
  let appURL=true;
  if(env.APP_URL){try{const u=new URL(env.APP_URL);appURL=u.protocol==='https:'&&u.origin===new URL(url).origin&&!u.username&&!u.password&&!u.search&&!u.hash&&(u.pathname==='/'||!u.pathname);}catch{appURL=false;}}
  add('app-url',appURL?'pass':'warning','آدرس عمومی برنامه',env.APP_URL?'APP_URL در صورت استفاده باید ریشهٔ HTTPS دامنهٔ واقعی همین سایت باشد.':'APP_URL اختیاری است؛ اگر تنظیم می‌کنید فقط ریشهٔ HTTPS دامنهٔ اصلی را وارد کنید.');
  try{
    const config=await loadFallbackConfig(env),safe=safeFallbackConfig(env,config);
    if(safe.deliveryMode==='admin'){
      add('mode','pass','روش ارسال فعلی','حالت فقط ادمین ذخیره شده؛ ارسال نهایی به مشتری دستی است.','/admin/fallback');
      add('encryption',safe.encryptionKeyConfigured?'pass':'blocker','کلید رمزنگاری صف','FALLBACK_ENCRYPTION_KEY باید Base64 دقیقاً ۳۲ بایت باشد؛ کلید موجود را عوض نکنید.','/admin/fallback');
      let valid=safe.encryptionKeyConfigured&&config.channels.length>0;
      for(const channel of config.channels){let token=channel.channel==='telegram'?env.TELEGRAM_BOT_TOKEN:env.BALE_BOT_TOKEN;if(!token&&channel.token)token=await unseal<string>(env,channel.token,'token:'+channel.channel);if(!validBotToken(token??'')||!validChatId(channel.chatId))valid=false;}
      add('destinations',valid?'pass':'blocker','تنظیم مقصد ادمین',valid?'قالب توکن و مقصد محلی معتبرند؛ دسترسی واقعی و دریافت پیام هنوز اثبات نشده است.':'مقصد، توکن یا کلید رمزنگاری کامل نیست؛ تنظیمات پیام‌های ادمین را بررسی کنید.','/admin/fallback');
    }else add('mode','warning','روش ارسال فعلی','حالت قدیمی SMS فعال است؛ برای گردش دستی درخواستی، حالت فقط ادمین را صریحاً ذخیره کنید. SMS واقعی می‌تواند هزینه داشته باشد.','/admin/fallback');
    const pending=await env.DB.prepare("SELECT id,payload FROM fallback_jobs WHERE status='pending' ORDER BY created_at LIMIT 1").first<{id:string;payload:string}>();
    if(pending){await unseal(env,pending.payload,'job:'+pending.id);add('queue-key','pass','خواندن نمونهٔ صف رمز‌شده','یک پیام منتظر با کلید فعلی باز شد؛ این آزمون تضمین صحت همهٔ پیام‌های تاریخی نیست.');}
    else add('queue-key','manual','خواندن صف رمز‌شده','نمونهٔ پیام منتظر وجود ندارد؛ سازگاری کلید با دادهٔ تاریخی از این بررسی اثبات نمی‌شود.');
  }catch{add('delivery-config','blocker','خواندن تنظیمات رمز‌شده','تنظیمات یا نمونهٔ صف با کلید فعلی قابل خواندن نیست. کلید قبلی و داده‌ها را حفظ کنید؛ کلید تازهٔ تصادفی جایگزین نکنید.','/admin/fallback');}
  const queue=await env.DB.prepare("SELECT SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed FROM fallback_jobs").first<{pending:number|null;failed:number|null}>();
  add('queue',queue?.failed?'warning':'pass','وضعیت خطاهای صف',queue?.failed?'پیام ناموفق/نامطمئن در تاریخچه هست؛ پیش از retry، علت و خطر تکرار را بررسی کنید.':'در صف فعلی پیام با وضعیت failed پیدا نشد؛ این به معنی تحویل به مشتری نیست.','/admin/fallback');
  add('weather',env.OPENWEATHER_API_KEY||settings.weather_api_key?'pass':'warning','آب‌وهوا',env.OPENWEATHER_API_KEY||settings.weather_api_key?'کلید تنظیم شده؛ پاسخ زنده و شهر را از تنظیمات با درخواست خواندنی بررسی کنید.':'کلید OpenWeather تنظیم نشده؛ قابلیت‌های هوا تا تنظیم آن کار نمی‌کنند.','/admin/settings#integrations');
  add('cron','manual','Cronهای واقعی Cloudflare','کد به فهرست Triggerهای حساب Cloudflare دسترسی ندارد. دو عبارت فعال راهنما را در Worker ثبت و اجرای Scheduled را در لاگ کنترل کنید.');
  add('backup','manual','بکاپ و بازیابی','از D1 موجود بکاپ خصوصی و نقطهٔ بازیابی بگیرید؛ بازیابی روی دیتابیس جدا را واقعاً تمرین کنید.','/admin/system');
  add('acceptance','manual','آزمون تحویل پیش از فروش','ورود هر نقش، فاکتور/اصلاح، رضایت، دریافت واقعی بله/تلگرام، تولد امروز، نصب روی دستگاه هدف و خروج موفق را با دادهٔ آزمایشی بررسی کنید.');
  return {checks,blockers:checks.filter(c=>c.state==='blocker').length,manual:checks.filter(c=>c.state==='manual').length,checkedAt:new Date().toISOString()};
}
