/**
 * ----------------------------------------------------------------------------
 *  ارسال پیامک + دریافت وضعیت آب‌وهوا
 * ----------------------------------------------------------------------------
 *  ارائه‌دهنده پیش‌فرض «console» است (بدون هزینه؛ پیام‌ها در لاگ Worker و
 *  جدول sms_logs ذخیره می‌شوند).
 *
 *  ارائه‌دهنده‌های واقعی:
 *   - sms.ir   : متد POST https://api.sms.ir/v1/send/bulk با هدر X-API-KEY
 *   - kavenegar: متد GET  https://api.kavenegar.com/v1/{key}/sms/send.json
 *
 *  برای sms.ir علاوه بر کلید API، «شماره خط» (LineNumber) هم لازم است.
 */
import type { AppSettings, Bindings } from '../types';
import { enqueueFallback, enqueueDeliveryAlert, loadFallbackConfig, smsPanelActive } from './fallback';
import { renderTemplate, toPersianDigits, sqliteToMs, normalizePhone } from './utils';

export type SmsType =
  | 'welcome'
  | 'invoice'
  | 'birthday'
  | 'churn'
  | 'weather'
  | 'referral'
  | 'otp'
  | 'redeem'
  | 'admin';

export type SendSmsParams = {
  userId: number | null;
  phone: string;
  message: string;
  type: SmsType;
  /** Absolute deadline for short-lived content (OTP). */
  eventKey?: string;
  adminOnly?: boolean;
  receiptGuard?: {invoiceId:number;owner:string};
  expiresAt?: number;
};

export type SendSmsResult = {
  fallbackIds?: string[];
  deliveryKind?: string;
  status: 'sent' | 'failed' | 'skipped' | 'pending';
  messageId?: string;
  error?: string;
};

const SMS_MAX_LENGTH = 480;

