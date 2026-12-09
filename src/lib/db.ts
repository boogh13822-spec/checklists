import {prepareBirthday} from './birthday';
/**
 * ----------------------------------------------------------------------------
 *  منطق کسب‌وکار: مشتری، فاکتور، امتیاز، سطح، معرف و آمار
 * ----------------------------------------------------------------------------
 */
import type {
  AppSettings,
  Bindings,
  InvoiceItem,
  InvoiceRow,
  UserRow,
  CouponRow,
  Role,
  SmsLogRow,
  PaymentInput,
  PaymentMethod,
} from '../types';
import {
  DEFAULT_TIMEZONE,
  resolveTimeZone,
  todayISO,
  safeJsonParse,
  normalizePhone,
  toPersianDigits,
  toLatinDigits,
  sqliteToMs,
  utcStamp,
  jalaliMonthRangeAt,
  zonedDateStartMs,
  zonedDayRange,
  zonedParts,
  zonedDaySeries,
  formatNumberFa,
  formatJalali,
} from './utils';
import { generateCouponCode } from './crypto';
import { renderSms, sendSms } from './sms';
import { loadFallbackConfig } from './fallback';
import { CHURN_DEFAULT_INTERVAL } from './settings';

/* ==========================================================================
 * ۱) محاسبات امتیاز و سطح
 * ========================================================================== */

/** محاسبه امتیاز بر اساس مبلغ و تنظیمات
 *  مثال: هر ۱۰۰۰ تومان = ۱ امتیاز
 */
export function calculatePoints(amount: number, settings: AppSettings): number {
  const safeAmount = Math.max(0, Math.floor(Number(amount) || 0));
  const unit = Math.max(1, settings.currency_unit);
  const ratio = Math.max(1, settings.points_per_currency);
  return Math.floor(safeAmount / unit) * ratio;
}

/** محاسبه سطح مشتری بر اساس امتیاز */
export function calculateTier(points: number, settings: AppSettings): string {
  const p = Math.max(0, Math.floor(points));
  if (p >= settings.tiers.vip) return 'vip';
  if (p >= settings.tiers.gold) return 'gold';
  if (p >= settings.tiers.silver) return 'silver';
  return 'bronze';
}

export const TIER_LABELS: Record<string, string> = {
  bronze: 'برنزی',
  silver: 'نقره‌ای',
  gold: 'طلایی',
  vip: 'الماسی',
};

export function tierLabel(tier: string, settings?: Pick<AppSettings,'tier_labels'>): string {
  return settings?.tier_labels?.[tier] ?? TIER_LABELS[tier] ?? 'برنزی';
}

/* ==========================================================================
 * ۲) کاربران
 * ========================================================================== */

export async function findUserByPhone(
  db: D1Database,
  phone: string
): Promise<UserRow | null> {
  return db
    .prepare('SELECT * FROM users WHERE phone = ? LIMIT 1')
    .bind(normalizePhone(phone))
    .first<UserRow>();
}

/**
 * یافتن کاربر با شمارهٔ موبایل، حتی اگر شماره در دیتابیس با قالبی متفاوت
 * (‎+98/98/بدون صفر/با فاصله) ذخیره شده باشد.
 * این تابع جلوی خطای رایج «یوزرنیم/پسورد درست است ولی ورود نمی‌شود» را می‌گیرد.
 */
export async function findUserByPhoneLoose(
  db: D1Database,
  rawPhone: string
): Promise<UserRow | null> {
  const normalized = normalizePhone(rawPhone);
  if (!normalized) return null;

  const digits = normalized.replace(/\D/g, '');
  const local = digits.startsWith('0') ? digits : `0${digits}`;
  const withoutZero = local.slice(1);
  const variants = Array.from(
    new Set([
      normalized,
      local,
      `+98${withoutZero}`,
      `98${withoutZero}`,
      `0098${withoutZero}`,
      withoutZero,
    ])
  ).filter((value) => value.length > 0);

  if (variants.length === 0) return null;

  const placeholders = variants.map(() => '?').join(', ');
  const row = await db
    .prepare(
      `SELECT * FROM users
       WHERE phone IN (${placeholders})
          OR REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '+98', '0') IN (?, ?)
       ORDER BY CASE WHEN phone = ? THEN 0 ELSE 1 END
       LIMIT 1`
    )
    .bind(...variants, local, withoutZero, normalized)
    .first<UserRow>();

  return row ?? null;
}

export async function findUserById(db: D1Database, id: number): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').bind(id).first<UserRow>();
}

/** تولید کد معرف یکتا */
export async function generateUniqueReferralCode(db: D1Database): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = generateCouponCode('REF');
    const exists = await db
      .prepare('SELECT id FROM users WHERE referral_code = ? LIMIT 1')
      .bind(code)
      .first<{ id: number }>();
    if (!exists) return code;
  }
  return `REF-${Date.now().toString(36).toUpperCase()}`;
}

/** یافتن معرف از روی کد معرف یا شماره موبایل */
export async function resolveReferrer(
  db: D1Database,
  codeOrPhone: string
): Promise<UserRow | null> {
  const raw = String(codeOrPhone ?? '').trim();
  if (!raw) return null;

  const byCode = await db
    .prepare('SELECT * FROM users WHERE UPPER(referral_code) = UPPER(?) LIMIT 1')
    .bind(raw)
    .first<UserRow>();
  if (byCode) return byCode;

  const normalized = normalizePhone(raw);
  if (/^09\d{9}$/.test(normalized)) {
    const byPhone = await findUserByPhone(db, normalized);
    if (byPhone && byPhone.role === 'customer') return byPhone;
  }
  return null;
}

export type RegisterInput = {
  nickname?: string;
  name: string;
  phone: string;
  birth_date: string | null;
  referral: string | null;
  /** رضایت دریافت پیامک تبلیغاتی (پیش‌فرض ۱) */
  sms_opt_in?: number;
};

export type RegisterResult =
  | { ok: true; user: UserRow; referrerName: string | null; referralCode: string }
  | { ok: false; error: string; code: 'PHONE_EXISTS' | 'INVALID_REFERRAL' | 'DB_ERROR' };

/** ثبت‌نام مشتری جدید */
export async function registerCustomer(
  env: Bindings,
  settings: AppSettings,
  input: RegisterInput
): Promise<RegisterResult> {
  const phone = normalizePhone(input.phone);

  const existing = await findUserByPhone(env.DB, phone);
  if (existing) {
    return { ok: false, error: 'این شماره موبایل قبلاً ثبت شده است.', code: 'PHONE_EXISTS' };
  }

  let referrer: UserRow | null = null;
  if (input.referral && input.referral.trim()) {
    referrer = await resolveReferrer(env.DB, input.referral);
    if (!referrer) {
      return { ok: false, error: 'کد معرف نامعتبر است.', code: 'INVALID_REFERRAL' };
    }
    if (referrer.phone === phone) {
      return { ok: false, error: 'کد معرف نمی‌تواند شماره خودتان باشد.', code: 'INVALID_REFERRAL' };
    }
  }

  const referralCode = await generateUniqueReferralCode(env.DB);

  try {
    const smsOptIn = input.sms_opt_in === 0 ? 0 : 1;
    const result = await env.DB.prepare(
      `INSERT INTO users (name, phone, birth_date, points, tier, referred_by, role, referral_code, sms_opt_in, nickname)
       VALUES (?, ?, ?, 0, 'bronze', ?, 'customer', ?, ?, ?)`
    )
      .bind(
        input.name,
        phone,
        input.birth_date,
        referrer ? referrer.id : null,
        referralCode,
        smsOptIn,
        input.nickname ?? ''
      )
      .run();

    const userId = Number(result.meta?.last_row_id ?? 0);
    const user = await findUserById(env.DB, userId);
    if (!user) {
      return { ok: false, error: 'خطا در ایجاد حساب کاربری.', code: 'DB_ERROR' };
    }

    // پیامک خوش‌آمدگویی — برای کسی که رضایت نداده ارسال نمی‌شود
    if (smsOptIn === 1) {
    try { await sendSms(env, settings, {
      userId: user.id,
      phone: user.phone,
      type: 'welcome',eventKey:'welcome:'+user.id,
      message: renderSms(settings, 'welcome', {
        name: user.name,
        referral_code: user.referral_code ?? referralCode,
        points: 0,
      }),
    }); } catch { console.error('CUSTOMER_WELCOME_FAILED',user.id); }
    }

    try{await prepareBirthday(env,settings,user);}catch{console.error('CUSTOMER_BIRTHDAY_PREPARATION_FAILED',user.id);}

    return {
      ok: true,
      user,
      referrerName: referrer?.name ?? null,
      referralCode: user.referral_code ?? referralCode,
    };
  } catch (error) {
    if (/UNIQUE constraint failed: users.phone/i.test(String(error))) return { ok: false, error: 'این شماره موبایل قبلاً ثبت شده است.', code: 'PHONE_EXISTS' };
    console.error('registerCustomer failed:', error);
    return { ok: false, error: 'خطای پایگاه داده در ثبت‌نام.', code: 'DB_ERROR' };
  }
}

/* ==========================================================================
 * ۳) فاکتور
 * ========================================================================== */

export type InvoiceInput = {
  customerPhone?: string;
  userId: number;
  items: InvoiceItem[];
  amount: number | null;
  couponCode: string | null;
  registeredBy: number;
  /** شناسه یکتای درخواست (برای جلوگیری از ثبت تکراری با دوبار کلیک/تلاش مجدد) */
  clientRequestId?: string | null;
  /** Corrections send the receipt only after the original is successfully voided. */
  deferReceipt?: boolean;
  /** مبالغ پرداختی (نقد/کارت/آنلاین). اگر ارسال نشود، رفتار قبلی حفظ می‌شود. */
  payment?: PaymentInput | null;
  /** شیفت صندوقی که فاکتور به آن تعلق دارد */
  shiftId?: number | null;
  /** اگر این فاکتور اصلاح یک فاکتور قبلی است */
  replacesInvoiceId?: number | null;
  /**
   * تخفیف دستی (فقط برای «اصلاح فاکتور» توسط مدیر).
   * با کد تخفیف هم‌زمان استفاده نمی‌شود و حداکثر تا یک تومان کمتر از جمع اقلام است.
   */
  manualDiscount?: number | null;
};

/** نتیجهٔ اعتبارسنجی پرداخت */
export type ResolvedPayment = {
  method: PaymentMethod;
  cash: number;
  card: number;
  online: number;
  change: number;
  tendered: number;
};

export type PaymentCheck =
  | { ok: true; payment: ResolvedPayment }
  | { ok: false; error: string; code: string };

/**
 * اعتبارسنجی و نرمال‌سازی پرداخت.
 * قاعده‌ها:
 *  - همهٔ مبالغ صحیح و نامنفی
 *  - مجموع پرداخت‌ها باید دست‌کم برابر مبلغ فاکتور باشد (کمتر = پرداخت ناقص)
 *  - باقیمانده فقط از محل پول نقد ممکن است (کارت‌خوان باقیمانده نمی‌دهد)
 *  - هیچ‌وقت پرداخت بیشتر از مبلغ، به‌عنوان فروش ثبت نمی‌شود
 */
export function resolvePayment(amount: number, input?: PaymentInput | null): PaymentCheck {
  const total = Math.max(0, Math.floor(Number(amount) || 0));
  const rawCash = Math.max(0, Math.floor(Number(input?.cash ?? 0) || 0));
  const rawCard = Math.max(0, Math.floor(Number(input?.card ?? 0) || 0));
  const rawOnline = Math.max(0, Math.floor(Number(input?.online ?? 0) || 0));
  const tendered = rawCash + rawCard + rawOnline;

  if (!Number.isFinite(tendered) || tendered > 50_000_000_000) {
    return { ok: false, error: 'مبلغ پرداختی بیش از حد مجاز است.', code: 'INVALID_PAYMENT' };
  }
  if (tendered < total) {
    return {
      ok: false,
      error: `مبلغ پرداختی کمتر از مبلغ فاکتور است؛ ${formatNumberFa(total - tendered)} تومان کم است.`,
      code: 'PAYMENT_SHORT',
    };
  }

  const change = tendered - total;
  if (change > rawCash) {
    return {
      ok: false,
      error: 'باقیمانده نمی‌تواند بیشتر از مبلغ نقد دریافتی باشد.',
      code: 'INVALID_CHANGE',
    };
  }

  const cash = rawCash - change;
  const hasCash = cash > 0;
  const hasCard = rawCard > 0;
  const hasOnline = rawOnline > 0;

  let method: PaymentMethod;
  if (hasCash && (hasCard || hasOnline)) method = 'mixed';
  else if (hasCash) method = 'cash';
  else if (hasCard) method = 'card';
  else if (hasOnline) method = 'online';
  else method = 'cash';

  return { ok: true, payment: { method, cash, card: rawCard, online: rawOnline, change, tendered } };
}

