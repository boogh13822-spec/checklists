import {isDisabledAutomaticMessage,isDisabledJob} from './automation-policy';
/**
 * صف پایدار ارسال جایگزین: D1 outbox + lease اتمیک + waitUntil / Cron.
 * «sent» در این جدول یعنی تحویل به ادمین، نه تحویل پیامک به مشترک.
 */
import {MESSAGE_TYPES,channelAllows} from './message-routing';
import type { AppSettings, Bindings } from '../types';
import { base64ToBytes, bytesToBase64, sha256Hex } from './crypto';
import { adapters, validBotToken, validChatId, type FallbackChannel } from './fallback-adapters';
import { formatJalaliDateTime, normalizePhone } from './utils';

export type ChannelConfig = { channel: FallbackChannel; chatId: string; token: string; messageTypes?:string[] };
export type FallbackConfig = { deliveryMode?: 'admin' | 'sms'; enabled: boolean; channels: ChannelConfig[]; notifyErrors?: boolean; notifyEnabled?: boolean; notifyInvoices?: boolean; notifyActions?: boolean; configured?: true };
export type FallbackPayload = { phone: string; message: string; requestedAt: string; userId: number | null; title?: string; reason?: string; handoffRef?: string };
export type FallbackJob = {
  broadcast_id?: string|null; broadcast_status?:string|null;
  handoff_key?: string | null; manual_sent_at?: string | null; manual_sent_by?: number | null;
  id: string; channel: FallbackChannel; chat_id: string; user_id: number | null;
  type: string; payload: string; reason: string; status: string; attempts: number;
  next_at: number; expires_at: number; created_at: string; error: string | null;
  provider_id: string | null; completed_at: string | null;
};
const CONFIG_KEY = 'sms_fallback_config';