/** پاک‌سازی پیام: حذف کاراکترهای کنترلی و محدودسازی طول */
function sanitizeMessage(message: string, maxLength = SMS_MAX_LENGTH): string {
  return String(message ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

/** Only an allowlisted internal code may be reflected; never echo raw errors/tokens. */
function queueErrorMessage(error: unknown): string {
  return error instanceof Error && error.message === 'MESSAGE_TOO_LONG'
    ? 'متن بیش از ۲۰۰۰ کاراکتر است؛ برای جلوگیری از ارسال ناقص، پیام ارسال نشد.'
    : 'ثبت در صف جایگزین ناموفق بود؛ تنظیمات، کلید و ظرفیت صف را بررسی کنید.';
}

/** ارجاع شکست مسیر اصلی به صف جایگزین و ثبت نتیجه (pending هرگز به معنی تحویل به مشترک نیست). */
async function finalizeSmsResult(
  env: Bindings,
  params: SendSmsParams,
  result: SendSmsResult
): Promise<void> {
  const primaryFailed = result.status === 'failed';
  if (result.status === 'failed' && /^09\d{9}$/.test(normalizePhone(params.phone))) {
    try {
      const ids = await enqueueFallback(env, { ...params, message: sanitizeMessage(params.message, Infinity) }, 'primary_failed');
      if (ids.length) {
        result.status = 'pending';
        result.fallbackIds = ids;
        result.error = 'ارسال اصلی ناموفق؛ در صف ارسال جایگزین برای ادمین قرار گرفت. ' + (result.error ?? '');
      }
    } catch (error) {
      result.error = (result.error ?? '') + ' | FALLBACK_QUEUE_FAILED: ' + queueErrorMessage(error);
    }
  }
  try {
    const log = await env.DB.prepare(
      `INSERT INTO sms_logs (user_id, type, status, message, provider_id, error, fallback_ids, delivery_kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        params.userId,
        params.type,
        result.status,
        params.type === 'otp' ? '[کد ورود محرمانه — ذخیره نمی‌شود]' : sanitizeMessage(params.message),
        result.messageId ?? null,
        result.error ?? null,
        JSON.stringify(result.fallbackIds ?? []),
        result.status === 'pending' ? 'admin_fallback' : result.deliveryKind ?? (result.status === 'failed' ? 'sms_failed' : 'none')
      )
      .run();
    if(primaryFailed && !result.fallbackIds?.length && /^09\d{9}$/.test(normalizePhone(params.phone))) {
      try { await enqueueDeliveryAlert(env,'sms:'+Number(log.meta?.last_row_id ?? 0),'SMS_SEND_FAILED'); } catch { console.error('SMS_ERROR_ALERT_QUEUE_FAILED'); }
    }
  } catch (error) {
    console.error('sms_logs insert failed:', error);
  }
}

/** تبدیل شماره به شکل استاندارد 09xxxxxxxxx (ورودی سرویس‌ها) */
export function normalizeSmsMobile(raw: string): string {
  return normalizePhone(raw);
}

/** پیام خطای قابل‌فهم برای نبود تنظیمات هر ارائه‌دهنده */
function missingConfigMessage(provider: AppSettings['sms_provider']): string {
  if (provider === 'smsir') {
    return 'سرویس sms.ir انتخاب شده اما کلید API یا شماره خط تنظیم نشده است.';
  }
  if (provider === 'kavenegar') {
    return 'سرویس کاوه‌نگار انتخاب شده اما کلید API تنظیم نشده است.';
  }
  return 'ارائه‌دهنده پیامک تنظیم نشده است.';
}

/** ارسال از طریق سامانه sms.ir (REST v1 — متد ارسال گروهی) */
async function sendViaSmsIr(
  apiKey: string,
  sender: string,
  mobile: string,
  message: string
): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }> {
  const lineNumber = Number(String(sender).replace(/\D/g, ''));

  if (!Number.isFinite(lineNumber) || lineNumber <= 0) {
    return {
      ok: false,
      error: 'شماره خط فرستنده (LineNumber) در sms.ir تنظیم نشده است.',
    };
  }

  let response: Response;
  try {
    response = await fetch('https://api.sms.ir/v1/send/bulk', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-API-KEY': apiKey,
      },
      body: JSON.stringify({
        lineNumber,
        messageText: message,
        mobiles: [mobile],
        sendDateTime: null,
      }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    return {
      ok: false,
      error: 'SMS_NETWORK_UNKNOWN: ارتباط با sms.ir کامل نشد؛ نتیجه ارسال ممکن است نامعلوم باشد.',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return { ok: false, error: 'کلید API سامانه sms.ir نامعتبر است.' };
  }
  if (!response.ok) {
    return { ok: false, error: `sms.ir پاسخ HTTP ${response.status} داد.` };
  }

  let payload: {
    status?: number;
    message?: string;
    data?: { packId?: string | number; messageIds?: number[]; cost?: number };
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return { ok: false, error: 'پاسخ sms.ir قابل خواندن نبود.' };
  }

  if (payload.status === 1) {
    const id = payload.data?.messageIds?.[0] ?? payload.data?.packId;
    return { ok: true, messageId: id !== undefined && id !== null ? String(id) : undefined };
  }

  return {
    ok: false,
    error: `sms.ir پاسخ ناموفق داد؛ کد ${Number.isInteger(payload.status) ? payload.status : 'نامشخص'}.`,
  };
}

/** ارسال از طریق کاوه‌نگار (متد قدیمی send.json) */
async function sendViaKavenegar(
  apiKey: string,
  sender: string,
  mobile: string,
  message: string
): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }> {
  const url = new URL(`https://api.kavenegar.com/v1/${encodeURIComponent(apiKey)}/sms/send.json`);
  url.searchParams.set('receptor', mobile);
  if (sender) url.searchParams.set('sender', sender);
  url.searchParams.set('message', message);

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return {
      ok: false,
      error: 'SMS_NETWORK_UNKNOWN: ارتباط با سرویس کامل نشد؛ نتیجه ارسال ممکن است نامعلوم باشد.',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return { ok: false, error: 'کلید API کاوه‌نگار نامعتبر است.' };
  }
  if (!response.ok) {
    return { ok: false, error: `کاوه‌نگار پاسخ HTTP ${response.status} داد.` };
  }

  let payload: {
    return?: { status?: number; message?: string };
    entries?: Array<{ messageid?: number; status?: number; statustext?: string }>;
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    return { ok: false, error: 'پاسخ کاوه‌نگار قابل خواندن نبود.' };
  }

  const entry = payload.entries?.[0];
  const apiStatus = payload.return?.status ?? entry?.status ?? 0;
  if (apiStatus === 200) {
    return {
      ok: true,
      messageId: entry?.messageid ? String(entry.messageid) : undefined,
    };
  }

  return {
    ok: false,
    error: `سرویس پاسخ ناموفق داد؛ کد ${Number.isInteger(apiStatus) ? apiStatus : 'نامشخص'}.`,
  };
}

/** ارسال پیامک از طریق ارائه‌دهنده پیکربندی‌شده */
export async function sendSms(
  env: Bindings,
  settings: AppSettings,
  params: SendSmsParams
): Promise<SendSmsResult> {
  if(params.type==='weather'||params.type==='churn')return {status:'skipped',error:'AUTOMATION_DISABLED'};
  const message = sanitizeMessage(params.message);
  if (!message) {
    const result: SendSmsResult = { status: 'skipped', error: 'متن پیامک خالی است' };
    await finalizeSmsResult(env, params, result);
    return result;
  }

  const provider = settings.sms_provider;
  const mobile = normalizeSmsMobile(params.phone);
  if (!/^09\d{9}$/.test(mobile)) {
    const result: SendSmsResult = { status: 'failed', error: 'شماره موبایل گیرنده نامعتبر است.' };
    await finalizeSmsResult(env, params, result);
    return result;
  }

  // Explicit admin-first mode never calls sms.ir, even with valid paid SMS credentials.
  const delivery=await loadFallbackConfig(env);
  if(params.adminOnly && delivery.deliveryMode!=='admin')return {status:'skipped',error:'ADMIN_MODE_CHANGED'};
  if(delivery.deliveryMode==='admin'){
    try {
      const ids=await enqueueFallback(env,{...params,phone:mobile,message:sanitizeMessage(params.message,Infinity)},params.type==='admin'?'manual':'admin_handoff');
      if(!ids.length)throw Error('NO_DESTINATION');
      const result:SendSmsResult={status:'pending',fallbackIds:ids,deliveryKind:'admin_handoff',error:'آمادهٔ تحویل به ادمین؛ ارسال نهایی به مشتری دستی است.'};
      await finalizeSmsResult(env,params,result);return result;
    }catch{
      const result:SendSmsResult={status:'skipped',error:'ADMIN_QUEUE_UNAVAILABLE: پیام به مشتری ارسال نشد؛ اتصال مقصد، کلید و ظرفیت صف را بررسی کنید.'};
      await finalizeSmsResult(env,params,result);return result;
    }
  }

  if (!smsPanelActive(env, settings)) {
    try {
      const ids = await enqueueFallback(env, { ...params, phone: mobile, message: sanitizeMessage(params.message, Infinity) }, 'inactive');
      if (ids.length) {
        const result: SendSmsResult = { status: 'pending', fallbackIds: ids, error: 'در صف ارسال جایگزین برای ادمین؛ هنوز به مشترک ارسال نشده است.' };
        await finalizeSmsResult(env, params, result);
        return result;
      }
    } catch (error) {
      const result: SendSmsResult = { status: 'skipped', error: 'FALLBACK_QUEUE_FAILED: ' + queueErrorMessage(error) };
      await finalizeSmsResult(env, params, result);
      return result;
    }
    if (settings.sms_enabled === 0) {
      const result: SendSmsResult = { status: 'skipped', error: 'پنل پیامکی و مسیر جایگزین غیرفعال هستند.' };
      await finalizeSmsResult(env, params, result);
      return result;
    }
  }

  // حالت نمایشی/توسعه: پیام فقط در لاگ ثبت می‌شود
  if (provider === 'console') {
    console.log(`[SMS:console] to=${mobile} type=${params.type} :: ${params.type === 'otp' ? '[REDACTED OTP]' : message}`);
    const result: SendSmsResult = { status: 'sent', deliveryKind:'console' };
    await finalizeSmsResult(env, params, result);
    return result;
  }

  const envKey = provider === 'smsir' ? env.SMSIR_API_KEY : env.KAVENEGAR_API_KEY;
  const apiKey = (envKey || settings.sms_api_key).trim();
  const sender = (env.SMS_SENDER || settings.sms_sender).trim();

  if (!apiKey) {
    const result: SendSmsResult = { status: 'failed', error: missingConfigMessage(provider) };
    await finalizeSmsResult(env, params, result);
    return result;
  }

  let outcome: { ok: true; messageId?: string } | { ok: false; error: string };
  if (provider === 'smsir') {
    if (!sender) {
      const result: SendSmsResult = {
        status: 'failed',
        error: 'شماره خط فرستنده (LineNumber) در sms.ir تنظیم نشده است.',
      };
      await finalizeSmsResult(env, params, result);
      return result;
    }
    outcome = await sendViaSmsIr(apiKey, sender, mobile, message);
  } else {
    outcome = await sendViaKavenegar(apiKey, sender, mobile, message);
  }

  const result: SendSmsResult = outcome.ok
    ? { status: 'sent', messageId: outcome.messageId, deliveryKind:'provider_accepted' }
    : { status: 'failed', error: outcome.error };

  await finalizeSmsResult(env, params, result);
  return result;
}

/**
 * دریافت اعتبار باقی‌مانده حساب sms.ir.
 * فقط برای ارائه‌دهنده sms.ir معنا دارد.
 */
export async function fetchSmsCredit(
  env: Bindings,
  settings: AppSettings
): Promise<{ ok: boolean; credit?: number; error?: string }> {
  const apiKey = (env.SMSIR_API_KEY || settings.sms_api_key).trim();
  if (settings.sms_provider !== 'smsir') {
    return { ok: false, error: 'برای دیدن اعتبار، سرویس پیامک را روی sms.ir بگذارید.' };
  }
  if (!apiKey) {
    return { ok: false, error: 'کلید API سامانه sms.ir تنظیم نشده است.' };
  }

  try {
    const response = await fetch('https://api.sms.ir/v1/credit', {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-API-KEY': apiKey },
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status === 401 || response.status === 403) {
      return { ok: false, error: 'کلید API سامانه sms.ir نامعتبر است.' };
    }
    if (!response.ok) {
      return { ok: false, error: `sms.ir پاسخ HTTP ${response.status} داد.` };
    }

    const payload = (await response.json()) as { status?: number; data?: number; message?: string };
    if (payload.status === 1 && typeof payload.data === 'number') {
      return { ok: true, credit: payload.data };
    }
    return { ok: false, error: 'دریافت اعتبار ناموفق بود.' };
  } catch (error) {
    return {
      ok: false,
      error: 'SMS_NETWORK_UNKNOWN: ارتباط با sms.ir کامل نشد؛ نتیجه ارسال ممکن است نامعلوم باشد.',
    };
  }
}

/** رندر قالب پیامک با متغیرهای داده‌شده */
export function renderSms(
  settings: AppSettings,
  type: keyof AppSettings['sms_templates'],
  vars: Record<string, string | number>
): string {
  const template = settings.sms_templates[type] ?? '';
  return renderTemplate(template, {
    cafe: settings.cafe_name,
    city: settings.cafe_city,
    ...vars,
  });
}

/** جلوگیری از ارسال پیامک تکراری در یک بازه زمانی مشخص */
export async function wasSmsSentRecently(
  env: Bindings,
  userId: number,
  type: SmsType,
  withinHours: number
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT id FROM sms_logs
     WHERE user_id = ? AND type = ? AND status IN ('sent','pending')
       AND sent_at >= datetime('now', ?)
     LIMIT 1`
  )
    .bind(userId, type, `-${Math.max(1, Math.floor(withinHours))} hours`)
    .first<{ id: number }>();
  return !!row;
}

/* ==========================================================================
 *  آب‌وهوا — OpenWeather
 * ========================================================================== */

export type WeatherInfo = {
  ok: boolean;
  city: string;
  temp: number;
  conditionId: number;
  description: string;
  label: string;
  advice: string;
  emoji: string;
  error?: string;
};

type OpenWeatherResponse = {
  weather?: Array<{ id: number; description?: string }>;
  main?: { temp?: number; feels_like?: number };
  name?: string;
  cod?: number | string;
  message?: string;
};

/** دسته‌بندی وضعیت آب‌وهوا بر اساس کدهای OpenWeather */
export function classifyWeather(id: number, temp: number): {
  label: string;
  emoji: string;
  advice: string;
} {
  if (id >= 200 && id < 300) {
    return {
      label: 'رعد و برق',
      emoji: '⛈️',
      advice: 'هوای طوفانی است؛ اگر بیرون می‌آیی حواست باشد، یک قهوه گرم حالت را خوب می‌کند',
    };
  }
  if (id >= 300 && id < 400) {
    return {
      label: 'باران نم‌نم',
      emoji: '🌦️',
      advice: 'چتر یادت نره و یک نوشیدنی گرم مهمان ما باش',
    };
  }
  if (id >= 500 && id < 600) {
    return {
      label: 'بارانی',
      emoji: '🌧️',
      advice: 'چتر یادت نره و یک نوشیدنی گرم مهمان ما باش',
    };
  }
  if (id >= 600 && id < 700) {
    return {
      label: 'برفی',
      emoji: '❄️',
      advice: 'جاده‌ها لیز است؛ با احتیاط بیا و با یک قهوه داغ گرم شو',
    };
  }
  if (id >= 700 && id < 800) {
    return {
      label: 'مه‌آلود',
      emoji: '🌫️',
      advice: 'احتیاط کن، دید کم است؛ یک قهوه داغ همراهت باشد',
    };
  }
  if (id === 800) {
    if (temp >= 32) {
      return {
        label: 'آفتابی و گرم',
        emoji: '☀️',
        advice: 'یک آیس‌کافه خنک منتظرت است',
      };
    }
    if (temp <= 8) {
      return {
        label: 'آفتابی و سرد',
        emoji: '🌤️',
        advice: 'یک قهوه داغ حال دلت را خوب می‌کند',
      };
    }
    return {
      label: 'آفتابی',
      emoji: '☀️',
      advice: 'بهترین فرصت برای یک قهوه در تراس',
    };
  }
  if (id > 800 && id < 900) {
    return {
      label: 'نیمه‌ابری',
      emoji: '⛅',
      advice: 'هوای دلپذیری است؛ یک قهوه کنار پنجره بچسبد',
    };
  }
  if (temp >= 32) {
    return {
      label: 'گرم',
      emoji: '🔥',
      advice: 'یک آیس‌کافه خنک منتظرت است',
    };
  }
  return {
    label: 'معتدل',
    emoji: '🌤️',
    advice: 'روز خوبی برای یک فنجان قهوه است',
  };
}

/** دریافت وضعیت آب‌وهوا؛ در صورت نبود کلید یا خطا مقدار ok=false برمی‌گردد */
export async function fetchWeather(
  env: Bindings,
  settings: AppSettings
): Promise<WeatherInfo> {
  const apiKey = env.OPENWEATHER_API_KEY || settings.weather_api_key;
  const city = settings.cafe_city || 'Tehran';

  if (!apiKey) {
    return {
      ok: false,
      city,
      temp: 0,
      conditionId: 0,
      description: '',
      label: '',
      advice: '',
      emoji: '',
      error: 'کلید API هواشناسی تنظیم نشده است',
    };
  }

  try {
    const url = new URL('https://api.openweathermap.org/data/2.5/weather');
    url.searchParams.set('q', city);
    url.searchParams.set('appid', apiKey);
    url.searchParams.set('units', 'metric');
    url.searchParams.set('lang', 'fa');

    const response = await fetch(url.toString(), {
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return {
        ok: false,
        city,
        temp: 0,
        conditionId: 0,
        description: '',
        label: '',
        advice: '',
        emoji: '',
        error: `OpenWeather HTTP ${response.status}`,
      };
    }

    const payload = (await response.json()) as OpenWeatherResponse;
    const weather = payload.weather?.[0];
    if (!weather || !Number.isInteger(weather.id) || weather.id < 200 || weather.id > 804 || typeof payload.main?.temp !== 'number' || !Number.isFinite(payload.main.temp) || payload.main.temp < -100 || payload.main.temp > 70) {
      throw new Error('پاسخ سرویس هواشناسی معتبر نیست');
    }
    const conditionId = weather.id;
    const temp = Math.round(payload.main.temp);
    const info = classifyWeather(conditionId, temp);

    return {
      ok: true,
      city: payload.name || city,
      temp,
      conditionId,
      description: weather?.description ?? '',
      label: info.label,
      advice: info.advice,
      emoji: info.emoji,
    };
  } catch (error) {
    return {
      ok: false,
      city,
      temp: 0,
      conditionId: 0,
      description: '',
      label: '',
      advice: '',
      emoji: '',
      error: error instanceof Error ? error.message : 'خطای دریافت آب‌وهوا',
    };
  }
}

/** متن آماده‌ی آب‌وهوا برای نمایش در داشبورد */
export function weatherSummary(info: WeatherInfo): string {
  if (!info.ok) return info.error ?? 'نامشخص';
  return `${info.label}، ${toPersianDigits(info.temp)}°C`;
}

/** تاریخ آخرین اجرای یک جاب (برای نمایش در داشبورد) */
export function formatRunDate(value: string | null): string {
  const ms = sqliteToMs(value);
  if (ms === null) return '—';
  return new Date(ms).toISOString();
}