/** برچسب فارسی روش پرداخت */
export const PAYMENT_LABELS: Record<string, string> = {
  cash: 'نقدی',
  card: 'کارت‌خوان',
  online: 'آنلاین',
  mixed: 'ترکیبی',
  unknown: 'ثبت‌نشده',
};

/** خلاصهٔ خوانا از پرداخت یک فاکتور */
export function paymentSummary(row: {
  payment_method?: string | null;
  paid_cash?: number;
  paid_card?: number;
  paid_online?: number;
  change_amount?: number;
  amount: number;
}): string {
  if (!row.payment_method) return PAYMENT_LABELS.unknown;
  if (row.payment_method === 'mixed') {
    const parts: string[] = [];
    if ((row.paid_cash ?? 0) > 0) parts.push(`${formatNumberFa(row.paid_cash ?? 0)} نقد`);
    if ((row.paid_card ?? 0) > 0) parts.push(`${formatNumberFa(row.paid_card ?? 0)} کارت`);
    if ((row.paid_online ?? 0) > 0) parts.push(`${formatNumberFa(row.paid_online ?? 0)} آنلاین`);
    return parts.join(' + ') || PAYMENT_LABELS.mixed;
  }
  return PAYMENT_LABELS[row.payment_method] ?? row.payment_method;
}

export type InvoiceResult =
  | {
      ok: true;
      invoiceId: number;
      subtotal: number;
      discount: number;
      amount: number;
      pointsEarned: number;
      totalPoints: number;
      tier: string;
      tierChanged: boolean;
      customerName: string;
      /** توضیح امتیاز این فاکتور (برای نمایش در پنل پرسنل) */
      pointsNote: string;
      /** آیا این درخواست تکراری بود و همان فاکتور قبلی برگشت داده شد */
      duplicate: boolean;
      receiptStatus?: string;
      deliveryWarning?: string;
      /** روش پرداخت ثبت‌شده */
      paymentMethod: PaymentMethod | null;
      paidCash: number;
      paidCard: number;
      paidOnline: number;
      change: number;
    }
  | { ok: false; error: string; code: string };

/** محاسبه جمع آیتم‌ها */
export function itemsSubtotal(items: InvoiceItem[]): number {
  return (items ?? []).reduce((sum, item) => {
    const qty = Math.max(1, Math.floor(Number(item.qty) || 1));
    const price = Math.max(0, Math.floor(Number(item.price) || 0));
    return sum + qty * price;
  }, 0);
}

/** پاک‌سازی و اعتبارسنجی آیتم‌های فاکتور */
export function normalizeItems(raw: unknown): InvoiceItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 50)
    .map((item) => {
      const obj = (item ?? {}) as Record<string, unknown>;
      const name = String(obj.name ?? '').replace(/[<>]/g, '').trim().slice(0, 60);
      const qty = Math.min(99, Math.max(1, Math.floor(Number(obj.qty) || 1)));
      const price = Math.min(1_000_000_000, Math.max(0, Math.floor(Number(obj.price) || 0)));
      if (!name) return null;
      return { name, qty, price };
    })
    .filter((item): item is InvoiceItem => item !== null);
}

/** کد تخفیف را اعتبارسنجی و مقدار تخفیف را محاسبه می‌کند */
export async function evaluateCoupon(
  db: D1Database,
  code: string,
  userId: number,
  subtotal: number
): Promise<{ ok: true; coupon: CouponRow; discount: number } | { ok: false; error: string }> {
  const clean = String(code ?? '').trim().toUpperCase();
  if (!clean) return { ok: false, error: 'کد تخفیف خالی است.' };

  const coupon = await db
    .prepare('SELECT * FROM coupons WHERE UPPER(code) = ? LIMIT 1')
    .bind(clean)
    .first<CouponRow>();

  if (!coupon) return { ok: false, error: 'کد تخفیف یافت نشد.' };
  if (coupon.is_active !== 1) return { ok: false, error: 'این کد تخفیف غیرفعال شده است.' };
  if (coupon.user_id !== null && coupon.user_id !== userId) {
    return { ok: false, error: 'این کد تخفیف مخصوص مشتری دیگری است.' };
  }
  if (coupon.used_count >= coupon.max_uses) {
    return { ok: false, error: 'این کد تخفیف قبلاً استفاده شده است.' };
  }
  if (coupon.expires_at) {
    const expiresMs = sqliteToMs(coupon.expires_at);
    if (expiresMs !== null && expiresMs < Date.now()) {
      return { ok: false, error: 'اعتبار این کد تخفیف به پایان رسیده است.' };
    }
  }

  const discount =
    coupon.kind === 'percent'
      ? Math.floor((subtotal * Math.min(100, Math.max(0, coupon.value))) / 100)
      : Math.min(subtotal, Math.max(0, coupon.value));

  return { ok: true, coupon, discount };
}

