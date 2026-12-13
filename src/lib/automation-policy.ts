/** Release policy: only birthday campaigns and registration welcomes remain automatic.
 * Operational receipts, requested OTP, explicit manual messages and bot tests are independent. */
import type {JobResult} from './jobs';
export function isDisabledJob(job:string):boolean{return ['weather','churn','monthly'].includes(job);}
export function disabledJobResult(job:string):JobResult{return {job,ok:false,sent:0,queued:0,failed:0,skipped:0,message:'AUTOMATION_DISABLED: ارسال زمان‌بندی‌شدهٔ این بخش غیرفعال است؛ فقط تولد و خوش‌آمدگویی فعال‌اند.'};}
export function isDisabledAutomaticMessage(type:string,reason:string):boolean{
  return !['manual','test'].includes(reason)&&['weather','churn','admin'].includes(type);
}
export function isActiveCron(cron:string):boolean{return ['* * * * *','30 4 * * *','0 * * * *'].includes(cron.trim().replace(/\s+/g,' '));}
