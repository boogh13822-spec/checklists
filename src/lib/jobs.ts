import {disabledJobResult} from './automation-policy';
/** Birthday is the only scheduled customer campaign. Welcome is registration-driven.
 * Removed weather/churn/monthly exports are harmless compatibility stubs.
 * Maintenance performs bookkeeping only and sends no messages. */
import {loadFallbackConfig} from './fallback';
import {startAdminCampaign} from './campaigns';
import type { AppSettings, Bindings, CouponRow, UserRow } from '../types';
import {
  formatJalali,
  todayISO,
  todayJalali,
  toGregorian,
  toJalali,
  toPersianDigits,
  utcStamp,
} from './utils';
import { renderSms, sendSms } from './sms';
import { createCoupon, recomputeAvgInterval } from './db';
import { getRawSetting, saveSetting } from './settings';
import { pruneRateLimits } from './otp';

/**
 * سقف پیامک هر اجرا.
 * پلن رایگان Workers سقف ۵۰ کوئری D1 و ۵۰ subrequest در هر اجرا دارد.
 * هر پیامک دست‌کم ۱ fetch + ۲ کوئری D1 مصرف می‌کند (ثبت لاگ + به‌روزرسانی کاربر)
 * و جاب تولد یک کوئری هم برای کد تخفیف اضافه می‌کند؛ پس ۶ پیامک (با احتساب کوئری‌های صف Fallback) با حاشیه‌ی امن،
 * هم زیر سقف D1 می‌ماند هم زیر سقف fetch.
 * اگر پلن پولی (Workers Paid) دارید، می‌توانید این عدد را تا ۵۰ بالا ببرید.
 */
const MAX_SMS_PER_RUN = 6;
export type JobResult = {
  job: string;
  ok: boolean;
  sent: number;
  /** Accepted by fallback queue, NOT delivered SMS. */
  queued?: number;
  skipped: number;
  failed: number;
  message: string;
  details?: Record<string, unknown>;
};

/* ==========================================================================
 *  ابزارهای داخلی
 * ========================================================================== */

const JOB_RUN_PREFIX = 'job_last_run:';

/** بررسی این‌که جاب امروز اجرا شده است یا نه */
async function alreadyRanToday(env: Bindings, job: string, todayISO: string): Promise<boolean> {
  const raw = await getRawSetting(env, `${JOB_RUN_PREFIX}${job}`);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { date?: string };
    return parsed.date === todayISO;
  } catch {
    return false;
  }
}

async function markRan(env: Bindings, job: string, dateISO: string): Promise<void> {
  await saveSetting(env, `${JOB_RUN_PREFIX}${job}`, {
    date: dateISO,
    at: new Date().toISOString(),
  });
}

/** خواندن آخرین اجرای جاب‌ها برای نمایش در داشبورد */
export async function getJobRuns(
  env: Bindings
): Promise<Record<string, { date: string; at: string } | null>> {
  const jobs = ['birthday','maintenance'];
  const out: Record<string, { date: string; at: string } | null> = {weather:null,churn:null,monthly:null};
  for (const job of jobs) {
    const raw = await getRawSetting(env, `${JOB_RUN_PREFIX}${job}`);
    if (!raw) {
      out[job] = null;
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as { date?: string; at?: string };
      out[job] = { date: parsed.date ?? '', at: parsed.at ?? '' };
    } catch {
      out[job] = null;
    }
  }
  // Admin campaigns persist progress, not the legacy SMS job_last_run setting.
  const campaigns=await env.DB.prepare("SELECT job,day,updated_at FROM campaign_progress WHERE job='birthday'").all<{job:string;day:string;updated_at:string}>();
  for(const row of campaigns.results??[]){if(row.job in out && (!out[row.job] || row.day>=out[row.job]!.date))out[row.job]={date:row.day,at:row.updated_at.includes('T')?row.updated_at:row.updated_at.replace(' ','T')+'Z'};}
  return out;
}

/* ==========================================================================
 * ۱) پیش‌بینی ریزش
 * ========================================================================== */

export async function runChurnJob(env:Bindings,settings:AppSettings,force=false):Promise<JobResult>{
  return disabledJobResult('churn');
}