/** آیا مشتری در این روز (تاریخ تهران) امتیاز حضور گرفته است؟ */
export async function hasVisitPointsToday(
  db: D1Database,
  userId: number,
  timeZone: string
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT id FROM invoices
       WHERE user_id = ? AND visit_day = ? AND voided_at IS NULL
       LIMIT 1`
    )
    .bind(userId, todayISO(timeZone))
    .first<{ id: number }>();
  return !!row;
}

/**
 * محاسبه‌ی امتیاز یک فاکتور بر اساس روش امتیازدهی انتخاب‌شده.
 *  - amount: بر اساس مبلغ (هر X تومان = Y امتیاز)
 *  - visit : هر روز که مشتری خرید می‌کند و مبلغ فاکتور از حداقل عبور کند،
 *            یک‌بار امتیاز ثابت می‌گیرد (مثل مهر/استمپ باشگاه‌های حرفه‌ای)
 */
export function calculateInvoicePoints(input: {
  amount: number;
  settings: AppSettings;
  visitAlreadyEarned: boolean;
}):
  | { points: number; note: string; visitDay: boolean }
  | { points: 0; note: string; visitDay: false } {
  const { amount, settings } = input;

  if (settings.points_mode === 'invoice') {
    return { points: amount > 0 ? settings.invoice_points : 0,
      note: `امتیاز ثابت هر فاکتور (${toPersianDigits(settings.invoice_points)} امتیاز؛ مستقل از مبلغ)`, visitDay: false };
  }
  if (settings.points_mode === 'visit') {
    if (amount < settings.visit_min_amount) {
      return {
        points: 0,
        note: `مبلغ فاکتور کمتر از حداقل ${formatNumberFa(settings.visit_min_amount)} تومان است؛ امتیاز روزانه ثبت نشد.`,
        visitDay: false,
      };
    }
    if (input.visitAlreadyEarned) {
      return {
        points: 0,
        note: 'امتیاز حضور امروز قبلاً برای این مشتری ثبت شده است.',
        visitDay: false,
      };
    }
    return {
      points: settings.visit_points,
      note: `امتیاز حضور امروز (${toPersianDigits(settings.visit_points)} امتیاز)`,
      visitDay: true,
    };
  }

  const points = calculatePoints(amount, settings);
  return {
    points,
    note:
      points > 0
        ? `${toPersianDigits(points)} امتیاز بر اساس مبلغ خرید`
        : 'مبلغ خرید برای دریافت امتیاز کافی نبود.',
    visitDay: false,
  };
}

/** Financial success and delivery state must never be conflated. */
function receiptWarning(status:string|undefined):string|undefined{
  if(status==='queued'||status==='held')return undefined;
  if(status==='cancelled')return 'خرید ثبت شد؛ ارسال رسید این مسیر لغو شده است و خودکار دوباره فعال نمی‌شود.';
  if(status==='expired')return 'خرید ثبت شد؛ مهلت آماده‌سازی رسید تمام شده است. در صورت نیاز، مدیر محتوا را برای ارسال دستی بررسی کند.';
  return 'خرید ثبت شد؛ آماده‌سازی پیام ادمین هنوز انجام نشده است. درخواست رسید محفوظ است و دوباره بررسی می‌شود.';
}

/** نتیجه‌ی فاکتور از روی رکورد موجود (برای درخواست‌های تکراری) */
async function invoiceResultFromRow(
  db: D1Database,
  row: InvoiceRow,
  customer: UserRow,
  settings: AppSettings
): Promise<InvoiceResult> {
  const after = await db
    .prepare('SELECT points, tier FROM users WHERE id = ?')
    .bind(customer.id)
    .first<{ points: number; tier: string }>();

  const receipt=await db.prepare('SELECT status FROM invoice_receipts WHERE invoice_id=?').bind(row.id).first<{status:string}>().catch(()=>null);
  return {
    ok: true,
    invoiceId: row.id,
    receiptStatus:receipt?.status,
    deliveryWarning:receipt?receiptWarning(receipt.status):undefined,
    subtotal: row.subtotal,
    discount: row.discount,
    amount: row.amount,
    pointsEarned: row.points_earned,
    totalPoints: after?.points ?? customer.points,
    tier: after?.tier ?? customer.tier,
    tierChanged: false,
    customerName: customer.name,
    pointsNote: 'این فاکتور قبلاً ثبت شده بود؛ از ثبت دوباره جلوگیری شد.',
    duplicate: true,
    paymentMethod: row.payment_method ?? null,
    paidCash: row.paid_cash ?? 0,
    paidCard: row.paid_card ?? 0,
    paidOnline: row.paid_online ?? 0,
    change: row.change_amount ?? 0,
  };
}

/** ثبت فاکتور، محاسبه امتیاز، به‌روزرسانی سطح و پاداش معرف */
export async function recordInvoice(
  env: Bindings,
  settings: AppSettings,
  input: InvoiceInput
): Promise<InvoiceResult> {
  const customer = await findUserById(env.DB, input.userId);
  if (!customer) {
    return { ok: false, error: 'مشتری یافت نشد.', code: 'USER_NOT_FOUND' };
  }
  if (input.customerPhone !== undefined && customer.phone !== normalizePhone(input.customerPhone)) return {ok:false,error:'شمارهٔ کامل با مشتری انتخاب‌شده مطابقت ندارد.',code:'INVALID_USER'};
  if (customer.role !== 'customer') {
    return { ok: false, error: 'فقط برای مشتریان می‌توان فاکتور ثبت کرد.', code: 'INVALID_ROLE' };
  }
  if (customer.is_active !== 1) {
    return {
      ok: false,
      error: 'حساب این مشتری غیرفعال است؛ ابتدا آن را از پنل مدیریت فعال کنید.',
      code: 'INACTIVE_CUSTOMER',
    };
  }

  // درخواست تکراری (دوبار کلیک یا تلاش مجدد شبکه) → همان فاکتور قبلی
  const requestId = (input.clientRequestId ?? '').trim().slice(0, 64) || null;
  if (requestId) {
    const existing = await env.DB.prepare(
      'SELECT * FROM invoices WHERE client_request_id = ? LIMIT 1'
    )
      .bind(requestId)
      .first<InvoiceRow>();
    if (existing) {
      if (existing.user_id !== customer.id || existing.registered_by !== input.registeredBy) return { ok: false, error: 'شناسه درخواست متعلق به مشتری یا ثبت‌کنندهٔ دیگری است.', code: 'REQUEST_ID_CONFLICT' };
      return invoiceResultFromRow(env.DB, existing, customer, settings);
    }
  }

  if (input.items.length > 50 || input.items.some(item =>
    !item || typeof item.name !== 'string' || !String(item.name ?? '').replace(/[<>]/g, '').trim() || String(item.name).length > 60 ||
    !Number.isSafeInteger(Number(item.qty)) || Number(item.qty) < 1 || Number(item.qty) > 99 ||
    !Number.isSafeInteger(Number(item.price)) || Number(item.price) < 0 || Number(item.price) > 1_000_000_000)) {
    return { ok: false, error: 'نام، قیمت یا تعداد آیتم نامعتبر است (تعداد ۱ تا ۹۹).', code: 'INVALID_ITEM' };
  }
  const items = normalizeItems(input.items);
  const subtotal = items.length > 0 ? itemsSubtotal(items) : Math.floor(Number(input.amount) || 0);

  if (!Number.isFinite(subtotal) || subtotal <= 0) {
    return { ok: false, error: 'مبلغ فاکتور باید بزرگ‌تر از صفر باشد.', code: 'INVALID_AMOUNT' };
  }
  if (subtotal > 5_000_000_000) {
    return { ok: false, error: 'مبلغ فاکتور بیش از حد مجاز است.', code: 'INVALID_AMOUNT' };
  }

  // تخفیف
  let discount = 0;
  let couponCode: string | null = null;
  let coupon: CouponRow | null = null;

  if (input.couponCode && input.couponCode.trim()) {
    const couponResult = await evaluateCoupon(env.DB, input.couponCode, customer.id, subtotal);
    if (couponResult.ok === false) {
      return { ok: false, error: couponResult.error, code: 'INVALID_COUPON' };
    }
    coupon = couponResult.coupon;
    discount = Math.min(subtotal, couponResult.discount);
    couponCode = coupon.code;
  }

  // تخفیف دستی: فقط وقتی کد تخفیف استفاده نشده باشد و در محدودهٔ مجاز باشد
  if (!coupon && input.manualDiscount !== undefined && input.manualDiscount !== null) {
    const manual = Math.floor(Number(input.manualDiscount) || 0);
    if (!Number.isFinite(manual) || manual < 0) {
      return { ok: false, error: 'مبلغ تخفیف نامعتبر است.', code: 'INVALID_DISCOUNT' };
    }
    if (manual >= subtotal) {
      return {
        ok: false,
        error: 'تخفیف نمی‌تواند برابر یا بیشتر از جمع اقلام باشد.',
        code: 'INVALID_DISCOUNT',
      };
    }
    discount = manual;
  }

  const amount = subtotal - discount;

  // پرداخت: اگر مبالغ ارسال شده باشد اعتبارسنجی می‌شود؛ در غیر این صورت
  // فاکتور بدون اطلاعات پرداخت ثبت می‌شود (سازگار با نسخه‌های قبلی/API).
  const hasPaymentInput =
    !!input.payment &&
    (input.payment.cash !== undefined || input.payment.card !== undefined || input.payment.online !== undefined);
  let payment: ResolvedPayment | null = null;
  if (hasPaymentInput) {
    const check = resolvePayment(amount, input.payment);
    if (check.ok === false) {
      return { ok: false, error: check.error, code: check.code };
    }
    payment = check.payment;
  }

  const timeZone = resolveTimeZone(env.TZ_NAME);
  const visitAlreadyEarned =
    settings.points_mode === 'visit'
      ? await hasVisitPointsToday(env.DB, customer.id, timeZone)
      : false;

  const calc = calculateInvoicePoints({
    amount,
    settings,
    visitAlreadyEarned,
  });

  let pointsEarned = calc.points;
  let pointsNote = calc.note;
  let visitDay: string | null = calc.visitDay ? todayISO(timeZone) : null;
  const nowISO = new Date().toISOString().slice(0, 19).replace('T', ' ');

  // مقدار «تخمینی»؛ بعد از ثبت، مقدار نهایی را از DB می‌خوانیم
  let newPoints = Math.max(0, customer.points + pointsEarned);
  let newTier = calculateTier(
    Math.max(0, customer.lifetime_points + pointsEarned),
    settings
  );
  let tierChanged = newTier !== customer.tier;

  const adminReceipt=(await loadFallbackConfig(env)).deliveryMode==='admin';
  const referrer=customer.referred_by&&customer.referral_rewarded!==1?await findUserById(env.DB,customer.referred_by):null;
  const reward=Math.max(0,Math.floor(settings.referral_reward_points));
  let rewardResultIndex=-1,rewardApplied=false;
  const buildStatements = (earned: number, day: string | null) => {
    const list = [
      env.DB.prepare(
        `INSERT INTO invoices
           (user_id, amount, items, points_earned, registered_by, discount, coupon_code,
            subtotal, created_at, visit_day, client_request_id,
            payment_method, paid_cash, paid_card, paid_online, change_amount, shift_id, replaces_invoice_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        customer.id,
        amount,
        JSON.stringify(items),
        earned,
        input.registeredBy,
        discount,
        couponCode,
        subtotal,
        nowISO,
        day,
        requestId,
        payment?.method ?? null,
        payment?.cash ?? 0,
        payment?.card ?? 0,
        payment?.online ?? 0,
        payment?.change ?? 0,
        input.shiftId ?? null,
        input.replacesInvoiceId ?? null
      ),
      // افزایش اتمیک امتیاز؛ سطح بر اساس امتیاز «طول عمر» محاسبه می‌شود تا
      // خرج کردن امتیاز باعث افت سطح نشود.
      env.DB.prepare(
        `UPDATE users
         SET points = points + ?,
             lifetime_points = lifetime_points + ?,
             tier = CASE
                      WHEN lifetime_points + ? >= ? THEN 'vip'
                      WHEN lifetime_points + ? >= ? THEN 'gold'
                      WHEN lifetime_points + ? >= ? THEN 'silver'
                      ELSE 'bronze'
                    END,
             last_visit_date = ?,
             first_purchase_at = COALESCE(first_purchase_at, ?)
         WHERE id = ? AND role = 'customer'`
      ).bind(
        earned,
        earned,
        earned,
        settings.tiers.vip,
        earned,
        settings.tiers.gold,
        earned,
        settings.tiers.silver,
        nowISO,
        nowISO,
        customer.id
      ),
    ];

    // The intent cannot be lost between committing the sale and preparing the messenger queue.
    if(adminReceipt)list.splice(1,0,env.DB.prepare("INSERT INTO invoice_receipts(invoice_id,status,expires_at) VALUES(last_insert_rowid(),?,?)")
      .bind(input.deferReceipt?'held':'pending',Date.now()+86400000));
    if(input.replacesInvoiceId)list.unshift(env.DB.prepare(`INSERT INTO operation_assertions(valid) SELECT 0 WHERE
      NOT EXISTS(SELECT 1 FROM invoices WHERE id=? AND voided_at IS NULL) OR
      EXISTS(SELECT 1 FROM invoices WHERE replaces_invoice_id=? AND voided_at IS NULL)`)
      .bind(input.replacesInvoiceId,input.replacesInvoiceId));
    if (coupon) {
      // Revalidate under the same write transaction, not a stale preflight read.
      list.unshift(env.DB.prepare(`INSERT INTO operation_assertions(valid) SELECT 0 WHERE NOT EXISTS
        (SELECT 1 FROM coupons WHERE id=? AND is_active=1 AND used_count<max_uses
          AND (user_id IS NULL OR user_id=?) AND (expires_at IS NULL OR julianday(expires_at)>=julianday('now')))`)
        .bind(coupon.id,customer.id));
      list.push(
        env.DB.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE id = ?').bind(coupon.id)
      );
    }
    rewardResultIndex=-1;
    if(referrer && referrer.role==='customer' && referrer.is_active===1){
      rewardResultIndex=list.length;
      list.push(env.DB.prepare(`UPDATE users SET points=points+?,lifetime_points=lifetime_points+?,
        tier=CASE WHEN lifetime_points+?>=? THEN 'vip' WHEN lifetime_points+?>=? THEN 'gold' WHEN lifetime_points+?>=? THEN 'silver' ELSE 'bronze' END
        WHERE id=? AND role='customer' AND is_active=1 AND EXISTS(SELECT 1 FROM users c WHERE c.id=? AND c.referred_by=users.id AND c.referral_rewarded=0)`)
        .bind(reward,reward,reward,settings.tiers.vip,reward,settings.tiers.gold,reward,settings.tiers.silver,referrer.id,customer.id));
      list.push(env.DB.prepare(`UPDATE users SET referral_rewarded=1 WHERE id=? AND referral_rewarded=0
        AND EXISTS(SELECT 1 FROM users r WHERE r.id=users.referred_by AND r.role='customer' AND r.is_active=1)`).bind(customer.id));
    }
    return list;
  };

  let invoiceId = 0;
  try {
    const results = await env.DB.batch(buildStatements(pointsEarned, visitDay));
    rewardApplied=rewardResultIndex>=0&&Number(results[rewardResultIndex]?.meta?.changes)>0;
    invoiceId = Number(results[(coupon ? 1 : 0)+(input.replacesInvoiceId ? 1 : 0)]?.meta?.last_row_id ?? 0);
  } catch (error) {
    const message = String(error);
    if(input.replacesInvoiceId && message.includes('CHECK constraint failed'))return {ok:false,error:'اصلاح قبلی نیمه‌کاره یا فاکتور اصلی تغییر کرده است؛ بررسی مالی را باز کنید.',code:'CORRECTION_PENDING_REVIEW'};
    if(coupon && message.includes('CHECK constraint failed'))return {ok:false,error:'کد تخفیف هم‌زمان مصرف یا غیرفعال شده است؛ فاکتور ثبت نشد.',code:'COUPON_CONFLICT'};

    // دو درخواست هم‌زمان با یک شناسه → یکی ثبت شده است
    if (requestId && message.includes('client_request_id')) {
      const existing = await env.DB.prepare(
        'SELECT * FROM invoices WHERE client_request_id = ? LIMIT 1'
      )
        .bind(requestId)
        .first<InvoiceRow>();
      if (existing) {
        if (existing.user_id !== customer.id || existing.registered_by !== input.registeredBy) return { ok: false, error: 'شناسه درخواست متعلق به مشتری یا ثبت‌کنندهٔ دیگری است.', code: 'REQUEST_ID_CONFLICT' };
        return invoiceResultFromRow(env.DB, existing, customer, settings);
      }
    }

    // در همین لحظه فاکتور دیگری امتیاز حضور امروز را گرفته است
    if (visitDay && (message.includes('visit_day') || message.includes('ux_invoices_visit_day'))) {
      try {
        const results = await env.DB.batch(buildStatements(0, null));
        rewardApplied=rewardResultIndex>=0&&Number(results[rewardResultIndex]?.meta?.changes)>0;
        invoiceId = Number(results[(coupon ? 1 : 0)+(input.replacesInvoiceId ? 1 : 0)]?.meta?.last_row_id ?? 0);
        pointsEarned = 0;
        pointsNote = 'امتیاز حضور امروز قبلاً برای این مشتری ثبت شده است.';
        visitDay = null;
      } catch (retryError) {
        console.error('recordInvoice retry failed:', retryError);
        return { ok: false, error: 'خطا در ثبت فاکتور.', code: 'DB_ERROR' };
      }
    } else {
      console.error('recordInvoice batch failed:', error);
      return { ok: false, error: 'خطا در ثبت فاکتور.', code: 'DB_ERROR' };
    }
  }

  // خواندن مقدار نهایی امتیاز/سطح از دیتابیس (منبع حقیقت)
  const after = await env.DB.prepare('SELECT points, tier FROM users WHERE id = ?')
    .bind(customer.id)
    .first<{ points: number; tier: string }>().catch(()=>null);
  if (after) {
    newPoints = after.points;
    newTier = after.tier;
    tierChanged = newTier !== customer.tier;
  }

  await recomputeAvgInterval(env.DB,customer.id).catch(()=>console.error('INVOICE_AVERAGE_DEFERRED',invoiceId));
  if(rewardApplied&&reward>0&&referrer){try{await sendSms(env,settings,{userId:referrer.id,phone:referrer.phone,type:'referral',eventKey:'referral:'+customer.id,
    message:renderSms(settings,'welcome',{name:referrer.name,points:reward,referral_code:customer.name})});}catch{console.error('REFERRAL_NOTICE_FAILED',invoiceId);}}
  const receipt=!input.deferReceipt?await sendInvoiceReceipt(env,settings,invoiceId):null;

  return {
    ok: true,
    invoiceId,
    receiptStatus:receipt?.receiptStatus,
    deliveryWarning:adminReceipt&&!input.deferReceipt?receiptWarning(receipt?.receiptStatus):undefined,
    subtotal,
    discount,
    amount,
    pointsEarned,
    totalPoints: newPoints,
    tier: newTier,
    tierChanged,
    customerName: customer.name,
    pointsNote,
    duplicate: false,
    paymentMethod: payment?.method ?? null,
    paidCash: payment?.cash ?? 0,
    paidCard: payment?.card ?? 0,
    paidOnline: payment?.online ?? 0,
    change: payment?.change ?? 0,
  };
}