async function encryptionKey(env: Bindings): Promise<CryptoKey> {
  let bytes: Uint8Array;
  try { bytes = base64ToBytes(env.FALLBACK_ENCRYPTION_KEY ?? ''); }
  catch { throw new Error('FALLBACK_KEY_MISSING: کلید رمزنگاری Fallback معتبر نیست.'); }
  if (bytes.length !== 32) throw new Error('FALLBACK_KEY_MISSING: ابتدا Secret با نام FALLBACK_ENCRYPTION_KEY (۳۲ بایت Base64) را تنظیم کنید.');
  return crypto.subtle.importKey('raw', bytes as unknown as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env: Bindings, value: unknown, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv,
    additionalData: new TextEncoder().encode(context) }, await encryptionKey(env), new TextEncoder().encode(JSON.stringify(value)));
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ciphertext))}`;
}
export async function unseal<T>(env: Bindings, value: string, context: string): Promise<T> {
  const [version, iv, ciphertext] = value.split('.');
  if (version !== 'v1') throw new Error('INVALID_CIPHERTEXT');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(iv) as unknown as BufferSource,
    additionalData: new TextEncoder().encode(context) }, await encryptionKey(env), base64ToBytes(ciphertext) as unknown as BufferSource);
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}
export async function loadFallbackConfig(env: Bindings): Promise<FallbackConfig> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(CONFIG_KEY).first<{ value: string }>();
  if (!row) return { enabled: false, channels: [] };
  return { ...JSON.parse(row.value), configured: true } as FallbackConfig;
}
async function channelToken(env: Bindings, config: ChannelConfig): Promise<string> {
  const fromEnv = config.channel === 'telegram' ? env.TELEGRAM_BOT_TOKEN : env.BALE_BOT_TOKEN;
  if (fromEnv) return fromEnv;
  return config.token ? unseal<string>(env, config.token, `token:${config.channel}`) : '';
}
export function safeFallbackConfig(env: Bindings, config: FallbackConfig) {
  let encryptionKeyConfigured = false;
  try { encryptionKeyConfigured = base64ToBytes(env.FALLBACK_ENCRYPTION_KEY ?? '').length === 32; } catch { /* invalid key */ }
  return { deliveryMode: config.deliveryMode ?? 'sms', enabled: config.enabled, notifyEnabled: config.notifyEnabled === true,
    notifyErrors: config.notifyErrors !== false, notifyInvoices: config.notifyInvoices !== false, notifyActions: config.notifyActions !== false, encryptionKeyConfigured,
    channels: config.channels.map(c => ({ channel: c.channel, chatId: c.chatId,
      messageTypes:c.messageTypes??MESSAGE_TYPES.map(t=>t.key),hasToken: !!c.token || !!(c.channel === 'telegram' ? env.TELEGRAM_BOT_TOKEN : env.BALE_BOT_TOKEN),
      tokenSource: (c.channel === 'telegram' ? env.TELEGRAM_BOT_TOKEN : env.BALE_BOT_TOKEN) ? 'env' : c.token ? 'database' : 'none' })) };
}
export async function saveFallbackConfig(env: Bindings, body: unknown): Promise<void> {
  if (!body || typeof body !== 'object') throw new Error('تنظیمات نامعتبر است.');
  const input = body as Record<string, unknown>;
  if (typeof input.enabled !== 'boolean' || !Array.isArray(input.channels) || input.channels.length > 2) throw new Error('سوئیچ و فهرست مقصدها نامعتبر است.');
  const previous = await loadFallbackConfig(env);
  if(input.deliveryMode!==undefined && !['admin','sms'].includes(String(input.deliveryMode)))throw new Error('حالت ارسال نامعتبر است.');
  const deliveryMode=input.deliveryMode===undefined ? previous.deliveryMode ?? 'sms' : input.deliveryMode as 'admin'|'sms';
  for (const key of ['notifyEnabled','notifyInvoices','notifyActions','notifyErrors']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new Error('سوئیچ گزارش مدیریت نامعتبر است.');
  }
  const notifyErrors = input.notifyErrors === undefined ? previous.notifyErrors !== false : input.notifyErrors === true;
  const notifyEnabled = input.notifyEnabled === undefined ? previous.notifyEnabled === true : input.notifyEnabled === true;
  const notifyInvoices = input.notifyInvoices === undefined ? previous.notifyInvoices !== false : input.notifyInvoices === true;
  const notifyActions = input.notifyActions === undefined ? previous.notifyActions !== false : input.notifyActions === true;
  if (notifyEnabled && !notifyInvoices && !notifyActions) throw new Error('حداقل یک نوع گزارش مدیریت را انتخاب کنید.');
  const channels: ChannelConfig[] = [];
  for (const item of input.channels) {
    if (!item || typeof item !== 'object') throw new Error('مقصد نامعتبر است.');
    const c = item as Record<string, unknown>;
    if (c.channel !== 'telegram' && c.channel !== 'bale') throw new Error('فقط تلگرام و بله پشتیبانی می‌شوند.');
    if (channels.some(x => x.channel === c.channel)) throw new Error('کانال تکراری است.');
    if (typeof c.chatId !== 'string' || !validChatId(c.chatId.trim())) throw new Error('Chat ID باید عدد معتبر یا نام کانال با @ باشد.');
    if (c.token !== undefined && typeof c.token !== 'string') throw new Error('توکن نامعتبر است.');
    const token = String(c.token ?? '').trim();
    if (token && (c.channel === 'telegram' ? env.TELEGRAM_BOT_TOKEN : env.BALE_BOT_TOKEN)) throw new Error('توکن از Secret ورکر خوانده می‌شود؛ تغییر آن را از همان بخش انجام دهید.');
    if (token && !validBotToken(token)) throw new Error('قالب توکن نامعتبر است.');
    const old = previous.channels.find(x => x.channel === c.channel);
    const encrypted = c.clearToken === true ? '' : token ? await seal(env, token, `token:${c.channel}`) : old?.token ?? '';
    if(c.messageTypes!==undefined&&(!Array.isArray(c.messageTypes)||c.messageTypes.some(t=>typeof t!=='string'||!MESSAGE_TYPES.some(v=>v.key===t))||new Set(c.messageTypes).size!==c.messageTypes.length))throw Error('نوع پیام‌های مقصد نامعتبر است.');
    const candidate: ChannelConfig = { channel: c.channel, chatId: c.chatId.trim(), token: encrypted,messageTypes:c.messageTypes===undefined?old?.messageTypes:c.messageTypes as string[] };
    if ((input.enabled || notifyEnabled || deliveryMode==='admin') && !validBotToken(await channelToken(env, candidate))) throw new Error('برای هر مقصد انتخاب‌شده یک توکن معتبر لازم است.');
    channels.push(candidate);
  }
  if (input.enabled || notifyEnabled || deliveryMode==='admin') {
    await encryptionKey(env);
    if (!channels.length) throw new Error('حداقل یک مقصد انتخاب کنید.');
  }
  if(deliveryMode==='admin')for(const type of MESSAGE_TYPES.filter(t=>!t.key.startsWith('report_')&&!isDisabledJob(t.key))){if(!channels.some(c=>channelAllows(c,type.key)))throw Error('برای «'+type.label+'» حداقل یک مقصد انتخاب کنید تا پیام مشتری بی‌صدا حذف نشود.');}
  // Single atomic setting write: validation errors never partially update the config.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .bind(CONFIG_KEY, JSON.stringify({ deliveryMode, enabled: input.enabled, channels, notifyErrors, notifyEnabled, notifyInvoices, notifyActions })),
    // Pending work for removed destinations must not be sent or kept indefinitely.
    env.DB.prepare(`UPDATE fallback_jobs SET status='skipped',error='CONFIG_CHANGED: مقصد حذف یا مسیر خاموش شد.',
      payload=CASE WHEN type='otp' THEN '' ELSE payload END,completed_at=datetime('now')
      WHERE status='pending' AND (
        NOT EXISTS (SELECT 1 FROM json_each(?) WHERE json_extract(value,'$.channel')=fallback_jobs.channel AND json_extract(value,'$.chatId')=fallback_jobs.chat_id)
        OR (reason NOT IN ('test','event','manual','admin_handoff') AND ?=0)
        OR (reason='event' AND type!='report_error' AND (?=0 OR (type='report_invoice' AND ?=0) OR (type='report_action' AND ?=0)))
        OR (type='report_error' AND ?=0) OR (reason='admin_handoff' AND ?!='admin'))`)
      .bind(JSON.stringify(channels), input.enabled ? 1 : 0, notifyEnabled ? 1 : 0, notifyInvoices ? 1 : 0, notifyActions ? 1 : 0, notifyErrors ? 1 : 0,deliveryMode),
    env.DB.prepare(`UPDATE fallback_jobs SET status='skipped',error='ROUTE_CHANGED: نوع پیام از این مقصد برداشته شد.',completed_at=datetime('now'),payload=CASE WHEN type='otp' THEN '' ELSE payload END WHERE status='pending' AND reason NOT IN ('test','manual') AND NOT EXISTS(SELECT 1 FROM json_each(?) c WHERE json_extract(c.value,'$.channel')=fallback_jobs.channel AND json_extract(c.value,'$.chatId')=fallback_jobs.chat_id AND (json_type(c.value,'$.messageTypes') IS NULL OR EXISTS(SELECT 1 FROM json_each(json_extract(c.value,'$.messageTypes')) t WHERE t.value=CASE WHEN fallback_jobs.type IN (${MESSAGE_TYPES.filter(t=>t.key!=='other').map(t=>"'"+t.key+"'").join(',')}) THEN fallback_jobs.type ELSE 'other' END)))`).bind(JSON.stringify(channels)),
    env.DB.prepare("UPDATE broadcasts SET status='cancelled',owner=NULL,error='CONFIG_CHANGED',updated_at=datetime('now') WHERE status IN ('running','paused') AND (?!='admin' OR destinations!=?)").bind(deliveryMode,JSON.stringify(channels.map(x=>({channel:x.channel,chatId:x.chatId})).sort((a,b)=>a.channel.localeCompare(b.channel)))),
    env.DB.prepare("UPDATE fallback_jobs SET status='skipped',error='BROADCAST_CANCELLED: تغییر مسیر',completed_at=datetime('now') WHERE status='pending' AND broadcast_id IN (SELECT id FROM broadcasts WHERE status='cancelled')"),
    env.DB.prepare("UPDATE invoice_receipts SET status='cancelled',owner=NULL,error='MODE_CHANGED' WHERE status IN ('pending','held','processing') AND ?!='admin'").bind(deliveryMode),
  ]);
}

/** Probe existing encrypted/env credentials without creating any message job. */
export async function diagnoseFallback(env: Bindings, channel: FallbackChannel) {
  const config = await loadFallbackConfig(env);
  const destination = config.channels.find(c => c.channel === channel);
  if (!destination) throw new Error('CHANNEL_NOT_CONFIGURED');
  const token = await channelToken(env, destination);
  if (!validBotToken(token) || !validChatId(destination.chatId)) throw new Error('INVALID_CONFIG');
  return adapters[channel].diagnose(token, destination.chatId);
}

export function smsPanelActive(env: Bindings, settings: AppSettings): boolean {
  if (settings.sms_enabled === 0 || settings.sms_provider === 'console') return false;
  const key = settings.sms_provider === 'smsir' ? env.SMSIR_API_KEY : env.KAVENEGAR_API_KEY;
  return !!(key || settings.sms_api_key).trim() && (settings.sms_provider !== 'smsir' || !!(env.SMS_SENDER || settings.sms_sender).trim());
}

export async function enqueueFallback(env: Bindings, params: { phone: string; message: string; userId: number | null; type: string; expiresAt?: number; eventKey?: string; title?: string; receiptGuard?: {invoiceId:number;owner:string}; broadcastGuard?: {id:string;owner:string} },
  reason: 'inactive' | 'primary_failed' | 'test' | 'event' | 'manual' | 'admin_handoff', testChannel?: FallbackChannel): Promise<string[]> {
  if(isDisabledAutomaticMessage(params.type,reason))return [];
  const config = await loadFallbackConfig(env);
  if (reason==='admin_handoff' ? config.deliveryMode!=='admin' : params.type === 'report_error' ? config.notifyErrors === false : reason === 'event' ? (!config.notifyEnabled || (params.type === 'report_invoice' ? config.notifyInvoices === false : config.notifyActions === false)) : (!config.enabled && reason !== 'test' && reason !== 'manual')) return [];
  const phone = normalizePhone(params.phone);
  if ((reason !== 'event' && reason !== 'manual' && !/^09\d{9}$/.test(phone)) || (phone && !/^09\d{9}$/.test(phone)) || !params.message.trim()) throw new Error('INVALID_FALLBACK_MESSAGE');
  if (params.message.length > 2000) throw new Error('MESSAGE_TOO_LONG');
  const selected = config.channels.filter(c => (!testChannel || c.channel === testChannel) && (reason==='test'||reason==='manual'||channelAllows(c,params.type)));
  if (!selected.length) { if(params.type.startsWith('report_')) return []; throw new Error('هیچ مقصد ذخیره‌شده‌ای انتخاب نشده است.'); }
  const now = Date.now();
  const ids: string[] = [];
  const bindings: (string | number | null)[] = [];
  const rows: string[] = [];
  const handoffKey = phone && params.type!=='otp' && !params.type.startsWith('report_') && reason!=='test' ? (params.eventKey ? 'handoff-'+await sha256Hex(params.eventKey) : 'handoff-'+crypto.randomUUID()) : null;
  // Encrypt payload too: OTP and customer content must not be plaintext in D1.
  for (const c of selected) {
    if (!validChatId(c.chatId) || !validBotToken(await channelToken(env, c))) throw new Error('تنظیمات مقصد کامل نیست.');
    const id = params.eventKey ? 'event-' + await sha256Hex(params.eventKey + ':' + c.channel + ':' + c.chatId) : crypto.randomUUID();
    const payload = await seal(env, { phone, message: params.message, requestedAt: new Date(now).toISOString(), userId: params.userId, title: params.title, reason, handoffRef: handoffKey?.slice(-12) }, `job:${id}`);
    rows.push('SELECT ? AS id,? AS channel,? AS chat_id,? AS user_id,? AS type,? AS payload,? AS reason,? AS next_at,? AS expires_at,? AS handoff_key,? AS broadcast_id');
    bindings.push(id, c.channel, c.chatId, params.userId, params.type, payload, reason, now, Math.min(now + (params.type === 'otp' ? 110_000 : params.broadcastGuard ? 7*86_400_000 : 86_400_000), params.expiresAt ?? Infinity),handoffKey,params.broadcastGuard?.id??null);
    ids.push(id);
  }
  // One SQL statement admits all selected channels or none, even under concurrency.
  const insert = env.DB.prepare(`INSERT OR IGNORE INTO fallback_jobs(id,channel,chat_id,user_id,type,payload,reason,next_at,expires_at,handoff_key,broadcast_id)
    SELECT * FROM (${rows.join(' UNION ALL ')}) WHERE (SELECT COUNT(*) FROM fallback_jobs WHERE status IN ('pending','processing')) <= ? ${reason==='admin_handoff'?"AND COALESCE(json_extract((SELECT value FROM settings WHERE key=?),'$.deliveryMode'),'sms')='admin'":''} ${params.receiptGuard?"AND EXISTS(SELECT 1 FROM invoice_receipts WHERE invoice_id=? AND status='processing' AND owner=?)":''} ${params.broadcastGuard?"AND EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND owner=? AND status='running' AND expires_at>?) AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='customer' AND is_active=1 AND sms_opt_in=1)":''}`)
    .bind(...bindings, (params.broadcastGuard?200:['otp','welcome','birthday'].includes(params.type)?1000:900) - ids.length,...(reason==='admin_handoff'?['sms_fallback_config']:[]),...(params.receiptGuard?[params.receiptGuard.invoiceId,params.receiptGuard.owner]:[]),...(params.broadcastGuard?[params.broadcastGuard.id,params.broadcastGuard.owner,now,params.userId]:[]));
  const inserted = params.type === 'otp' && params.userId !== null
    ? (await env.DB.batch([
      env.DB.prepare(`UPDATE fallback_jobs SET status='skipped',error='SUPERSEDED: کد جدید درخواست شد.',payload='',completed_at=datetime('now')
        WHERE type='otp' AND user_id=? AND status='pending'`).bind(params.userId), insert,
    ]))[1]
    : await insert.run();
  if (inserted.meta.changes !== ids.length) {
    if (!params.eventKey) throw new Error('QUEUE_FULL');
    // Distinguish a deduplicated event from a full queue: never silently lose a new report.
    const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM fallback_jobs WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).first<{ n: number }>();
    if (count?.n !== ids.length) throw new Error('QUEUE_FULL');
  }
  return ids;
}

/** No raw provider text, credentials, customer body or OTP in error notices. */
export async function enqueueDeliveryAlert(env: Bindings, reference: string, code: string, failedChannel?: FallbackChannel): Promise<string[]> {
  const safeCode = /^[A-Z_]{3,40}$/.test(code) ? code : 'DELIVERY_FAILED';
  return enqueueFallback(env,{phone:'',userId:null,type:'report_error',title:'هشدار خطای ارسال',
    eventKey:'delivery-error:'+reference,
    message:`خطای ارسال ${failedChannel === 'telegram' ? 'تلگرام' : failedChannel === 'bale' ? 'بله' : 'پیامک'}\nکد: ${safeCode}\nپیگیری: ${reference}\nجزئیات و وضعیت هر مقصد در پنل پیام‌های ادمین ثبت شده است. پیام اصلی خودکار تکرار نشده است.`,
  },'event',failedChannel ? failedChannel === 'telegram' ? 'bale' : 'telegram' : undefined);
}

export function formatFallbackMessage(p: FallbackPayload, type: string): string {
  if (type === 'manual') return [p.title || 'پیام دستی مدیر', `زمان: ${formatJalaliDateTime(p.requestedAt)}`,p.phone ? `شمارهٔ مرتبط:\n${p.phone}` : '',p.message].filter(Boolean).join('\n\n');
  if (type.startsWith('report_')) return [p.title || 'گزارش مدیریت', `زمان: ${formatJalaliDateTime(p.requestedAt)}`, p.phone ? `شماره مشتری:\n${p.phone}` : '', p.message].filter(Boolean).join('\n\n');
  return ['☕ آمادهٔ ارسال به مشتری | فقط برای ادمین',
    'شماره را کپی کنید و فقط متن زیرِ «پیام مشتری» را برای او بفرستید. رسیدن به ادمین به معنی ارسال به مشتری نیست.',
    p.reason === 'primary_failed' ? '⚠️ ارسال اصلی پیامک ناموفق بود؛ رسیدن این پیام به ادمین، تحویل پیامک به مشتری نیست.' : '',
    p.handoffRef ? `پیگیری کار (در هر دو پیام‌رسان یکسان): ${p.handoffRef}` : '', `شماره مشترک:\n${p.phone}`, `زمان درخواست: ${formatJalaliDateTime(p.requestedAt)}`,
    `نوع: ${{welcome:'خوش‌آمد',invoice:'رسید خرید',birthday:'تولد',churn:'یادآوری حضور',weather:'آب‌وهوا',referral:'معرفی',otp:'کد ورود',redeem:'تبدیل امتیاز',admin:'تست اتصال',broadcast:'پیام همگانی'}[type] || type}`, p.userId !== null ? `شناسه کاربر: ${p.userId}` : '',
    type === 'otp' ? '⚠️ کد ورود محرمانه است؛ حداکثر تا ۲ دقیقه پس از درخواست معتبر است. در کانال عمومی نفرستید.' : '',
    `──── پیام مشتری ────\n${p.message}\n──── پایان متن مشتری ────`].filter(Boolean).join('\n\n');
}

/** One job per invocation; global lease prevents parallel sends and limits to <=20/min. */
export async function processFallbackQueue(env: Bindings, maintenance = false): Promise<boolean> {
  const now = Date.now();
  const owner = crypto.randomUUID();
  const config = await loadFallbackConfig(env);
  // No background D1 writes for installations not using this feature.
  if (!config.configured) return false;
  // Request wake-ups must not burn the D1 write quota when there is no due work.
  // Cron still performs expiry/stale-lease/retention maintenance without pending jobs.
  if (!maintenance) {
    const due = await env.DB.prepare("SELECT id FROM fallback_jobs WHERE status='pending' AND next_at<=? LIMIT 1").bind(now).first();
    if (!due) return false;
  }
  const lease = await env.DB.prepare('UPDATE fallback_dispatch SET until_ms=?,owner=? WHERE id=1 AND until_ms<=? RETURNING id')
    .bind(now + 45_000, owner, now).first();
  if (!lease) return false;
  try {
    await env.DB.prepare(`DELETE FROM fallback_jobs WHERE status NOT IN ('pending','processing') AND created_at<datetime('now','-30 days')`).run();
    await env.DB.prepare(`UPDATE fallback_jobs SET payload='' WHERE type='otp' AND payload!='' AND expires_at<=?`).bind(now).run();
    await env.DB.prepare(`UPDATE fallback_jobs SET status='failed',error='DELIVERY_UNKNOWN: پردازش قبلی متوقف شد؛ احتمال تحویل نامشخص است.',completed_at=datetime('now')
      WHERE status='processing' AND locked_at<?`).bind(now - 45_000).run();
    await env.DB.prepare(`UPDATE fallback_jobs SET status=CASE WHEN type IN ('weather','churn','admin') AND reason NOT IN ('manual','test') THEN 'skipped' ELSE 'expired' END,error=CASE WHEN type IN ('weather','churn','admin') AND reason NOT IN ('manual','test') THEN 'AUTOMATION_DISABLED: ارسال خودکار این بخش لغو شد.' ELSE 'EXPIRED: مهلت ارسال تمام شد.' END,payload=CASE WHEN type='otp' THEN '' ELSE payload END,completed_at=datetime('now')
      WHERE status='pending' AND (expires_at<=? OR (type IN ('weather','churn','admin') AND reason NOT IN ('manual','test')))`).bind(now).run();
    const job = await env.DB.prepare(`UPDATE fallback_jobs SET status='processing',locked_at=?,attempts=attempts+1
      WHERE id=(SELECT id FROM fallback_jobs WHERE status='pending' AND next_at<=? AND channel NOT IN (SELECT channel FROM fallback_channel_limits WHERE until_ms>?) ORDER BY CASE WHEN type='otp' THEN 0 WHEN type IN ('birthday','welcome') THEN 1 WHEN reason='test' THEN 2 WHEN type='report_error' THEN 3 WHEN broadcast_id IS NOT NULL THEN 6 WHEN reason='event' THEN 5 ELSE 4 END,next_at,rowid LIMIT 1)
      AND status='pending' RETURNING *`).bind(now, now, now).first<FallbackJob>();
    if (!job) return false;
    let status = 'failed', error: string | null = null, providerId: string | null = null;
    let nextAt = now;
    try {
      const channel = config.channels.find(c => c.channel === job.channel && c.chatId === job.chat_id);
      const { loadSettings } = await import('./settings');
      const settings = job.reason === 'inactive' ? await loadSettings(env, true) : null;
      const bulk=job.broadcast_id?await env.DB.prepare('SELECT status FROM broadcasts WHERE id=?').bind(job.broadcast_id).first<{status:string}>():null;
      const recipient=job.broadcast_id&&job.user_id?await env.DB.prepare("SELECT is_active,sms_opt_in FROM users WHERE id=? AND role='customer'").bind(job.user_id).first<{is_active:number;sms_opt_in:number}>():null;
      if(job.broadcast_id&&(!bulk||['cancelled','expired'].includes(bulk.status)||!recipient?.is_active||!recipient.sms_opt_in)){
        status='skipped';error='BROADCAST_CANCELLED_OR_OPT_OUT: پیام همگانی لغو یا رضایت مشتری تغییر کرده است.';
      }else if (isDisabledAutomaticMessage(job.type,job.reason)||!channel || (!['test','manual'].includes(job.reason)&&!channelAllows(channel,job.type)) || (job.reason === 'admin_handoff' ? config.deliveryMode!=='admin' : job.type === 'report_error' ? config.notifyErrors === false : job.reason === 'event' ? (!config.notifyEnabled || (job.type === 'report_invoice' ? config.notifyInvoices === false : config.notifyActions === false)) : (!config.enabled && job.reason !== 'test' && job.reason !== 'manual')) || (job.reason === 'inactive' && settings && smsPanelActive(env, settings))) {
        status = 'skipped'; error = 'CONFIG_CHANGED: مسیر جایگزین خاموش یا مقصد/پنل اصلی تغییر کرده است.';
      } else if (job.expires_at <= Date.now() + 12_000) {
        status = 'expired'; error = 'EXPIRED';
      } else {
        const token = await channelToken(env, channel);
        if (!validBotToken(token)) throw new Error('INVALID_TOKEN');
        const payload = await unseal<FallbackPayload>(env, job.payload, `job:${job.id}`);
        const result = await adapters[job.channel].send(token, job.chat_id, formatFallbackMessage(payload, job.type));
        if (result.ok) { status = 'sent'; providerId = result.messageId; }
        else {
          error = result.error;
          if (result.retryAfter) {
            nextAt = Date.now() + Math.max(3000, result.retryAfter * 1000);
            await env.DB.prepare('UPDATE fallback_channel_limits SET until_ms=? WHERE channel=?').bind(nextAt, job.channel).run();
            if (job.attempts < 3 && nextAt < job.expires_at - 12_000) status = 'pending';
            else error = 'RATE_LIMITED: سقف تلاش یا مهلت ارسال تمام شد؛ پیام ارسال نشد.';
          }
        }
      }
    } catch {
      error = 'CONFIG_OR_KEY_ERROR: توکن یا کلید رمزنگاری در دسترس/معتبر نیست.';
    }
    await env.DB.prepare(`UPDATE fallback_jobs SET status=?,error=?,provider_id=?,next_at=?,
      payload=CASE WHEN type='otp' AND ?!='pending' THEN '' ELSE payload END,
      completed_at=CASE WHEN ?='pending' THEN NULL ELSE datetime('now') END WHERE id=? AND status='processing'`)
      .bind(status, error, providerId, nextAt, status, status, job.id).run();
    if (status === 'failed' && job.type !== 'report_error') {
      // One bounded cross-channel alert; never replay the original and never recurse.
      const code = /^[A-Z_]{3,40}:/.exec(error ?? '')?.[0].slice(0,-1) ?? 'DELIVERY_FAILED';
      try {
        await env.DB.prepare('INSERT INTO admin_logs(admin_id,admin_name,action,target_type,target_id,details) VALUES(NULL,?,?,?,?,?)')
          .bind('سیستم','fallback_delivery_failed','messenger',job.id,job.channel + ': ' + code).run();
        await enqueueDeliveryAlert(env,'job:'+job.id+':'+now,code,job.channel);
      } catch { console.error('DELIVERY_ALERT_QUEUE_FAILED', job.id); }
    }
    // OTP body never appears in history, even while pending.
    return true;
  } finally {
    await env.DB.prepare('UPDATE fallback_dispatch SET until_ms=?,owner=NULL WHERE id=1 AND owner=?')
      .bind(Date.now() + 3000, owner).run();
  }
}
export async function fallbackHistory(env: Bindings, page = 1, status = '', channel = '', handoff = '') {
  page = Math.max(1, Math.min(10000, Math.floor(page) || 1));
  const where: string[] = ['1=1']; const binds: (string|number)[] = [];
  if (['pending','processing','sent','failed','skipped','expired'].includes(status)) { where.push('status=?'); binds.push(status); }
  if (['telegram','bale'].includes(channel)) { where.push('channel=?'); binds.push(channel); }
  const liveBulk="NOT EXISTS(SELECT 1 FROM broadcasts b WHERE b.id=fallback_jobs.broadcast_id AND b.status IN ('cancelled','expired'))";
  if(handoff==='todo'){where.push(liveBulk);where.push("handoff_key IS NOT NULL AND manual_sent_at IS NULL AND expires_at>? AND status NOT IN ('expired','skipped')");binds.push(Date.now());}
  if(handoff==='done')where.push('manual_sent_at IS NOT NULL');
  const filter = where.join(' AND ');
  const { results } = await env.DB.prepare(`SELECT fallback_jobs.*,(SELECT status FROM broadcasts b WHERE b.id=fallback_jobs.broadcast_id) AS broadcast_status FROM fallback_jobs WHERE ${filter} ORDER BY created_at DESC,id DESC LIMIT 30 OFFSET ?`)
    .bind(...binds, (page - 1) * 30).all<FallbackJob>();
  const count = await env.DB.prepare(`SELECT COUNT(*) AS n FROM fallback_jobs WHERE ${filter}`).bind(...binds).first<{ n: number }>();
  const items = await Promise.all((results ?? []).map(async job => {
    let content: FallbackPayload | null = null;
    if (job.type !== 'otp' && job.payload) {
      try { content = await unseal<FallbackPayload>(env, job.payload, `job:${job.id}`); } catch { /* key unavailable */ }
    }
    const { payload, ...safe } = job;
    return { ...safe, content };
  }));
  const { results: counts } = await env.DB.prepare('SELECT status,COUNT(*) AS n FROM fallback_jobs GROUP BY status').all<{ status: string; n: number }>();
  const stats = Object.fromEntries((counts ?? []).map(c => [c.status, c.n]));
  const manual=await env.DB.prepare("SELECT COUNT(DISTINCT handoff_key) AS n FROM fallback_jobs WHERE handoff_key IS NOT NULL AND manual_sent_at IS NULL AND expires_at>? AND status NOT IN ('expired','skipped') AND "+liveBulk).bind(Date.now()).first<{n:number}>();
  return { items, total: count?.n ?? 0, page, stats, manualTodo:manual?.n ?? 0 };
}

/** Bounded idle recovery: two sends per minute, while hour-boundary maintenance retains its budget. */
export async function drainFallbackQueue(env: Bindings): Promise<void> {
  if (await processFallbackQueue(env, true)) {
    await new Promise(resolve => setTimeout(resolve, 3100));
    await processFallbackQueue(env);
  }
}

/** Explicit admin retry; uncertain delivery always requires separate consent. OTP is never replayed. */
export async function retryFallbackJob(env: Bindings, id: string, confirmDuplicateRisk = false): Promise<{ previousAttempts: number; previousError: string | null }> {
  const job = await env.DB.prepare('SELECT * FROM fallback_jobs WHERE id=?').bind(id).first<FallbackJob>();
  if (!job) throw new Error('NOT_FOUND');
  if(isDisabledAutomaticMessage(job.type,job.reason))throw Error('AUTOMATION_DISABLED');
  if (job.type === 'otp') throw new Error('OTP_NO_REPLAY');
  if (job.status !== 'failed' || job.expires_at <= Date.now() + 12_000) throw new Error('NOT_RETRYABLE');
  const certain = /^(INVALID_TOKEN|INVALID_CHAT|FORBIDDEN|CONFIG_OR_KEY_ERROR|RATE_LIMITED):/.test(job.error ?? '');
  if (!certain && !confirmDuplicateRisk) throw new Error('CONFIRM_DUPLICATE_RISK');
  if(job.broadcast_id){
    const allowed=await env.DB.prepare(`SELECT b.id FROM broadcasts b JOIN users u ON u.id=? WHERE b.id=? AND b.status NOT IN ('cancelled','expired') AND b.expires_at>? AND u.role='customer' AND u.is_active=1 AND u.sms_opt_in=1`).bind(job.user_id,job.broadcast_id,Date.now()).first();
    if(!allowed)throw Error('CONFIG_CHANGED');
  }
  const config = await loadFallbackConfig(env);
  const channel = config.channels.find(c => c.channel === job.channel && c.chatId === job.chat_id);
  if (!channel || (!['test','manual'].includes(job.reason)&&!channelAllows(channel,job.type)) || (job.reason === 'admin_handoff' ? config.deliveryMode!=='admin' : job.type === 'report_error' ? config.notifyErrors === false : job.reason === 'event' ? (!config.notifyEnabled || (job.type === 'report_invoice' ? config.notifyInvoices === false : config.notifyActions === false)) : (!config.enabled && job.reason !== 'test' && job.reason !== 'manual')))
    throw new Error('CONFIG_CHANGED');
  if (!validBotToken(await channelToken(env, channel))) throw new Error('INVALID_TOKEN');
  await unseal<FallbackPayload>(env, job.payload, `job:${job.id}`);
  const changed = await env.DB.prepare(`UPDATE fallback_jobs SET status='pending',attempts=0,next_at=?,locked_at=NULL,error=NULL,completed_at=NULL
    WHERE id=? AND status='failed' AND expires_at>? RETURNING id`).bind(Date.now(), id, Date.now() + 12_000).first();
  if (!changed) throw new Error('NOT_RETRYABLE');
  return { previousAttempts: job.attempts, previousError: job.error };
}

/** Human declaration, NOT provider delivery receipt. Both channel copies share one handoff. */
export async function markManualSent(env: Bindings,id:string,actor:number):Promise<void>{
  const job=await env.DB.prepare('SELECT * FROM fallback_jobs WHERE id=?').bind(id).first<FallbackJob>();
  if(!job || job.type==='otp' || job.type.startsWith('report_') || job.reason==='test')throw Error('NOT_MANUAL_CUSTOMER_MESSAGE');
  const content=await unseal<FallbackPayload>(env,job.payload,'job:'+job.id);
  if(!/^09\d{9}$/.test(content.phone) || !content.message)throw Error('NOT_MANUAL_CUSTOMER_MESSAGE');
  await env.DB.prepare("UPDATE fallback_jobs SET manual_sent_at=datetime('now'),manual_sent_by=? WHERE manual_sent_at IS NULL AND "+(job.handoff_key?'handoff_key=?':'id=?'))
    .bind(actor,job.handoff_key || job.id).run();
}