/* ==========================================================================
 * ۲) تولد
 * ========================================================================== */

export async function runBirthdayJob(
  env: Bindings,
  settings: AppSettings,
  force = false
): Promise<JobResult> {
  if((await loadFallbackConfig(env)).deliveryMode==='admin')return startAdminCampaign(env,settings,'birthday');
  const dateKey = todayISO();
  if (!force && (await alreadyRanToday(env, 'birthday', dateKey))) {
    return {
      job: 'birthday',
      ok: true,
      sent: 0,
      skipped: 0,
      failed: 0,
      message: 'این جاب امروز قبلاً اجرا شده است.',
    };
  }

  const today = todayJalali();
  const { results } = await env.DB.prepare(
    `SELECT * FROM users
     WHERE role = 'customer' AND is_active = 1 AND sms_opt_in = 1 AND birth_date IS NOT NULL
     LIMIT 5000`
  ).all<UserRow>();

  const birthdays = (results ?? []).filter((user) => {
    const iso = String(user.birth_date ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    const [gy, gm, gd] = iso.split('-').map((n) => parseInt(n, 10));
    const jalali = toJalali(gy, gm, gd);
    return jalali.jm === today.jm && jalali.jd === today.jd;
  });

  let sent = 0;
  let queued = 0;
  let failed = 0;
  let skipped = 0;

  // شروع سال شمسی جاری (برای جلوگیری از صدور کد تکراری)
  const yearStartG = toGregorian(today.jy, 1, 1);
  const yearStart = utcStamp(Date.UTC(yearStartG.gy, yearStartG.gm - 1, yearStartG.gd) - 3.5 * 3_600_000);

  // یک خواندن دسته‌ای به‌جای lookup برای هر مشتری؛ کوپن‌های موجود بودجهٔ ارسال را مصرف نمی‌کنند.
  const { results: knownCoupons } = await env.DB.prepare(
    "SELECT DISTINCT user_id FROM coupons WHERE reason = 'birthday' AND created_at >= ?"
  ).bind(yearStart).all<{ user_id: number }>();
  const alreadyIssued = new Set((knownCoupons ?? []).map(row => row.user_id));
  let attempts = 0;
  for (const user of birthdays) {
    if (alreadyIssued.has(user.id)) { skipped += 1; continue; }
    if (attempts >= MAX_SMS_PER_RUN) break;
    attempts += 1;
    let coupon: CouponRow | null = null;

    coupon = await createCoupon(env.DB, {
      userId: user.id,
      kind: 'percent',
      value: settings.birthday_coupon_percent,
      reason: 'birthday',
      expiresAt: utcStamp(Date.now() + 14 * 86_400_000),
      maxUses: 1,
    });

    if (!coupon) {
      failed += 1;
      continue;
    }

    const result = await sendSms(env, settings, {
      userId: user.id,
      phone: user.phone,
      type: 'birthday',
      message: renderSms(settings, 'birthday', {
        name: user.name,
        coupon: coupon.code,
        percent: toPersianDigits(coupon.value),
        expiry: formatJalali(coupon.expires_at),
      }),
    });

    if (result.status === 'sent') sent += 1;
    else if (result.status === 'pending') queued += 1;
    else if (result.status === 'failed') failed += 1;
    else skipped += 1;
  }

  await markRan(env, 'birthday', dateKey);
  console.log(`[job:birthday] found=${birthdays.length} sent=${sent} failed=${failed}`);

  return {
    job: 'birthday',
    ok: true,
    sent,
    queued,
    skipped,
    failed,
    message: `${toPersianDigits(birthdays.length)} تولد امروز؛ ${toPersianDigits(sent)} پیامک و کد تخفیف ارسال شد. مسیر جایگزین: ${toPersianDigits(queued)} در صف (نه تحویل به مشترک).`,
    details: { birthdays: birthdays.length },
  };
}

/* ==========================================================================
 * ۳) آب‌وهوا
 * ========================================================================== */

export async function runWeatherJob(env:Bindings,settings:AppSettings,force=false):Promise<JobResult>{
  return disabledJobResult('weather');
}

/* ==========================================================================
 * ۴) نگهداری
 * ========================================================================== */

export async function runMaintenanceJob(env: Bindings): Promise<JobResult> {
  // هر کاربر ۲ کوئری؛ ۱۴ کاربر برای رزرو بودجهٔ dispatcher در همان invocation.
  // میانگین هر مشتری بعد از هر فاکتور نیز به‌صورت جداگانه به‌روز می‌شود.
  const cursor=Number(await getRawSetting(env,'maintenance_cursor')||0)||0;
  const { results: users } = await env.DB.prepare(`SELECT id FROM users WHERE last_visit_date IS NOT NULL AND id>? ORDER BY id LIMIT 12`).bind(cursor).all<{id:number}>();
  await saveSetting(env,'maintenance_cursor',users?.length===12?users[users.length-1].id:0);

  for (const user of users ?? []) {
    await recomputeAvgInterval(env.DB, user.id);
  }

  const expiredCoupons = await env.DB.prepare(
    `UPDATE coupons SET is_active = 0
     WHERE is_active = 1 AND expires_at IS NOT NULL AND expires_at < datetime('now')`
  ).run();

  const oldLogs = await env.DB.prepare(
    `DELETE FROM sms_logs WHERE sent_at < datetime('now', '-180 days')`
  ).run();

  // کدهای یک‌بارمصرف منقضی و رکوردهای قدیمی محدودسازی نرخ
  const oldOtps = await env.DB.prepare(
    "DELETE FROM otp_codes WHERE created_at < datetime('now', '-2 days')"
  ).run();
  await pruneRateLimits(env.DB);

  await markRan(env, 'maintenance', todayISO());

  return {
    job: 'maintenance',
    ok: true,
    sent: 0,
    skipped: 0,
    failed: 0,
    message: `میانگین ${toPersianDigits(users?.length ?? 0)} مشتری بازمحاسبه شد؛ ${toPersianDigits(
      expiredCoupons.meta?.changes ?? 0
    )} کد منقضی، ${toPersianDigits(oldLogs.meta?.changes ?? 0)} لاگ قدیمی و ${toPersianDigits(
      oldOtps.meta?.changes ?? 0
    )} کد ورود منقضی پاک شد.`,
  };
}

/* ==========================================================================
 * ۵) گزارش ماهانه
 * ========================================================================== */

export async function runMonthlyReport(env:Bindings,settings:AppSettings,force=false):Promise<JobResult>{
  return disabledJobResult('monthly');
}

/* ==========================================================================
 *  اجرای دستی و Cron
 * ========================================================================== */

export type JobName = 'churn' | 'birthday' | 'weather' | 'maintenance' | 'monthly';

export function isJobName(value: string): value is JobName {
  return ['churn', 'birthday', 'weather', 'maintenance', 'monthly'].includes(value);
}

/** اجرای یک جاب با نام (برای دکمه «اجرای دستی» در پنل ادمین) */
export async function runJobByName(
  env: Bindings,
  settings: AppSettings,
  name: JobName,
  force = true
): Promise<JobResult> {
  switch (name) {
    case 'churn':
      return runChurnJob(env, settings, force);
    case 'birthday':
      return runBirthdayJob(env, settings, force);
    case 'weather':
      return runWeatherJob(env, settings, force);
    case 'maintenance':
      return runMaintenanceJob(env);
    case 'monthly':
      return runMonthlyReport(env, settings, force);
  }
}

/** Unknown/retired triggers do not scan users, request weather or generate messages. */
export async function dispatchCron(env:Bindings,settings:AppSettings,cron:string):Promise<JobResult[]>{
  const normalized=cron.trim().replace(/\s+/g,' ');
  if(normalized==='30 4 * * *')return [await runBirthdayJob(env,settings)];
  if(normalized==='0 * * * *')return [await runMaintenanceJob(env)];
  if(normalized==='0 5 * * *')return [disabledJobResult('weather')];
  if(normalized==='30 19 * * *')return [disabledJobResult('churn')];
  if(normalized==='0 20 1 * *')return [disabledJobResult('monthly')];
  return [];
}