/** Durable admin-mode receipt intents use a stable event key; recovery NEVER calls an SMS provider. */
export async function sendInvoiceReceipt(env: Bindings, settings: AppSettings, invoiceId: number): Promise<{ pointsEarned: number; totalPoints: number; receiptStatus?: string } | null> {
  let owner:string|undefined;
  try {
    const row=await env.DB.prepare(`SELECT i.amount,i.discount,i.coupon_code,i.points_earned,i.replaces_invoice_id,
      u.id AS user_id,u.name,u.phone,u.points,u.tier FROM invoices i JOIN users u ON u.id=i.user_id
      WHERE i.id=? AND i.voided_at IS NULL`).bind(invoiceId).first<{
        amount:number;discount:number;coupon_code:string|null;points_earned:number;replaces_invoice_id:number|null;
        user_id:number;name:string;phone:string;points:number;tier:string;
      }>();
    const task=await env.DB.prepare('SELECT * FROM invoice_receipts WHERE invoice_id=?').bind(invoiceId)
      .first<{status:string;expires_at:number}>();
    if(!row){if(task)await env.DB.prepare("UPDATE invoice_receipts SET status='cancelled',owner=NULL,error='INVOICE_VOIDED' WHERE invoice_id=? AND status!='queued'").bind(invoiceId).run();return null;}
    const values={pointsEarned:row.points_earned,totalPoints:row.points};
    if(task){
      if(['queued','cancelled','expired'].includes(task.status))return {...values,receiptStatus:task.status};
      // A deferred correction must not escape before its original has been reversed.
      if(row.replaces_invoice_id){const original=await env.DB.prepare('SELECT voided_at FROM invoices WHERE id=?').bind(row.replaces_invoice_id).first<{voided_at:string|null}>();
        if(!original?.voided_at)return {...values,receiptStatus:'held'};}
      owner=crypto.randomUUID();
      const claim=await env.DB.prepare(`UPDATE invoice_receipts SET status='processing',owner=?,until_ms=?,attempts=attempts+1
        WHERE invoice_id=? AND status IN ('pending','held','processing') AND until_ms<=? RETURNING invoice_id`)
        .bind(owner,Date.now()+90000,invoiceId,Date.now()).first();
      if(!claim)return {...values,receiptStatus:'pending'};
      const config=await loadFallbackConfig(env);
      if(config.deliveryMode!=='admin'||task.expires_at<=Date.now()+12000){
        const state=config.deliveryMode!=='admin'?'cancelled':'expired';
        await env.DB.prepare('UPDATE invoice_receipts SET status=?,owner=NULL,error=? WHERE invoice_id=? AND owner=?').bind(state,state.toUpperCase(),invoiceId,owner).run();
        return {...values,receiptStatus:state};
      }
    }
    const result=await sendSms(env,settings,{userId:row.user_id,phone:row.phone,type:'invoice',
      ...(task?{adminOnly:true,eventKey:'invoice-receipt:'+invoiceId,expiresAt:task.expires_at,receiptGuard:{invoiceId,owner:owner!}}:{}),
      message:renderSms(settings,'invoice',{name:row.name,amount:formatNumberFa(row.amount),points:toPersianDigits(row.points_earned),total_points:toPersianDigits(row.points),
        tier:tierLabel(row.tier,settings),discount:formatNumberFa(row.discount),code:row.coupon_code??''})});
    if(task){
      const queued=result.status==='pending';
      await env.DB.prepare(`UPDATE invoice_receipts SET status=?,owner=NULL,until_ms=?,error=? WHERE invoice_id=? AND owner=?`)
        .bind(queued?'queued':'pending',queued?0:Date.now()+60000,queued?null:'QUEUE_PREPARATION_FAILED',invoiceId,owner!).run();
      return {...values,receiptStatus:queued?'queued':'pending'};
    }
    return {...values,receiptStatus:result.status};
  }catch{
    console.error('INVOICE_RECEIPT_DEFERRED',invoiceId);
    // An uncertain insert is safe to retry because the queue event ID is deterministic.
    // A failed checkpoint keeps the lease; it becomes eligible after 90s.
    return null;
  }
}

/** One bounded recovery per invocation. No legacy receipts or OTP are replayed. */
export async function recoverInvoiceReceipt(env:Bindings,provided?:AppSettings):Promise<boolean>{
  const task=await env.DB.prepare(`SELECT r.invoice_id FROM invoice_receipts r JOIN invoices i ON i.id=r.invoice_id
    WHERE r.status IN ('pending','processing','held') AND r.until_ms<=?
    AND (r.status!='held' OR i.voided_at IS NOT NULL OR i.replaces_invoice_id IS NULL OR EXISTS(SELECT 1 FROM invoices o WHERE o.id=i.replaces_invoice_id AND o.voided_at IS NOT NULL))
    ORDER BY r.until_ms,r.invoice_id LIMIT 1`).bind(Date.now()).first<{invoice_id:number}>();
  if(!task)return false;
  const {loadSettings}=await import('./settings');
  await sendInvoiceReceipt(env,provided??await loadSettings(env,true),task.invoice_id);
  return true;
}

/** میانگین فاصله روزهای خرید یک کاربر را از روی فاکتورها محاسبه می‌کند */
export async function recomputeAvgInterval(db: D1Database, userId: number): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT created_at FROM invoices
       WHERE user_id = ? AND voided_at IS NULL
       ORDER BY created_at DESC
       LIMIT 100`
    )
    .bind(userId)
    .all<{ created_at: string }>();

  const days = Array.from(
    new Set(
      (results ?? [])
        .map((row) => row.created_at.slice(0, 10))
        .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))
    )
  ).sort();

  let avg = 0;
  if (days.length >= 2) {
    const msList = days.map((d) => Date.parse(`${d}T00:00:00Z`));
    let total = 0;
    let count = 0;
    for (let i = 1; i < msList.length; i += 1) {
      const diff = Math.round((msList[i] - msList[i - 1]) / 86_400_000);
      if (diff > 0) {
        total += diff;
        count += 1;
      }
    }
    avg = count > 0 ? Math.round((total / count) * 10) / 10 : 0;
  }

  await db
    .prepare('UPDATE users SET avg_visit_interval = ? WHERE id = ?')
    .bind(avg, userId)
    .run();

  return avg;
}

/* ==========================================================================
 * ۴) آمار داشبورد
 * ========================================================================== */

export type DashboardStats = {
  totalCustomers: number;
  newCustomers30d: number;
  totalInvoices: number;
  todaySales: number;
  monthSales: number;
  todayInvoices: number;
  sleepingCustomers: number;
  activeCustomers30d: number;
  pointsOutstanding: number;
  smsSentToday: number;
  topCustomers: Array<{ id: number; name: string; phone: string; points: number; tier: string }>;
  recentInvoices: Array<{
    id: number;
    amount: number;
    created_at: string;
    customer_name: string;
    customer_id: number;
  }>;
  salesSeries: Array<{ date: string; total: number }>;
};

/**
 * آمار داشبورد.
 * @param dayStartUtc شروع روز (به وقت تهران) در قالب «YYYY-MM-DD HH:MM:SS» UTC
 * @param dayEndUtc پایان روز
 * @param monthStartUtc شروع ماه شمسی/میلادی جاری
 */
export async function getDashboardStats(
  db: D1Database,
  settings: AppSettings,
  dayStartUtc: string,
  dayEndUtc: string,
  monthStartUtc: string,
  daysAgo30Utc: string,
  /**
   * بازه‌های از پیش محاسبه‌شده‌ی نمودار فروش (به ترتیب قدیمی → جدید).
   * اگر داده نشود، از روزهای UTC استفاده می‌شود (سازگاری با فراخوانی‌های قدیمی).
   */
  seriesDays?: Array<{ start: string; end: string; date: string }>
): Promise<DashboardStats> {
  const [
    totalCustomers,
    newCustomers30d,
    totalInvoices,
    todaySales,
    monthSales,
    todayInvoices,
    pointsOutstanding,
    smsSentToday,
    activeCustomers30d,
  ] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'customer'`).first<{ c: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'customer' AND created_at >= ?`)
      .bind(daysAgo30Utc)
      .first<{ c: number }>(),
    db.prepare('SELECT COUNT(*) AS c FROM invoices WHERE voided_at IS NULL').first<{ c: number }>(),
    db
      .prepare('SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS c FROM invoices WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?')
      .bind(dayStartUtc, dayEndUtc)
      .first<{ s: number; c: number }>(),
    db
      .prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM invoices WHERE voided_at IS NULL AND created_at >= ?')
      .bind(monthStartUtc)
      .first<{ s: number }>(),
    db
      .prepare('SELECT COUNT(*) AS c FROM invoices WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?')
      .bind(dayStartUtc, dayEndUtc)
      .first<{ c: number }>(),
    db
      .prepare(`SELECT COALESCE(SUM(points), 0) AS s FROM users WHERE role = 'customer'`)
      .first<{ s: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS c FROM sms_logs WHERE sent_at >= ? AND sent_at < ? AND status = 'sent'`)
      .bind(dayStartUtc, dayEndUtc)
      .first<{ c: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'customer' AND last_visit_date >= ?`)
      .bind(daysAgo30Utc)
      .first<{ c: number }>(),
  ]);

  const { results: sleepRows } = await db
    .prepare(
      `SELECT u.id, u.name, u.last_visit_date, u.avg_visit_interval,
              (SELECT COUNT(*) FROM invoices i WHERE i.user_id = u.id AND i.voided_at IS NULL) AS visits
       FROM users u
       WHERE u.role = 'customer' AND u.is_active = 1 AND u.last_visit_date IS NOT NULL
       LIMIT 5000`
    )
    .all<{
      id: number;
      name: string;
      last_visit_date: string;
      avg_visit_interval: number;
      visits: number;
    }>();

  // هم‌قاعده با جاب ریزش: میانگین فقط وقتی معتبر است که تعداد خرید به حداقل برسد،
  // در غیر این صورت مبنای ۳۰ روز.
  const sleeping = (sleepRows ?? []).filter((row) => {
    const ms = sqliteToMs(row.last_visit_date);
    if (ms === null) return false;
    const days = Math.floor((Date.now() - ms) / 86_400_000);
    const reliable = row.visits >= settings.churn_min_visits && row.avg_visit_interval > 0;
    const baseline = reliable ? row.avg_visit_interval : CHURN_DEFAULT_INTERVAL;
    return days > baseline + settings.churn_grace_days;
  });

  const { results: top } = await db
    .prepare(
      `SELECT id, name, phone, points, tier FROM users
       WHERE role = 'customer' AND is_active = 1
       ORDER BY points DESC LIMIT 5`
    )
    .all<{ id: number; name: string; phone: string; points: number; tier: string }>();

  const { results: recent } = await db
    .prepare(
      `SELECT i.id, i.amount, i.created_at, u.name AS customer_name, u.id AS customer_id
       FROM invoices i JOIN users u ON u.id = i.user_id
       WHERE i.voided_at IS NULL
       ORDER BY i.created_at DESC, i.id DESC LIMIT 8`
    )
    .all<{
      id: number;
      amount: number;
      created_at: string;
      customer_name: string;
      customer_id: number;
    }>();

  let salesSeries: Array<{ date: string; total: number }> = [];

  if (seriesDays && seriesDays.length > 0) {
    // روزهای تقویمی تهران — هم‌خوان با کارت «فروش امروز» و برچسب‌های نمودار
    const totals = await Promise.all(
      seriesDays.map((range) =>
        db
          .prepare(
            'SELECT COALESCE(SUM(amount), 0) AS s FROM invoices WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?'
          )
          .bind(range.start, range.end)
          .first<{ s: number }>()
      )
    );
    salesSeries = seriesDays.map((range, index) => ({
      date: range.date,
      total: totals[index]?.s ?? 0,
    }));
  } else {
    const { results: seriesRows } = await db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COALESCE(SUM(amount), 0) AS total
         FROM invoices
         WHERE voided_at IS NULL AND created_at >= datetime('now', '-6 days')
         GROUP BY day ORDER BY day ASC`
      )
      .all<{ day: string; total: number }>();

    const salesByDay = new Map((seriesRows ?? []).map((r) => [r.day, r.total]));
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      salesSeries.push({ date: d, total: salesByDay.get(d) ?? 0 });
    }
  }

  return {
    totalCustomers: totalCustomers?.c ?? 0,
    newCustomers30d: newCustomers30d?.c ?? 0,
    totalInvoices: totalInvoices?.c ?? 0,
    todaySales: todaySales?.s ?? 0,
    monthSales: monthSales?.s ?? 0,
    todayInvoices: todayInvoices?.c ?? 0,
    sleepingCustomers: sleeping.length,
    activeCustomers30d: activeCustomers30d?.c ?? 0,
    pointsOutstanding: pointsOutstanding?.s ?? 0,
    smsSentToday: smsSentToday?.c ?? 0,
    topCustomers: top ?? [],
    recentInvoices: recent ?? [],
    salesSeries,
  };
}

/* ==========================================================================
 * ۵) فهرست مشتریان
 * ========================================================================== */

export type CustomerListItem = {
  nickname?: string;
  id: number;
  name: string;
  phone: string;
  birth_date: string | null;
  points: number;
  tier: string;
  last_visit_date: string | null;
  avg_visit_interval: number;
  created_at: string;
  visits: number;
  total_spent: number;
  referral_code: string | null;
  is_active: number;
};

/**
 * همه‌ی مشتریان برای خروجی CSV — با یک کوئری.
 * (نسخه‌ی صفحه‌به‌صفحه روی پلن رایگان به سقف ۵۰ کوئری D1 می‌خورد و خروجی را ناقص می‌کرد.)
 */
