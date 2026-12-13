/** Allowlisted message categories; absent lists retain legacy all-types delivery. */
export const MESSAGE_TYPES=[
  {key:'welcome',label:'خوش‌آمدگویی',urgent:true}, {key:'birthday',label:'تولد و هدیه',urgent:true},
  {key:'otp',label:'کد ورود محرمانه'}, {key:'invoice',label:'رسید خرید مشتری'},
  {key:'referral',label:'پاداش معرفی'}, {key:'redeem',label:'تبدیل امتیاز'},
  {key:'churn',label:'یادآوری دیدار · خودکار غیرفعال'}, {key:'weather',label:'آب‌وهوا · خودکار غیرفعال'}, {key:'broadcast',label:'پیام همگانی'},
  {key:'report_invoice',label:'گزارش مدیریتی فاکتور'}, {key:'report_action',label:'گزارش عملیات'},
  {key:'report_error',label:'هشدار خطای ارسال'}, {key:'other',label:'سایر پیام‌های سیستمی'},
] as const;
export function messageCategory(type:string):string{return MESSAGE_TYPES.some(t=>t.key===type)?type:'other';}
export function channelAllows(channel:{messageTypes?:string[]},type:string):boolean{return channel.messageTypes===undefined||channel.messageTypes.includes(messageCategory(type));}
