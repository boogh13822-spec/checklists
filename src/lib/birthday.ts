/** One customer's consent-aware birthday preparation; same stable event key as campaign. */
import type {AppSettings,Bindings,UserRow} from '../types';
import {generateCouponCode,sha256Hex} from './crypto';
import {loadFallbackConfig} from './fallback';
import {renderSms,sendSms} from './sms';
import {formatJalali,isValidBirthDate,normalizePhone,toGregorian,toJalali,todayISO,todayJalali,toPersianDigits,utcStamp,zonedDayRange} from './utils';
export function isBirthdayToday(date:string|null):boolean{
  if(!date||!isValidBirthDate(date))return false;
  const [gy,gm,gd]=date.split('-').map(Number),j=toJalali(gy,gm,gd),today=todayJalali();
  return j.jm===today.jm&&j.jd===today.jd;
}
export async function prepareBirthday(env:Bindings,settings:AppSettings,user:UserRow):Promise<'queued'|'existing'|'ineligible'|'failed'>{
  if(user.role!=='customer'||!user.is_active||!user.sms_opt_in||!isBirthdayToday(user.birth_date)||!/^09\d{9}$/.test(normalizePhone(user.phone)))return 'ineligible';
  if((await loadFallbackConfig(env)).deliveryMode!=='admin')return 'ineligible';
  const day=zonedDayRange();
  // Any previous queued/sent/failed/skipped copy is evidence: never auto-replay uncertainty or explicit cancellation.
  const eventKey=`campaign:birthday:${todayISO()}:${user.id}`;
  const prior=await env.DB.prepare("SELECT id FROM fallback_jobs WHERE user_id=? AND type='birthday' AND (handoff_key=? OR (created_at>=? AND created_at<?)) LIMIT 1").bind(user.id,'handoff-'+await sha256Hex(eventKey),day.start,day.end).first();
  if(prior)return 'existing';
  const today=todayJalali(),start=toGregorian(today.jy,1,1),yearStart=utcStamp(Date.UTC(start.gy,start.gm-1,start.gd)-12600000);
  // The NOT EXISTS executes under SQLite's write lock; concurrent signup/scan creates only one annual coupon.
  await env.DB.prepare(`INSERT INTO coupons(code,user_id,kind,value,reason,max_uses,expires_at)
    SELECT ?,?,'percent',?,'birthday',1,? WHERE NOT EXISTS(SELECT 1 FROM coupons WHERE user_id=? AND reason='birthday' AND created_at>=?)`)
    .bind(generateCouponCode('BD'),user.id,settings.birthday_coupon_percent,utcStamp(Date.now()+14*86400000),user.id,yearStart).run();
  const coupon=await env.DB.prepare("SELECT code,value,expires_at,is_active,used_count,max_uses FROM coupons WHERE user_id=? AND reason='birthday' AND created_at>=? ORDER BY id DESC LIMIT 1").bind(user.id,yearStart).first<{code:string;value:number;expires_at:string|null;is_active:number;used_count:number;max_uses:number}>();
  if(!coupon)return 'failed';
  const usable=!!coupon.is_active&&coupon.used_count<coupon.max_uses&&(!coupon.expires_at||Date.parse(coupon.expires_at.replace(' ','T')+'Z')>Date.now());
  const result=await sendSms(env,settings,{userId:user.id,phone:user.phone,type:'birthday',adminOnly:true,
    message:usable?renderSms(settings,'birthday',{name:user.name,coupon:coupon.code,percent:toPersianDigits(coupon.value),expiry:formatJalali(coupon.expires_at)}):`${user.name} عزیز، تولدت مبارک 🎂
از همراهی‌ات با ${settings.cafe_name} خوشحالیم؛ روزت پر از شادی!`,
    expiresAt:day.endMs,eventKey});
  return result.status==='pending'?'queued':'failed';
}
