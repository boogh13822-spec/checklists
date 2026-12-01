/** Admin-only bulk handoff. Immutable encrypted draft + stable event keys; never customer SMS. */
import type {Bindings,UserRow} from '../types';
import {safeFallbackConfig,enqueueFallback,loadFallbackConfig,seal,unseal} from './fallback';
import {normalizePhone} from './utils';
import {loadSettings} from './settings';
import {prepareBroadcastTemplateSettings,renderBroadcastTemplate,validateBroadcastTemplate,type BroadcastTemplateSettings} from './broadcast-template';
type BroadcastBody={message:string;templateVersion?:1;settings?:BroadcastTemplateSettings};
export type Broadcast={id:string;created_by:number;message:string;destinations:string;status:string;max_user_id:number;audience:number;cursor:number;queued:number;skipped:number;error:string|null;owner:string|null;until_ms:number;expires_at:number;created_at:string;updated_at:string};
const destinations=(c:Awaited<ReturnType<typeof loadFallbackConfig>>)=>JSON.stringify(c.channels.map(x=>({channel:x.channel,chatId:x.chatId})).sort((a,b)=>a.channel.localeCompare(b.channel)));
export async function broadcastAudience(env:Bindings){
  const row=await env.DB.prepare(`SELECT COALESCE(MAX(id),0) AS maxId,COUNT(*) AS customers,
    COALESCE(SUM(CASE WHEN is_active=1 AND sms_opt_in=1 THEN 1 ELSE 0 END),0) AS eligible FROM users WHERE role='customer'`).first<{maxId:number;customers:number;eligible:number}>();
  return row??{maxId:0,customers:0,eligible:0};
}
export async function createBroadcast(env:Bindings,actor:number,input:unknown):Promise<{id:string;duplicate:boolean}>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('INVALID_BROADCAST');
  const b=input as Record<string,unknown>;
  if(b.confirmAdminOnly!==true||b.confirmAudience!==true||typeof b.requestId!=='string'||!/^bulk-[a-zA-Z0-9-]{16,70}$/.test(b.requestId)||typeof b.message!=='string')throw Error('INVALID_BROADCAST');
  const message=b.message.trim();
  if(!message||message.length>1500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message))throw Error('INVALID_BROADCAST');
  const existing=await env.DB.prepare('SELECT * FROM broadcasts WHERE id=?').bind(b.requestId).first<Broadcast>();
  if(existing){
    if(existing.created_by!==actor||(await unseal<{message:string}>(env,existing.message,'broadcast:'+existing.id)).message!==message)throw Error('REQUEST_ID_CONFLICT');
    return {id:existing.id,duplicate:true};
  }
  validateBroadcastTemplate(message);
  const config=await loadFallbackConfig(env);
  if(config.deliveryMode!=='admin'||!config.channels.length)throw Error('ADMIN_MODE_REQUIRED');
  if(!safeFallbackConfig(env,config).encryptionKeyConfigured||config.channels.some(c=>!c.token&&!(c.channel==='telegram'?env.TELEGRAM_BOT_TOKEN:env.BALE_BOT_TOKEN)))throw Error('ADMIN_MODE_REQUIRED');
  const audience=await broadcastAudience(env);
  if(!audience.eligible)throw Error('EMPTY_AUDIENCE');
  const settings=await prepareBroadcastTemplateSettings(env,await loadSettings(env,true),message);
  const encrypted=await seal(env,{message,templateVersion:1,settings} satisfies BroadcastBody,'broadcast:'+b.requestId);
  // Admission limit is enforced under the write lock, not by a stale preflight count.
  await env.DB.prepare(`INSERT OR IGNORE INTO broadcasts(id,created_by,message,destinations,max_user_id,audience,expires_at)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM broadcasts WHERE status IN ('running','paused'))<3
    AND COALESCE(json_extract((SELECT value FROM settings WHERE key='sms_fallback_config'),'$.deliveryMode'),'sms')='admin'`)
    .bind(b.requestId,actor,encrypted,destinations(config),audience.maxId,audience.eligible,Date.now()+7*86400000).run();
  const saved=await env.DB.prepare('SELECT * FROM broadcasts WHERE id=?').bind(b.requestId).first<Broadcast>();
  if(!saved)throw Error('BROADCAST_CAPACITY_OR_MODE');
  if(saved.created_by!==actor||(await unseal<{message:string}>(env,saved.message,'broadcast:'+saved.id)).message!==message)throw Error('REQUEST_ID_CONFLICT');
  return {id:saved.id,duplicate:false};
}
export async function listBroadcasts(env:Bindings){
  const rows=await env.DB.prepare(`SELECT id,created_by,status,audience,cursor,queued,skipped,error,expires_at,created_at,updated_at,(SELECT COUNT(*) FROM campaign_issues e WHERE e.job='broadcast:'||broadcasts.id) AS template_issues FROM broadcasts ORDER BY created_at DESC,id DESC LIMIT 20`).all<Pick<Broadcast,'id'|'created_by'|'status'|'audience'|'cursor'|'queued'|'skipped'|'error'|'expires_at'|'created_at'|'updated_at'> & {template_issues:number}>();
  const audience=await broadcastAudience(env);
  const delivery=await env.DB.prepare(`SELECT broadcast_id,status,COUNT(*) AS n FROM fallback_jobs WHERE broadcast_id IN
    (SELECT id FROM broadcasts ORDER BY created_at DESC,id DESC LIMIT 20) GROUP BY broadcast_id,status`).all<{broadcast_id:string;status:string;n:number}>();
  return {items:(rows.results??[]).map(row=>({...row,delivery:Object.fromEntries((delivery.results??[]).filter(x=>x.broadcast_id===row.id).map(x=>[x.status,x.n]))})),audience};
}
export async function stopBroadcast(env:Bindings,id:string,actor:number):Promise<void>{
  const row=await env.DB.prepare('SELECT id FROM broadcasts WHERE id=?').bind(id).first();if(!row)throw Error('NOT_FOUND');
  await env.DB.batch([
    env.DB.prepare("UPDATE broadcasts SET status='cancelled',owner=NULL,until_ms=0,error='CANCELLED_BY_ADMIN',updated_at=datetime('now') WHERE id=? AND status!='cancelled'").bind(id),
    env.DB.prepare("UPDATE fallback_jobs SET status='skipped',error='BROADCAST_CANCELLED: لغو صریح مدیر',completed_at=datetime('now') WHERE broadcast_id=? AND status='pending'").bind(id),
  ]);
}
/** Three examined customers per invocation. No unbounded D1 writes, no provider calls. */
export async function resumeBroadcast(env:Bindings,id?:string):Promise<boolean>{
  const now=Date.now(),owner=crypto.randomUUID();
  const found=await env.DB.prepare(`SELECT * FROM broadcasts WHERE status IN ('running','paused') AND until_ms<=? ${id?'AND id=?':''} ORDER BY updated_at,id LIMIT 1`).bind(now,...(id?[id]:[])).first<Broadcast>();
  if(!found)return false;
  if(found.expires_at<=now){await env.DB.prepare("UPDATE broadcasts SET status='expired',owner=NULL,error='EXPIRED',updated_at=datetime('now') WHERE id=? AND status IN ('running','paused')").bind(found.id).run();return true;}
  const config=await loadFallbackConfig(env);
  if(config.deliveryMode!=='admin'||destinations(config)!==found.destinations){
    await stopBroadcast(env,found.id,0);return true;
  }
  const row=await env.DB.prepare(`UPDATE broadcasts SET owner=?,until_ms=?,status='running' WHERE id=? AND status IN ('running','paused') AND until_ms<=? RETURNING *`).bind(owner,now+90000,found.id,now).first<Broadcast>();
  if(!row)return true;
  try{
    const body=await unseal<BroadcastBody>(env,row.message,'broadcast:'+row.id);
    const users=await env.DB.prepare("SELECT id,name,nickname,phone,points,lifetime_points,tier,referral_code,last_visit_date,is_active,sms_opt_in FROM users WHERE role='customer' AND id>? AND id<=? ORDER BY id LIMIT 3").bind(row.cursor,row.max_user_id).all<UserRow>();
    let cursor=row.cursor,queued=0,skipped=0;
    for(const user of users.results??[]){
      if(!user.is_active||!user.sms_opt_in||!/^09\d{9}$/.test(normalizePhone(user.phone))){cursor=user.id;skipped++;continue;}
      let message=body.message;
      if(body.templateVersion===1){
        if(!body.settings)throw Error('TEMPLATE_SETTINGS_MISSING');
        try{message=renderBroadcastTemplate(body.message,user,body.settings);}catch(e){
          if(e instanceof Error&&e.message==='BROADCAST_RENDER_TOO_LONG'){
            await env.DB.prepare("INSERT OR IGNORE INTO campaign_issues(job,day,user_id,code) VALUES(?,?,?,'BROADCAST_RENDER_TOO_LONG')").bind('broadcast:'+row.id,row.created_at.slice(0,10),user.id).run();cursor=user.id;skipped++;continue;
          }
          throw e;
        }
      }
      const ids=await enqueueFallback(env,{phone:user.phone,userId:user.id,type:'broadcast',message,expiresAt:row.expires_at,
        eventKey:'broadcast:'+row.id+':'+user.id,broadcastGuard:{id:row.id,owner}},'admin_handoff');
      if(!ids.length)throw Error('ADMIN_MODE_CHANGED');
      queued++;cursor=user.id;
    }
    await env.DB.prepare(`UPDATE broadcasts SET cursor=?,queued=queued+?,skipped=skipped+?,status=?,owner=NULL,until_ms=0,error=NULL,updated_at=datetime('now') WHERE id=? AND owner=? AND status='running'`)
      .bind(cursor,queued,skipped,(users.results?.length??0)<3?'done':'running',row.id,owner).run();
  }catch{
    await env.DB.prepare("UPDATE broadcasts SET status='paused',owner=NULL,until_ms=?,error='QUEUE_OR_KEY_UNAVAILABLE',updated_at=datetime('now') WHERE id=? AND owner=? AND status='running'").bind(now+60000,row.id,owner).run();
  }
  return true;
}

export async function previewBroadcast(env:Bindings,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)||typeof (input as Record<string,unknown>).message!=='string')throw Error('INVALID_BROADCAST');
  const template=String((input as Record<string,unknown>).message).trim();
  if(!template||template.length>1500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(template))throw Error('INVALID_BROADCAST');
  validateBroadcastTemplate(template);
  const user=await env.DB.prepare("SELECT id,name,nickname,phone,points,lifetime_points,tier,referral_code,last_visit_date FROM users WHERE role='customer' AND is_active=1 AND sms_opt_in=1 ORDER BY id LIMIT 1").first<UserRow>();
  if(!user)throw Error('EMPTY_AUDIENCE');
  const settings=await prepareBroadcastTemplateSettings(env,await loadSettings(env,true),template);
  return {message:renderBroadcastTemplate(template,user,settings),sampleUserId:user.id};
}