export async function exportCustomers(db: D1Database): Promise<CustomerListItem[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.name, u.nickname, u.phone, u.birth_date, u.points, u.tier, u.last_visit_date,
              u.avg_visit_interval, u.created_at, u.referral_code, u.is_active,
              (SELECT COUNT(*) FROM invoices i WHERE i.user_id = u.id AND i.voided_at IS NULL) AS visits,
              (SELECT COALESCE(SUM(amount), 0) FROM invoices i WHERE i.user_id = u.id AND i.voided_at IS NULL) AS total_spent
       FROM users u
       WHERE u.role = 'customer'
       ORDER BY u.created_at DESC
       LIMIT 20000`
    )
    .all<CustomerListItem>();

  return results ?? [];
}

export type ListCustomersParams = {
  q?: string;
  tier?: string;
  status?: 'sleeping' | 'active' | 'no_visit';
  page?: number;
  pageSize?: number;
  sort?: 'points' | 'recent' | 'created' | 'name';
  graceDays?: number;
  /** حداقل تعداد خرید برای معتبر بودن میانگین (هم‌قاعده با جاب ریزش) */
  minVisits?: number;
};

export function customerSearchText(value: string): string {
  return toLatinDigits(value.normalize('NFKC')).replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u0000-\u001f\u007f\u200c]/g,' ').replace(/\s+/g,' ').trim();
}
export function customerSearchPattern(value: string): string {
  return '%' + customerSearchText(value).replace(/[!%_]/g,'!$&') + '%';
}

export async function listCustomers(
  db: D1Database,
  params: ListCustomersParams
): Promise<{ items: CustomerListItem[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(100, Math.max(5, Math.floor(params.pageSize ?? 20)));
  const offset = (page - 1) * pageSize;

  const where: string[] = [`u.role = 'customer'`];
  const binds: Array<string | number> = [];

  const q = customerSearchText(String(params.q ?? '')).slice(0,60);
  if (q) {
    where.push("(replace(replace(u.name,'ي','ی'),'ك','ک') LIKE ? ESCAPE '!' OR u.phone LIKE ? ESCAPE '!' OR u.referral_code LIKE ? ESCAPE '!' OR u.nickname LIKE ? ESCAPE '!')");
    const like = customerSearchPattern(q);
    binds.push(like, like, like, like);
  }
  if (params.tier && ['bronze', 'silver', 'gold', 'vip'].includes(params.tier)) {
    where.push('u.tier = ?');
    binds.push(params.tier);
  }
  if (params.status === 'sleeping' || params.status === 'active') {
    // همان قاعدهٔ جاب ریزش: میانگین فقط با تعداد خرید کافی معتبر است،
    // وگرنه مبنای ۳۰ روز (تا مشتری تک‌خرید هم درست دسته‌بندی شود).
    const baseline =
      `(CASE WHEN u.avg_visit_interval > 0
             AND (SELECT COUNT(*) FROM invoices i WHERE i.user_id = u.id AND i.voided_at IS NULL) >= ?
        THEN u.avg_visit_interval ELSE ? END)`;
    const comparison = params.status === 'sleeping' ? '>' : '<=';
    where.push(
      `u.last_visit_date IS NOT NULL
       AND (julianday('now') - julianday(u.last_visit_date)) ${comparison} (${baseline} + ?)`
    );
    binds.push(
      Math.max(1, Math.floor(params.minVisits ?? 3)),
      CHURN_DEFAULT_INTERVAL,
      params.graceDays ?? 2
    );
  } else if (params.status === 'no_visit') {
    where.push('u.last_visit_date IS NULL');
  }

  const orderBy =
    params.sort === 'points'
      ? 'u.points DESC'
      : params.sort === 'name'
        ? 'u.name ASC'
        : params.sort === 'created'
          ? 'u.created_at DESC'
          : 'COALESCE(u.last_visit_date, u.created_at) DESC';

  const whereSql = where.join(' AND ');

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS c FROM users u WHERE ${whereSql}`)
    .bind(...binds)
    .first<{ c: number }>();

  const { results } = await db
    .prepare(
      `SELECT u.id, u.name, u.nickname, u.phone, u.birth_date, u.points, u.tier, u.last_visit_date,
              u.avg_visit_interval, u.created_at, u.referral_code, u.is_active,
              (SELECT COUNT(*) FROM invoices i WHERE i.user_id = u.id AND i.voided_at IS NULL) AS visits,
              (SELECT COALESCE(SUM(amount), 0) FROM invoices i WHERE i.user_id = u.id AND i.voided_at IS NULL) AS total_spent
       FROM users u
       WHERE ${whereSql}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`
    )
    .bind(...binds, pageSize, offset)
    .all<CustomerListItem>();

  return {
    items: results ?? [],
    total: countRow?.c ?? 0,
    page,
    pageSize,
  };
}

/** جزئیات کامل یک مشتری */
export async function getCustomerDetail(
  db: D1Database,
  id: number
): Promise<{
  user: UserRow | null;
  invoices: InvoiceRow[];
  coupons: CouponRow[];
  referrer: { id: number; name: string; phone: string } | null;
  referrals: Array<{ id: number; name: string; created_at: string; rewarded: boolean }>;
  totalSpent: number;
  visitCount: number;
}> {
  const user = await findUserById(db, id);
  // فقط مشتری‌ها پروفایل مشتری دارند؛ نه کارمندان و مدیران
  if (!user || user.role !== 'customer') {
    return { user: null, invoices: [], coupons: [], referrer: null, referrals: [], totalSpent: 0, visitCount: 0 };
  }

  const { results: invoices } = await db
    .prepare('SELECT * FROM invoices WHERE user_id = ? ORDER BY id DESC LIMIT 50')
    .bind(id)
    .all<InvoiceRow>();

  const { results: coupons } = await db
    .prepare('SELECT * FROM coupons WHERE user_id = ? ORDER BY id DESC LIMIT 50')
    .bind(id)
    .all<CouponRow>();

  const referrer = user.referred_by
    ? await db
        .prepare('SELECT id, name, phone FROM users WHERE id = ? LIMIT 1')
        .bind(user.referred_by)
        .first<{ id: number; name: string; phone: string }>()
    : null;

  const { results: referrals } = await db
    .prepare(
      'SELECT id, name, created_at, referral_rewarded AS rewarded FROM users WHERE referred_by = ? ORDER BY id DESC LIMIT 50'
    )
    .bind(id)
    .all<{ id: number; name: string; created_at: string; rewarded: number }>();

  const totalRow = await db
    .prepare('SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS c FROM invoices WHERE user_id = ? AND voided_at IS NULL')
    .bind(id)
    .first<{ s: number; c: number }>();

  return {
    user,
    invoices: invoices ?? [],
    coupons: coupons ?? [],
    referrer: referrer ?? null,
    referrals: (referrals ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      created_at: r.created_at,
      rewarded: !!r.rewarded,
    })),
    totalSpent: totalRow?.s ?? 0,
    visitCount: totalRow?.c ?? 0,
  };
}

/* ==========================================================================
 * ۶) کدهای تخفیف
 * ========================================================================== */

