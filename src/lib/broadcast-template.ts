/** Plain-text broadcast variables: one substitution pass, no JS/HTML evaluation or secret lookup. */
import type {AppSettings,Bindings,UserRow} from '../types';
import {tierLabel} from './db';
import {fetchWeather} from './sms';
import {daysSince,formatJalali,normalizePhone,sqliteToMs,toPersianDigits} from './utils';
export const BROADCAST_VARIABLES = [
  {key:'name',label:'نام مشتری'}, {key:'nickname',label:'لقب؛ اگر خالی باشد نام مشتری'},
  {key:'phone',label:'شمارهٔ مشتری'}, {key:'points',label:'موجودی امتیاز'},
  {key:'total_points',label:'موجودی امتیاز (همان points)'}, {key:'lifetime_points',label:'امتیاز طول عمر'},
  {key:'tier',label:'نام سطح باشگاه'}, {key:'cafe',label:'نام کافه'}, {key:'city',label:'شهر کافه'},
  {key:'weather',label:'وضعیت آب‌وهوا و شکلک'}, {key:'temp',label:'دمای هوا به سانتی‌گراد'},
  {key:'advice',label:'پیشنهاد متناسب با آب‌وهوا'},
  {key:'referral_code',label:'کد معرفی مشتری؛ در صورت نبود —'},
  {key:'last_visit',label:'تاریخ آخرین خرید به شمسی؛ در صورت نبود —'},
  {key:'last_visit_days',label:'تعداد روز از آخرین خرید؛ در صورت نبود —'},
] as const;
export type BroadcastTemplateSettings=Pick<AppSettings,'cafe_name'|'cafe_city'|'tier_labels'> & {weatherContext?:{weather:string;temp:string;advice:string}};
export type BroadcastTemplateUser=Pick<UserRow,'name'|'nickname'|'phone'|'points'|'lifetime_points'|'tier'|'referral_code'|'last_visit_date'>;
const keys=new Set<string>(BROADCAST_VARIABLES.map(x=>x.key));
const tokens=()=>/\{\{([^{}]+)\}\}|\{([^{}]+)\}/g;
export function validateBroadcastTemplate(template:string):void{
  const remainder=template.replace(tokens(),(_match,a:string|undefined,b:string|undefined)=>{
    if(!keys.has(String(a??b).trim()))throw Error('UNKNOWN_BROADCAST_VARIABLE');return '';
  });
  if(/[{}]/.test(remainder))throw Error('UNKNOWN_BROADCAST_VARIABLE');
}
export function broadcastTemplateSettings(settings:AppSettings):BroadcastTemplateSettings{
  return {cafe_name:settings.cafe_name,cafe_city:settings.cafe_city,tier_labels:{...settings.tier_labels}};
}
/** Fetch only when requested; snapshot once per new campaign, never per recipient. */
export async function prepareBroadcastTemplateSettings(env:Bindings,settings:AppSettings,template:string):Promise<BroadcastTemplateSettings>{
  validateBroadcastTemplate(template);
  const snapshot=broadcastTemplateSettings(settings);
  let needsWeather=false;
  template.replace(tokens(),(_m,a:string|undefined,b:string|undefined)=>{if(['weather','temp','advice'].includes(String(a??b).trim()))needsWeather=true;return '';});
  if(needsWeather){
    const info=await fetchWeather(env,settings);
    if(!info.ok)throw Error('BROADCAST_WEATHER_UNAVAILABLE');
    snapshot.weatherContext={weather:`${info.label} ${info.emoji}`.trim(),temp:toPersianDigits(info.temp),advice:info.advice};
  }
  return snapshot;
}
export function renderBroadcastTemplate(template:string,user:BroadcastTemplateUser,settings:BroadcastTemplateSettings):string{
  validateBroadcastTemplate(template);
  const clean=(v:unknown)=>String(v??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'');
  const number=(v:number)=>toPersianDigits(Math.max(0,Math.floor(Number(v)||0)));
  const hasVisit=sqliteToMs(user.last_visit_date)!==null;
  const vars:Record<string,string>={name:clean(user.name),nickname:clean(user.nickname?.trim()||user.name),phone:normalizePhone(user.phone),
    points:number(user.points),total_points:number(user.points),lifetime_points:number(user.lifetime_points),tier:clean(tierLabel(user.tier,settings)),
    cafe:clean(settings.cafe_name),city:clean(settings.cafe_city),referral_code:clean(user.referral_code||'—'),
    weather:clean(settings.weatherContext?.weather??'—'),temp:clean(settings.weatherContext?.temp??'—'),advice:clean(settings.weatherContext?.advice??'—'),
    last_visit:hasVisit?formatJalali(user.last_visit_date):'—',last_visit_days:hasVisit?number(daysSince(user.last_visit_date)):'—'};
  // Never substitute again inside a customer's name/nickname or any other inserted value.
  const message=template.replace(tokens(),(_match,a:string|undefined,b:string|undefined)=>vars[String(a??b).trim()]);
  if(message.length>2000)throw Error('BROADCAST_RENDER_TOO_LONG');
  return message;
}