export async function createCoupon(
  db: D1Database,
  input: {
    userId: number | null;
    kind: 'percent' | 'amount';
    value: number;
    reason: string;
    expiresAt: string | null;
    maxUses?: number;
    code?: string;
  }
): Promise<CouponRow | null> {
  const code = (input.code ?? generateCouponCode('CAFE')).toUpperCase();
  try {
    const result = await db
      .prepare(
        `INSERT INTO coupons (code, user_id, kind, value, reason, max_uses, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        code,
        input.userId,
        input.kind,
        input.value,
        input.reason,
        input.maxUses ?? 1,
        input.expiresAt
      )
      .run();
    return await db
      .prepare('SELECT * FROM coupons WHERE id = ?')
      .bind(Number(result.meta?.last_row_id ?? 0))
      .first<CouponRow>();
  } catch (error) {
    console.error('createCoupon failed:', error);
    return null;
  }
}

/* ==========================================================================
 * ۷) ابزارهای نمایشی مشترک
 * ========================================================================== */

/** وضعیت مشتری برای نمایش (خوابیده / در خطر / فعال) */
export function customerActivityStatus(
  user: Pick<UserRow, 'last_visit_date' | 'avg_visit_interval'> & { visits?: number },
  graceDays: number,
  minVisits = 3
): { label: string; tone: string } {
  const ms = sqliteToMs(user.last_visit_date);
  if (ms === null) return { label: 'بدون خرید', tone: 'muted' };
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  // میانگینِ مشتریِ کم‌خرید (مثلاً تک‌خرید) معتبر نیست → مبنای ۳۰ روز
  const reliable = (user.visits ?? 0) >= minVisits && user.avg_visit_interval > 0;
  const baseline = reliable ? user.avg_visit_interval : CHURN_DEFAULT_INTERVAL;
  const threshold = baseline + graceDays;
  if (days > threshold + 14) return { label: 'خوابیده', tone: 'danger' };
  if (days > threshold) return { label: 'در خطر ریزش', tone: 'warning' };
  return { label: 'فعال', tone: 'success' };
}

/** خلاصه‌ی خوانا از آیتم‌های فاکتور */
export function describeItems(raw: string): string {
  const items = safeJsonParse<InvoiceItem[]>(raw, []);
  if (!Array.isArray(items) || items.length === 0) return '—';
  return items
    .slice(0, 4)
    .map((item) => `${item.name} ×${toPersianDigits(item.qty)}`)
    .join('، ');
}

/** تاریخ شمسی کوتاه برای جدول‌ها */
export function shortJalali(value: string | null | undefined): string {
  return formatJalali(value);
}

/* ==========================================================================
 * ۸) فهرست فاکتورها (پنل ادمین)
 * ========================================================================== */

export type InvoiceListItem = InvoiceRow & {
  customer_name: string;
  customer_phone: string;
  staff_name: string | null;
};

export async function listInvoices(
  db: D1Database,
  params: {
    q?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
    staffId?: number;
    /** فیلتر روش پرداخت */
    paymentMethod?: string;
    /** وضعیت: valid = معتبر، voided = باطل‌شده، all = همه (پیش‌فرض) */
    status?: 'valid' | 'voided' | 'all';
    /** منطقه‌ی زمانی مرز روزها (پیش‌فرض تهران) */
    timeZone?: string;
  }
): Promise<{
  items: InvoiceListItem[];
  total: number;
  sum: number;
  discount: number;
  page: number;
  pageSize: number;
  voidedCount: number;
  paymentTotals: { cash: number; card: number; online: number };
}> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(100, Math.max(5, Math.floor(params.pageSize ?? 25)));
  const offset = (page - 1) * pageSize;

  const where: string[] = ['1 = 1'];
  const binds: Array<string | number> = [];

  const q = String(params.q ?? '').trim().slice(0, 60);
  if (q) {
    // ارقام فارسی/عربی هم پذیرفته می‌شوند تا جستجوی شمارهٔ فاکتور همیشه کار کند
    const latin = toLatinDigits(q);
    const onlyDigits = /^\d{1,12}$/.test(latin);
    where.push(
      onlyDigits
        ? '(u.name LIKE ? OR u.phone LIKE ? OR CAST(i.id AS TEXT) = ? OR i.items LIKE ?)'
        : '(u.name LIKE ? OR u.phone LIKE ? OR i.items LIKE ?)'
    );
    binds.push(`%${q}%`, `%${latin}%`);
    if (onlyDigits) binds.push(latin);
    binds.push(`%${q}%`);
  }
  const tz = params.timeZone ?? DEFAULT_TIMEZONE;
  // مرز روزها به وقت محلی (نه UTC) و «تا» به‌صورت بازه‌ی نیم‌باز تا ثانیه‌ی آخر از دست نرود
  if (params.from && /^\d{4}-\d{2}-\d{2}$/.test(params.from)) {
    const startMs = zonedDateStartMs(params.from, tz);
    if (startMs !== null) {
      where.push('i.created_at >= ?');
      binds.push(utcStamp(startMs));
    }
  }
  if (params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.to)) {
    const startMs = zonedDateStartMs(params.to, tz);
    if (startMs !== null) {
      where.push('i.created_at < ?');
      binds.push(utcStamp(startMs + 86_400_000));
    }
  }
  if (params.staffId) {
    where.push('i.registered_by = ?');
    binds.push(params.staffId);
  }

  const status = params.status ?? 'all';
  if (status === 'valid') where.push('i.voided_at IS NULL');
  else if (status === 'voided') where.push('i.voided_at IS NOT NULL');

  const paymentMethod = String(params.paymentMethod ?? '').trim();
  if (['cash', 'card', 'online', 'mixed'].includes(paymentMethod)) {
    where.push('i.payment_method = ?');
    binds.push(paymentMethod);
  } else if (paymentMethod === 'unknown') {
    where.push('i.payment_method IS NULL');
  }

  const whereSql = where.join(' AND ');

  const totalRow = await db
    .prepare(
      `SELECT COUNT(*) AS c,
              COALESCE(SUM(CASE WHEN i.voided_at IS NULL THEN i.amount ELSE 0 END), 0) AS s,
              COALESCE(SUM(CASE WHEN i.voided_at IS NULL THEN i.discount ELSE 0 END), 0) AS d,
              COALESCE(SUM(CASE WHEN i.voided_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS v,
              COALESCE(SUM(CASE WHEN i.voided_at IS NULL THEN i.paid_cash ELSE 0 END), 0) AS pc,
              COALESCE(SUM(CASE WHEN i.voided_at IS NULL THEN i.paid_card ELSE 0 END), 0) AS pcard,
              COALESCE(SUM(CASE WHEN i.voided_at IS NULL THEN i.paid_online ELSE 0 END), 0) AS po
       FROM invoices i JOIN users u ON u.id = i.user_id
       WHERE ${whereSql}`
    )
    .bind(...binds)
    .first<{ c: number; s: number; d: number; v: number; pc: number; pcard: number; po: number }>();

  const { results } = await db
    .prepare(
      `SELECT i.*, u.name AS customer_name, u.phone AS customer_phone, s.name AS staff_name
       FROM invoices i
       JOIN users u ON u.id = i.user_id
       LEFT JOIN users s ON s.id = i.registered_by
       WHERE ${whereSql}
       ORDER BY i.id DESC
       LIMIT ? OFFSET ?`
    )
    .bind(...binds, pageSize, offset)
    .all<InvoiceListItem>();

  return {
    items: results ?? [],
    total: totalRow?.c ?? 0,
    sum: totalRow?.s ?? 0,
    discount: totalRow?.d ?? 0,
    page,
    pageSize,
    voidedCount: totalRow?.v ?? 0,
    paymentTotals: {
      cash: totalRow?.pc ?? 0,
      card: totalRow?.pcard ?? 0,
      online: totalRow?.po ?? 0,
    },
  };
}

/* ==========================================================================
 * ۹) کارمندان و ادمین‌ها
 * ========================================================================== */

export type StaffListItem = {
  id: number;
  name: string;
  phone: string;
  role: Role;
  is_active: number;
  created_at: string;
  invoices_count: number;
  customer_member?: number;
  permissions?: string | null;
};

export async function listStaff(db: D1Database): Promise<StaffListItem[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.name, u.phone, CASE WHEN u.role='customer' THEN u.staff_role ELSE u.role END AS role, CASE WHEN u.role='customer' THEN u.staff_active ELSE u.is_active END AS is_active, u.created_at, u.permissions, (u.role='customer') AS customer_member,
              (SELECT COUNT(*) FROM invoices i WHERE i.registered_by = u.id AND i.voided_at IS NULL) AS invoices_count
       FROM users u
       WHERE u.role IN ('staff', 'admin') OR (u.role='customer' AND u.staff_role IN ('staff','admin'))
       ORDER BY u.role ASC, u.id ASC`
    )
    .all<StaffListItem>();
  return results ?? [];
}

/* ==========================================================================
 * ۱۰) لاگ پیامک‌ها
 * ========================================================================== */

export type SmsLogListItem = SmsLogRow & { fallback_delivery?: string; user_name: string | null; user_phone: string | null };

export async function listSmsLogs(
  db: D1Database,
  params: { type?: string; status?: string; page?: number; pageSize?: number }
): Promise<{ items: SmsLogListItem[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(100, Math.max(10, Math.floor(params.pageSize ?? 30)));
  const offset = (page - 1) * pageSize;

  const where: string[] = ['1 = 1'];
  const binds: Array<string | number> = [];

  if (params.type && ['welcome', 'invoice', 'birthday', 'churn', 'weather', 'referral', 'admin'].includes(params.type)) {
    where.push('l.type = ?');
    binds.push(params.type);
  }
  if (params.status && ['sent', 'failed', 'skipped', 'pending'].includes(params.status)) {
    where.push('l.status = ?');
    binds.push(params.status);
  }

  const whereSql = where.join(' AND ');

  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS c FROM sms_logs l WHERE ${whereSql}`)
    .bind(...binds)
    .first<{ c: number }>();

  const { results } = await db
    .prepare(
      `SELECT l.*, u.name AS user_name, u.phone AS user_phone,
         (SELECT json_group_array(json_object('channel',f.channel,'status',f.status,'id',f.id,'providerId',f.provider_id)) FROM fallback_jobs f
          WHERE f.id IN (SELECT value FROM json_each(CASE WHEN json_valid(l.fallback_ids) THEN l.fallback_ids ELSE '[]' END))) AS fallback_delivery
       FROM sms_logs l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE ${whereSql}
       ORDER BY l.id DESC
       LIMIT ? OFFSET ?`
    )
    .bind(...binds, pageSize, offset)
    .all<SmsLogListItem>();

  return {
    items: results ?? [],
    total: totalRow?.c ?? 0,
    page,
    pageSize,
  };
}

/* ==========================================================================
 * ۱۱) کدهای تخفیف
 * ========================================================================== */

export type CouponListItem = CouponRow & { user_name: string | null; user_phone: string | null };

export async function listCoupons(
  db: D1Database,
  params: { page?: number; pageSize?: number; status?: string }
): Promise<{ items: CouponListItem[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(100, Math.max(10, Math.floor(params.pageSize ?? 25)));
  const offset = (page - 1) * pageSize;

  const where: string[] = ['1 = 1'];
  const binds: Array<string | number> = [];

  if (params.status === 'active') {
    where.push(`c.is_active = 1 AND (c.expires_at IS NULL OR c.expires_at >= datetime('now')) AND c.used_count < c.max_uses`);
  } else if (params.status === 'expired') {
    where.push(`(c.is_active = 0 OR (c.expires_at IS NOT NULL AND c.expires_at < datetime('now')))`);
  } else if (params.status === 'used') {
    where.push('c.used_count >= c.max_uses');
  }

  const whereSql = where.join(' AND ');

  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS c FROM coupons c WHERE ${whereSql}`)
    .bind(...binds)
    .first<{ c: number }>();

  const { results } = await db
    .prepare(
      `SELECT c.*, u.name AS user_name, u.phone AS user_phone
       FROM coupons c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE ${whereSql}
       ORDER BY c.id DESC
       LIMIT ? OFFSET ?`
    )
    .bind(...binds, pageSize, offset)
    .all<CouponListItem>();

  return {
    items: results ?? [],
    total: totalRow?.c ?? 0,
    page,
    pageSize,
  };
}

/* ==========================================================================
 * ۱۲) به‌روزرسانی امتیاز دستی
 * ========================================================================== */

export async function adjustPoints(
  db: D1Database,
  settings: AppSettings,
  userId: number,
  delta: number
): Promise<
  { ok: true; points: number; tier: string } | { ok: false; error: string; code: 'NOT_FOUND' | 'NOT_CUSTOMER' }
> {
  const user = await findUserById(db, userId);
  if (!user) return { ok: false, error: 'کاربر یافت نشد.', code: 'NOT_FOUND' };
  // امتیاز فقط برای مشتری معنا دارد؛ حساب پرسنل/ادمین نباید امتیاز بگیرد.
  if (user.role !== 'customer')
    return { ok: false, error: 'این کاربر مشتری نیست.', code: 'NOT_CUSTOMER' };

  // یک UPDATE اتمیک: دو درخواست هم‌زمان نمی‌توانند امتیاز یکدیگر را بازنویسی کنند.
  const signed = Math.trunc(delta);
  const row = await db
    .prepare(
      `UPDATE users
       SET points = MAX(0, points + ?),
           lifetime_points = MAX(0, lifetime_points + ?)
       WHERE id = ? AND role = 'customer'
       RETURNING points, lifetime_points`
    )
    .bind(signed, signed, userId)
    .first<{ points: number; lifetime_points: number }>();
  if (!row) return { ok: false, error: 'کاربر یافت نشد.', code: 'NOT_FOUND' };

  // سطح از مجموع امتیازهای طول عمر محاسبه می‌شود (نه موجودی قابل خرج)
  const tier = calculateTier(row.lifetime_points, settings);
  await db.prepare('UPDATE users SET tier = ? WHERE id = ?').bind(tier, userId).run();

  return { ok: true, points: row.points, tier };
}

/* ==========================================================================
 * ۱۳) ابطال فاکتور
 * ========================================================================== */

export async function voidInvoice(
  env: Bindings,
  settings: AppSettings,
  invoiceId: number,
  adminId: number,
  options: { reason?: string | null; allowClosedShift?: boolean; replacementInvoiceId?: number } = {}
): Promise<
  | {
      ok: true;
      pointsReversed: number;
      customerId: number;
      customerName: string;
      amount: number;
      closedShift: boolean;
    }
  | { ok: false; error: string; code: string }
> {
  const invoice = await env.DB.prepare('SELECT * FROM invoices WHERE id = ? LIMIT 1')
    .bind(invoiceId)
    .first<InvoiceRow>();

  if (!invoice) return { ok: false, error: 'فاکتور یافت نشد.', code: 'NOT_FOUND' };
  if (invoice.voided_at) {
    return { ok: false, error: 'این فاکتور قبلاً ابطال شده است.', code: 'ALREADY_VOID' };
  }

  // فاکتور متعلق به شیفت بسته‌شده، صندوق آن روز را تغییر می‌دهد؛ فقط مدیر
  // می‌تواند و باید بداند که گزارش شیفت بازمحاسبه می‌شود.
  let closedShift = false;
  if (invoice.shift_id) {
    const shift = await env.DB.prepare('SELECT status FROM shifts WHERE id = ?')
      .bind(invoice.shift_id)
      .first<{ status: string }>();
    if (shift?.status === 'closed') {
      closedShift = true;
      if (options.allowClosedShift !== true) {
        return {
          ok: false,
          error: 'این فاکتور مربوط به یک شیفت بسته‌شده است. برای ابطال، از «اصلاح فاکتور» یا تأیید مدیر اصلی استفاده کنید.',
          code: 'SHIFT_CLOSED',
        };
      }
    }
  }

  const customer = await findUserById(env.DB, invoice.user_id);
  if (!customer) return { ok: false, error: 'مشتری فاکتور یافت نشد.', code: 'NOT_FOUND' };

  const nowISO = new Date().toISOString().slice(0, 19).replace('T', ' ');

  // Claim, assertion and reversal commit together or not at all.
  const reason = String(options.reason ?? '').trim().slice(0, 200) || null;
  const claim=env.DB.prepare(`UPDATE invoices SET voided_at=?,voided_by=?,visit_day=NULL,void_reason=? WHERE id=? AND voided_at IS NULL`)
    .bind(nowISO,adminId,reason,invoiceId);
  const points = Math.max(0, Math.floor(invoice.points_earned));
  const statements = [claim,
    env.DB.prepare('INSERT INTO operation_assertions(valid) SELECT 0 WHERE changes()!=1'),
    env.DB.prepare(
      `UPDATE users
       SET points = MAX(0, points - ?),
           lifetime_points = MAX(0, lifetime_points - ?)
       WHERE id = ?`
    ).bind(points, points, invoice.user_id),
  ];

  // مصرف کد تخفیف برگردانده می‌شود تا مشتری بتواند دوباره استفاده کند
  if (invoice.coupon_code) {
    statements.push(
      env.DB.prepare(
        `UPDATE coupons SET used_count = MAX(0, used_count - 1)
         WHERE UPPER(code) = UPPER(?)`
      ).bind(invoice.coupon_code)
    );
  }

  // The replacement was created before voiding the old sale, so the old daily
  // claim may have suppressed its award. Transfer only today's eligible claim.
  // Both the stored award and user balance change inside the SAME atomic batch.
  if (options.replacementInvoiceId && settings.points_mode === 'visit' && invoice.visit_day === todayISO(resolveTimeZone(env.TZ_NAME))) {
    statements.push(
      env.DB.prepare(`UPDATE invoices SET points_earned=?,visit_day=?
        WHERE id=? AND user_id=? AND replaces_invoice_id=? AND voided_at IS NULL
          AND points_earned=0 AND visit_day IS NULL AND amount>=?
          AND NOT EXISTS (SELECT 1 FROM invoices WHERE user_id=? AND visit_day=? AND voided_at IS NULL)`)
        .bind(settings.visit_points, invoice.visit_day, options.replacementInvoiceId, invoice.user_id, invoiceId,
          settings.visit_min_amount, invoice.user_id, invoice.visit_day),
      // changes() is from the immediately preceding UPDATE, within this batch transaction.
      env.DB.prepare(`UPDATE users SET points=points+?,lifetime_points=lifetime_points+?
        WHERE id=? AND changes()=1`).bind(settings.visit_points, settings.visit_points, invoice.user_id),
    );
  }

  // اگر برگرداندن امتیاز/کد تخفیف شکست بخورد، فاکتور نباید «باطل ولی امتیاز
  // دست‌نخورده» بماند؛ وضعیت قبلی برمی‌گردد تا داده مالی ناسازگار نشود.
  try {
    await env.DB.batch(statements);
  } catch (error) {
    console.error('VOID_TRANSACTION_FAILED');
    if(String(error).includes('CHECK constraint failed'))return {ok:false,error:'این فاکتور قبلاً ابطال شده است.',code:'ALREADY_VOID'};
    return {
      ok: false,
      error: 'ابطال کامل نشد و هیچ تغییری اعمال نشد. لطفاً دوباره تلاش کنید.',
      code: 'DB_ERROR',
    };
  }

  // سطح و آخرین خرید از روی فاکتورهای معتبر بازمحاسبه می‌شوند
  const lifeRow = await env.DB.prepare('SELECT lifetime_points FROM users WHERE id = ?')
    .bind(invoice.user_id)
    .first<{ lifetime_points: number }>();
  if (lifeRow) {
    await env.DB.prepare('UPDATE users SET tier = ? WHERE id = ?')
      .bind(calculateTier(lifeRow.lifetime_points, settings), invoice.user_id)
      .run();
  }

  const lastRow = await env.DB.prepare(
    'SELECT MAX(created_at) AS d FROM invoices WHERE user_id = ? AND voided_at IS NULL'
  )
    .bind(invoice.user_id)
    .first<{ d: string | null }>();
  await env.DB.prepare('UPDATE users SET last_visit_date = ? WHERE id = ?')
    .bind(lastRow?.d ?? null, invoice.user_id)
    .run();
  await recomputeAvgInterval(env.DB, invoice.user_id);

  return {
    ok: true,
    pointsReversed: points,
    customerId: invoice.user_id,
    customerName: customer.name,
    amount: invoice.amount,
    closedShift,
  };
}

/* ==========================================================================
 * ۱۴) تبدیل امتیاز به کد تخفیف (مشتری)
 * ========================================================================== */

export async function redeemPointsForCoupon(
  env: Bindings,
  settings: AppSettings,
  userId: number
): Promise<
  | { ok: true; code: string; value: number; expiresAt: string; pointsLeft: number }
  | { ok: false; error: string; code: string }
> {
  if (settings.redeem_enabled !== 1) {
    return { ok: false, error: 'تبدیل امتیاز به کد تخفیف در حال حاضر فعال نیست.', code: 'REDEEM_DISABLED' };
  }

  const user = await findUserById(env.DB, userId);
  if (!user || user.role !== 'customer') {
    return { ok: false, error: 'کاربر یافت نشد.', code: 'NOT_FOUND' };
  }
  if (user.points < settings.redeem_points) {
    return {
      ok: false,
      error: `برای این جایزه ${toPersianDigits(settings.redeem_points)} امتیاز لازم است؛ موجودی شما ${toPersianDigits(user.points)} امتیاز است.`,
      code: 'NOT_ENOUGH_POINTS',
    };
  }

  // کسر اتمیک: اگر هم‌زمان دو درخواست برسد، فقط یکی موفق می‌شود
  const deducted = await env.DB.prepare(
    `UPDATE users SET points = points - ?
     WHERE id = ? AND role = 'customer' AND points >= ?
     RETURNING points`
  )
    .bind(settings.redeem_points, userId, settings.redeem_points)
    .first<{ points: number }>();

  if (!deducted) {
    return { ok: false, error: 'موجودی امتیاز کافی نیست.', code: 'NOT_ENOUGH_POINTS' };
  }

  const expiresAt = utcStamp(Date.now() + settings.redeem_expiry_days * 86_400_000);
  const coupon = await createCoupon(env.DB, {
    userId,
    kind: 'amount',
    value: settings.redeem_value,
    reason: 'redeem',
    expiresAt,
    maxUses: 1,
  });

  if (!coupon) {
    // اگر ساخت کد شکست خورد، امتیاز برمی‌گردد
    await env.DB.prepare('UPDATE users SET points = points + ? WHERE id = ?')
      .bind(settings.redeem_points, userId)
      .run();
    return { ok: false, error: 'ساخت کد تخفیف ناموفق بود؛ امتیاز شما برگشت داده شد.', code: 'COUPON_FAILED' };
  }

  await sendSms(env, settings, {
    userId,
    phone: user.phone,
    type: 'redeem',
    message: renderSms(settings, 'redeem', {
      name: user.name,
      points: toPersianDigits(settings.redeem_points),
      coupon: coupon.code,
      value: formatNumberFa(settings.redeem_value),
      expiry: formatJalali(expiresAt),
    }),
  });

  return {
    ok: true,
    code: coupon.code,
    value: coupon.value,
    expiresAt,
    pointsLeft: deducted.points,
  };
}

/* ==========================================================================
 * ۱۵) داده‌های پنل مشتری
 * ========================================================================== */

export type CustomerPanelData = {
  user: UserRow;
  invoices: InvoiceRow[];
  coupons: CouponRow[];
  activeCoupons: CouponRow[];
  totalSpent: number;
  visits: number;
  referrals: number;
  nextTier: { key: string; label: string; current: number; target: number; need: number } | null;
};

export async function getCustomerPanelData(
  db: D1Database,
  userId: number,
  settings: AppSettings
): Promise<CustomerPanelData | null> {
  const user = await findUserById(db, userId);
  if (!user || user.role !== 'customer') return null;

  const { results: invoices } = await db
    .prepare(
      `SELECT * FROM invoices
       WHERE user_id = ? AND voided_at IS NULL
       ORDER BY id DESC LIMIT 20`
    )
    .bind(userId)
    .all<InvoiceRow>();

  const { results: coupons } = await db
    .prepare('SELECT * FROM coupons WHERE user_id = ? ORDER BY id DESC LIMIT 50')
    .bind(userId)
    .all<CouponRow>();

  const totalRow = await db
    .prepare(
      'SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS c FROM invoices WHERE user_id = ? AND voided_at IS NULL'
    )
    .bind(userId)
    .first<{ s: number; c: number }>();

  const refRow = await db
    .prepare('SELECT COUNT(*) AS c FROM users WHERE referred_by = ?')
    .bind(userId)
    .first<{ c: number }>();

  const order: Array<{ key: string; label: string; threshold: number }> = [
    { key: 'silver', label: tierLabel('silver',settings), threshold: settings.tiers.silver },
    { key: 'gold', label: tierLabel('gold',settings), threshold: settings.tiers.gold },
    { key: 'vip', label: tierLabel('vip',settings), threshold: settings.tiers.vip },
  ];
  const next = order.find((tier) => user.lifetime_points < tier.threshold) ?? null;
  const currentFloor =
    [...order].reverse().find((tier) => user.lifetime_points >= tier.threshold)?.threshold ?? 0;

  return {
    user,
    invoices: invoices ?? [],
    coupons: coupons ?? [],
    activeCoupons: (coupons ?? []).filter((coupon) => {
      if (coupon.is_active !== 1) return false;
      if (coupon.used_count >= coupon.max_uses) return false;
      if (!coupon.expires_at) return true;
      const ms = sqliteToMs(coupon.expires_at);
      return ms === null || ms >= Date.now();
    }),
    totalSpent: totalRow?.s ?? 0,
    visits: totalRow?.c ?? 0,
    referrals: refRow?.c ?? 0,
    nextTier: next
      ? {
          key: next.key,
          label: next.label,
          current: Math.max(0, user.lifetime_points - currentFloor),
          target: Math.max(1, next.threshold - currentFloor),
          need: Math.max(0, next.threshold - user.lifetime_points),
        }
      : null,
  };
}

/* ==========================================================================
 * ۱۵.۵) محصولات پرکاربرد (برای دسترسی سریع در صندوق)
 * ========================================================================== */

/**
 * نام محصولاتی که در فاکتورهای اخیر بیشترین تعداد فروش را داشته‌اند.
 * یک کوئری ثابت روی ۳۰۰ فاکتور آخر + جمع‌بندی در حافظه (بدون N+1).
 */
export async function getPopularItems(db: D1Database, limit = 8): Promise<string[]> {
  const safeLimit = Math.min(20, Math.max(1, Math.floor(limit)));
  const { results } = await db
    .prepare(
      `SELECT items FROM invoices
       WHERE voided_at IS NULL AND items <> '[]'
       ORDER BY id DESC LIMIT 300`
    )
    .all<{ items: string }>();

  const counts = new Map<string, number>();
  for (const row of results ?? []) {
    const parsed = safeJsonParse<Array<{ name?: unknown; qty?: unknown }>>(row.items, []);
    if (!Array.isArray(parsed)) continue;
    for (const item of parsed) {
      const name = String(item?.name ?? '').trim();
      if (!name) continue;
      const qty = Math.max(0, Math.floor(Number(item?.qty) || 0)) || 1;
      counts.set(name, (counts.get(name) ?? 0) + qty);
    }
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fa'))
    .slice(0, safeLimit)
    .map(([name]) => name);
}

/* ==========================================================================
 * ۱۶) گزارش اقدامات مدیران
 * ========================================================================== */

export type AdminLogRow = {
  id: number;
  admin_id: number | null;
  admin_name: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: string | null;
  ip: string | null;
  created_at: string;
};

export type AdminLogInput = {
  adminId: number | null;
  adminName: string;
  action: string;
  targetType?: string | null;
  targetId?: string | number | null;
  details?: string | null;
  ip?: string | null;
};

/**
 * ثبت یک اقدام حساس مدیر. خطا هرگز جلوی عملیات اصلی را نمی‌گیرد؛
 * فقط در کنسول لاگ می‌شود تا نبودِ جدول باعث شکست عملیات نشود.
 */
export async function logAdminAction(db: D1Database, input: AdminLogInput): Promise<number | null> {
  try {
    const result = await db
      .prepare(
        `INSERT INTO admin_logs (admin_id, admin_name, action, target_type, target_id, details, ip)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        input.adminId,
        String(input.adminName).slice(0, 80),
        String(input.action).slice(0, 60),
        input.targetType ? String(input.targetType).slice(0, 40) : null,
        input.targetId === null || input.targetId === undefined
          ? null
          : String(input.targetId).slice(0, 40),
        input.details ? String(input.details).slice(0, 500) : null,
        input.ip ? String(input.ip).slice(0, 60) : null
      )
      .run();
    return Number(result.meta?.last_row_id) || null;
  } catch (error) {
    console.error('logAdminAction failed:', error);
    return null;
  }
}

/** فهرست صفحه‌بندی‌شدهٔ اقدامات مدیران */
export async function listAdminLogs(
  db: D1Database,
  params: { page?: number; pageSize?: number; action?: string; q?: string } = {}
): Promise<{ items: AdminLogRow[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(100, Math.max(10, Math.floor(params.pageSize ?? 50)));
  const offset = (page - 1) * pageSize;

  const where: string[] = ['1 = 1'];
  const binds: Array<string | number> = [];

  const action = String(params.action ?? '').trim().slice(0, 60);
  if (action) {
    where.push('action = ?');
    binds.push(action);
  }

  const q = String(params.q ?? '').trim().slice(0, 60);
  if (q) {
    where.push('(admin_name LIKE ? OR details LIKE ? OR target_id LIKE ?)');
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const whereSql = where.join(' AND ');

  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS c FROM admin_logs WHERE ${whereSql}`)
    .bind(...binds)
    .first<{ c: number }>();

  const { results } = await db
    .prepare(`SELECT * FROM admin_logs WHERE ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .bind(...binds, pageSize, offset)
    .all<AdminLogRow>();

  return { items: results ?? [], total: totalRow?.c ?? 0, page, pageSize };
}

/** همهٔ اقدام‌های ثبت‌شده برای خروجی CSV */
export async function exportAdminLogs(db: D1Database, limit = 5000): Promise<AdminLogRow[]> {
  const safeLimit = Math.min(20_000, Math.max(1, Math.floor(limit)));
  const { results } = await db
    .prepare('SELECT * FROM admin_logs ORDER BY id DESC LIMIT ?')
    .bind(safeLimit)
    .all<AdminLogRow>();
  return results ?? [];
}

/* ==========================================================================
 * ۱۷) گزارش‌های تحلیلی (فروش، کارمند، ماندگاری، منو)
 * ========================================================================== */

export type StaffSalesRow = {
  staff_id: number | null;
  staff_name: string;
  invoices: number;
  amount: number;
  points: number;
};

export type MenuItemSalesRow = { name: string; qty: number; amount: number };

export type MonthlySalesRow = { label: string; amount: number; invoices: number };

/**
 * مُدیفایر SQLite برای تبدیل زمان UTC ذخیره‌شده به «تاریخ محلی» همان منطقه.
 * مثلاً تهران → '+210 minutes'. برای گروه‌بندی روزانه در SQL استفاده می‌شود.
 */
function zoneModifier(timeZone: string): string {
  const now = new Date();
  const p = zonedParts(now, timeZone);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const offsetMinutes = Math.round((asUTC - Math.floor(now.getTime() / 60_000) * 60_000) / 60_000);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  return `${sign}${Math.abs(offsetMinutes)} minutes`;
}

export type ReportsData = {
  paymentSplit: { cash: number; card: number; online: number; total: number; unknown: number };
  voids: { count: number; amount: number };
  daily: Array<{ date: string; label: string; amount: number; invoices: number }>;
  weekly: Array<{ label: string; amount: number; invoices: number }>;
  todayTotals: { sales: number; invoices: number };
  thisMonth: { label: string; sales: number; invoices: number; customers: number; avgBasket: number };
  lastMonth: { label: string; sales: number; invoices: number; customers: number; avgBasket: number };
  growth: { salesPct: number | null; invoicesPct: number | null };
  staff: StaffSalesRow[];
  retention: {
    buyers: number;
    repeatBuyers: number;
    rate: number | null;
    newThisMonth: number;
    newLastMonth: number;
  };
  topItems: MenuItemSalesRow[];
  months: MonthlySalesRow[];
  totals: { customers: number; active: number; sleeping: number; points: number };
};

/**
 * دادهٔ صفحهٔ گزارش‌ها. تعداد کوئری‌ها ثابت و کم است (مناسب محدودیت
 * ۵۰ کوئری در هر فراخوانی Worker در پلن رایگان).
 */
export async function getReportsData(
  db: D1Database,
  settings: AppSettings,
  timeZone = DEFAULT_TIMEZONE
): Promise<ReportsData> {
  const month = jalaliMonthRangeAt(0, timeZone);
  const prevMonth = jalaliMonthRangeAt(1, timeZone);
  const r90 = zonedDayRange(timeZone, 89);
  const today = zonedDayRange(timeZone, 0);
  const day30 = zonedDayRange(timeZone, 29);
  const TZ_MODIFIER = zoneModifier(timeZone);

  const [
    thisRow,
    prevRow,
    thisCustomers,
    prevCustomers,
    staffRows,
    retentionRow,
    newThisRow,
    newPrevRow,
    itemRows,
    totalsRow,
    pointsRow,
    paymentRow,
    voidRow,
    dailyRows,
    todayRow,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS c
         FROM invoices WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?`
      )
      .bind(month.start, month.end)
      .first<{ s: number; c: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS c
         FROM invoices WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?`
      )
      .bind(prevMonth.start, prevMonth.end)
      .first<{ s: number; c: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT user_id) AS c FROM invoices
         WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?`
      )
      .bind(month.start, month.end)
      .first<{ c: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT user_id) AS c FROM invoices
         WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?`
      )
      .bind(prevMonth.start, prevMonth.end)
      .first<{ c: number }>(),
    db
      .prepare(
        `SELECT i.registered_by AS staff_id,
                COALESCE(u.name, 'ثبت سیستمی') AS staff_name,
                COUNT(*) AS invoices,
                COALESCE(SUM(i.amount), 0) AS amount,
                COALESCE(SUM(i.points_earned), 0) AS points
         FROM invoices i LEFT JOIN users u ON u.id = i.registered_by
         WHERE i.voided_at IS NULL AND i.created_at >= ? AND i.created_at < ?
         GROUP BY i.registered_by
         ORDER BY amount DESC`
      )
      .bind(month.start, month.end)
      .all<StaffSalesRow>(),
    db
      .prepare(
        `SELECT COUNT(*) AS buyers,
                SUM(CASE WHEN visits >= 2 THEN 1 ELSE 0 END) AS repeat_buyers
         FROM (
           SELECT user_id, COUNT(*) AS visits
           FROM invoices
           WHERE voided_at IS NULL AND created_at >= ?
           GROUP BY user_id
         )`
      )
      .bind(r90.start)
      .first<{ buyers: number; repeat_buyers: number | null }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM users
         WHERE role = 'customer' AND created_at >= ? AND created_at < ?`
      )
      .bind(month.start, month.end)
      .first<{ c: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM users
         WHERE role = 'customer' AND created_at >= ? AND created_at < ?`
      )
      .bind(prevMonth.start, prevMonth.end)
      .first<{ c: number }>(),
    db
      .prepare(
        `SELECT items FROM invoices
         WHERE voided_at IS NULL AND created_at >= ?
         ORDER BY id DESC LIMIT 2000`
      )
      .bind(r90.start)
      .all<{ items: string }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS all_customers,
                SUM(CASE WHEN last_visit_date IS NOT NULL
                          AND last_visit_date >= datetime('now', '-30 days') THEN 1 ELSE 0 END) AS active
         FROM users WHERE role = 'customer'`
      )
      .first<{ all_customers: number; active: number }>(),
    db
      .prepare(`SELECT COALESCE(SUM(points), 0) AS p FROM users WHERE role = 'customer'`)
      .first<{ p: number }>(),
    // تفکیک فروش بر اساس روش پرداخت (این ماه)
    db
      .prepare(
        `SELECT COALESCE(SUM(paid_cash), 0) AS cash,
                COALESCE(SUM(paid_card), 0) AS card,
                COALESCE(SUM(paid_online), 0) AS online,
                COALESCE(SUM(CASE WHEN payment_method IS NULL THEN amount ELSE 0 END), 0) AS unknown,
                COALESCE(SUM(amount), 0) AS total
         FROM invoices WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?`
      )
      .bind(month.start, month.end)
      .first<{ cash: number; card: number; online: number; unknown: number; total: number }>(),
    // فاکتورهای باطل‌شدهٔ این ماه
    db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS s
         FROM invoices WHERE voided_at IS NOT NULL AND voided_at >= ? AND voided_at < ?`
      )
      .bind(month.start, month.end)
      .first<{ c: number; s: number }>(),
    // فروش روزانه ۳۰ روز اخیر، یک کوئری با گروه‌بندی روی تاریخ محلی
    db
      .prepare(
        `SELECT date(created_at, ?) AS d,
                COALESCE(SUM(amount), 0) AS s,
                COUNT(*) AS c
         FROM invoices
         WHERE voided_at IS NULL AND created_at >= ?
         GROUP BY d ORDER BY d ASC`
      )
      .bind(TZ_MODIFIER, day30.start)
      .all<{ d: string; s: number; c: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS c
         FROM invoices WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?`
      )
      .bind(today.start, today.end)
      .first<{ s: number; c: number }>(),
  ]);

  // فاکتورهای ۶ ماه اخیر — یک کوئری گروه‌بندی‌شده روی «روز محلی» به‌جای
  // ۶ کوئری شمارشی. مرز ماه‌های شمسی در JS با تاریخ محلی تطبیق داده می‌شود
  // تا هیچ فروشی به ماه اشتباه نسبت داده نشود.
  const monthRanges = [0, 1, 2, 3, 4, 5].map((offset) => jalaliMonthRangeAt(offset, timeZone));
  const sixMonthStart = monthRanges[monthRanges.length - 1].start;
  const monthDaysRes = await db
    .prepare(
      `SELECT date(created_at, ?) AS d,
              COALESCE(SUM(amount), 0) AS s,
              COUNT(*) AS c
       FROM invoices
       WHERE voided_at IS NULL AND created_at >= ?
       GROUP BY d`
    )
    .bind(TZ_MODIFIER, sixMonthStart)
    .all<{ d: string; s: number; c: number }>();

  /** تاریخ محلی (YYYY-MM-DD) لحظهٔ شروع یک بازهٔ UTC */
  const localDateOf = (range: { startMs: number }): string => {
    const p = zonedParts(new Date(range.startMs), timeZone);
    const mm = String(p.month).padStart(2, '0');
    const dd = String(p.day).padStart(2, '0');
    return `${p.year}-${mm}-${dd}`;
  };

  const monthRows = monthRanges.map((range, index) => {
    const from = localDateOf(range);
    // پایان ماه = شروع ماه جدیدتر (برای ماه جاری: فردا)
    const to =
      index === 0
        ? '9999-12-31'
        : localDateOf(monthRanges[index - 1]);
    const inRange = (monthDaysRes.results ?? []).filter((row) => row.d >= from && row.d < to);
    return {
      s: inRange.reduce((sum, row) => sum + (row.s ?? 0), 0),
      c: inRange.reduce((sum, row) => sum + (row.c ?? 0), 0),
    };
  });

  // جمع‌بندی آیتم‌های منو در ۹۰ روز اخیر
  const itemMap = new Map<string, MenuItemSalesRow>();
  for (const row of itemRows.results ?? []) {
    const parsed = safeJsonParse<Array<{ name?: unknown; qty?: unknown; price?: unknown }>>(
      row.items,
      []
    );
    if (!Array.isArray(parsed)) continue;
    for (const item of parsed) {
      const name = String(item?.name ?? '').trim().slice(0, 60);
      if (!name) continue;
      const qty = Math.max(0, Math.floor(Number(item?.qty) || 0));
      const price = Math.max(0, Math.floor(Number(item?.price) || 0));
      const current = itemMap.get(name) ?? { name, qty: 0, amount: 0 };
      current.qty += qty;
      current.amount += qty * price;
      itemMap.set(name, current);
    }
  }

  const topItems = Array.from(itemMap.values())
    .sort((a, b) => b.qty - a.qty || b.amount - a.amount)
    .slice(0, 10);

  const thisSales = thisRow?.s ?? 0;
  const prevSales = prevRow?.s ?? 0;
  const thisCount = thisRow?.c ?? 0;
  const prevCount = prevRow?.c ?? 0;

  const pct = (current: number, previous: number): number | null => {
    if (!previous) return current > 0 ? 100 : null;
    return Math.round(((current - previous) / previous) * 1000) / 10;
  };

  const buyers = retentionRow?.buyers ?? 0;
  const repeatBuyers = retentionRow?.repeat_buyers ?? 0;

  const sleepingRow = await db
    .prepare(
      `SELECT COUNT(*) AS c FROM users u
       WHERE u.role = 'customer' AND u.last_visit_date IS NOT NULL
         AND julianday('now') - julianday(u.last_visit_date) >
             (CASE WHEN (SELECT COUNT(*) FROM invoices i
                          WHERE i.user_id = u.id AND i.voided_at IS NULL) >= ?
                     AND u.avg_visit_interval > 0
                   THEN u.avg_visit_interval ELSE ? END) + ?`
    )
    .bind(settings.churn_min_visits, CHURN_DEFAULT_INTERVAL, settings.churn_grace_days)
    .first<{ c: number }>();

  // سری روزانه: ۳۰ روز، با پر کردن روزهای بدون فروش تا نمودار پیوسته باشد
  const dayMap = new Map<string, { s: number; c: number }>();
  for (const row of dailyRows.results ?? []) {
    dayMap.set(String(row.d), { s: row.s ?? 0, c: row.c ?? 0 });
  }
  const daily = zonedDaySeries(timeZone, 30).map((day) => {
    const hit = dayMap.get(day.date);
    return {
      date: day.date,
      label: formatJalali(day.date, false),
      amount: hit?.s ?? 0,
      invoices: hit?.c ?? 0,
    };
  });

  // سری هفتگی: ۸ هفتهٔ اخیر از همان داده (بدون کوئری اضافه)
  const weekly: Array<{ label: string; amount: number; invoices: number }> = [];
  const weekCount = Math.ceil(daily.length / 7);
  for (let i = 0; i < weekCount; i += 1) {
    const end = daily.length - i * 7;
    const chunk = daily.slice(Math.max(0, end - 7), end);
    if (chunk.length === 0) continue;
    weekly.push({
      label: `${chunk[0].label} تا ${chunk[chunk.length - 1].label}`,
      amount: chunk.reduce((sum, day) => sum + day.amount, 0),
      invoices: chunk.reduce((sum, day) => sum + day.invoices, 0),
    });
  }
  weekly.reverse();

  return {
    paymentSplit: {
      cash: paymentRow?.cash ?? 0,
      card: paymentRow?.card ?? 0,
      online: paymentRow?.online ?? 0,
      unknown: paymentRow?.unknown ?? 0,
      total: paymentRow?.total ?? 0,
    },
    voids: { count: voidRow?.c ?? 0, amount: voidRow?.s ?? 0 },
    daily,
    weekly,
    todayTotals: { sales: todayRow?.s ?? 0, invoices: todayRow?.c ?? 0 },
    thisMonth: {
      label: month.label,
      sales: thisSales,
      invoices: thisCount,
      customers: thisCustomers?.c ?? 0,
      avgBasket: thisCount > 0 ? Math.round(thisSales / thisCount) : 0,
    },
    lastMonth: {
      label: prevMonth.label,
      sales: prevSales,
      invoices: prevCount,
      customers: prevCustomers?.c ?? 0,
      avgBasket: prevCount > 0 ? Math.round(prevSales / prevCount) : 0,
    },
    growth: { salesPct: pct(thisSales, prevSales), invoicesPct: pct(thisCount, prevCount) },
    staff: staffRows.results ?? [],
    retention: {
      buyers,
      repeatBuyers,
      rate: buyers > 0 ? Math.round((repeatBuyers / buyers) * 1000) / 10 : null,
      newThisMonth: newThisRow?.c ?? 0,
      newLastMonth: newPrevRow?.c ?? 0,
    },
    topItems,
    months: monthRanges.map((range, index) => ({
      label: range.label,
      amount: monthRows[index]?.s ?? 0,
      invoices: monthRows[index]?.c ?? 0,
    })),
    totals: {
      customers: totalsRow?.all_customers ?? 0,
      active: totalsRow?.active ?? 0,
      sleeping: sleepingRow?.c ?? 0,
      points: pointsRow?.p ?? 0,
    },
  };
}
