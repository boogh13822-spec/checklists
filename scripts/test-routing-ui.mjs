/** Actual panel JavaScript in a DOM, mocked API; no browser/CDN/provider certification.
 * npm install --prefix .cache/dom-tools --no-package-lock jsdom@26.1.0
 * node scripts/test-routing-ui.mjs
 */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
const require=createRequire(join(resolve(process.env.DOM_TOOLS_DIR||'.cache/dom-tools'),'package.json'));
const {JSDOM}=require('jsdom');
const dir=await mkdtemp(join(tmpdir(),'routing-ui-'));let dom,passed=0;
try{
  const file=join(dir,'panel.mjs');await build({stdin:{contents:"export {fallbackPanel,fallbackScripts} from './src/ui/fallback'; export {MESSAGE_TYPES} from './src/lib/message-routing';",resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',outfile:file});
  const {fallbackPanel,fallbackScripts,MESSAGE_TYPES}=await import(pathToFileURL(file));
  const all=MESSAGE_TYPES.map(t=>t.key);let config={deliveryMode:'admin',enabled:false,notifyEnabled:false,encryptionKeyConfigured:true,channels:[{channel:'telegram',chatId:'123',hasToken:true,tokenSource:'env',messageTypes:all},{channel:'bale',chatId:'456',hasToken:true,tokenSource:'env',messageTypes:['birthday']}]};
  const puts=[],errors=[],dialogs=[];let approve=true,release;
  dom=new JSDOM(fallbackPanel,{url:'https://app.test/admin/fallback',runScripts:'outside-only'});const w=dom.window,d=w.document;
  w.toast=(msg,kind)=>{if(kind==='error')errors.push(msg);};w.setLoading=()=>{};w.confirm=msg=>{dialogs.push(msg);return approve;};
  w.api=async(path,opts={})=>{
    if(path==='/api/admin/fallback'){
      if(opts.method==='PUT'){puts.push(structuredClone(opts.body));if(release)await new Promise(r=>release=r);config={...config,...structuredClone(opts.body),channels:opts.body.channels.map(c=>({...c,tokenSource:'env',hasToken:true}))};return{};}
      return structuredClone(config);
    }
    if(path.includes('/history'))return{items:[],total:0,page:1,stats:{},manualTodo:0};
    if(path.includes('/campaigns'))return{items:[],issues:[]};
    if(path.includes('/receipts'))return{items:[],counts:[]};
    if(path.includes('/broadcasts'))return{items:[],eligible:0,invalid:0};
    throw Error('Unexpected endpoint '+path);
  };
  w.eval(fallbackScripts);
  async function settle(){for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));}
  const route=(ch,type)=>d.querySelector(`[data-route-channel="${ch}"][data-route-type="${type}"]`);
  function change(node,on){node.checked=on;node.dispatchEvent(new w.Event('change',{bubbles:true}));}
  async function test(name,fn){await fn();passed++;console.log('✅ '+name);}
  await settle();
  await test('server route selections populate both independent destination lists',()=>{assert.equal(d.querySelectorAll('[data-route-channel]').length,all.length*2);assert(route('telegram','welcome').checked);assert(!route('bale','welcome').checked);assert(route('bale','birthday').checked);});
  await test('changing one route marks settings dirty without changing the other destination',()=>{change(route('telegram','birthday'),false);assert(d.getElementById('fallback-dirty').textContent);assert(route('bale','birthday').checked);});
  await test('cancelled destructive route confirmation makes no PUT and preserves edits',async()=>{approve=false;d.getElementById('fallback-save').click();await settle();assert.equal(puts.length,0);assert(!route('telegram','birthday').checked);assert(d.getElementById('fallback-dirty').textContent);assert(dialogs.length);});
  await test('save includes selected routes even while all controls are locked',async()=>{approve=true;d.getElementById('fallback-save').click();await settle();assert.equal(puts.length,1);assert(!puts[0].channels[0].messageTypes.includes('birthday'));assert.deepEqual(puts[0].channels[1].messageTypes,['birthday']);assert.equal(d.getElementById('fallback-dirty').textContent,'');});
  await test('environment token remains disabled after route save and reload',()=>{assert(d.getElementById('fb-telegram-token').disabled);assert(d.getElementById('fb-bale-token').disabled);assert(!route('telegram','welcome').disabled);});
  await test('reload restores unsaved route changes from the server',async()=>{change(route('telegram','birthday'),true);d.getElementById('fallback-reload').click();await settle();assert(!route('telegram','birthday').checked);assert.equal(d.getElementById('fallback-dirty').textContent,'');});
  await test('old configs without messageTypes display all routes for compatibility',async()=>{delete config.channels[0].messageTypes;d.getElementById('fallback-reload').click();await settle();assert(all.every(t=>route('telegram',t).checked));});
  // A legacy config has no list, but UI materializes all defaults. Removing one must still require consent.
  await test('legacy settings are safely materialized when saved',async()=>{d.getElementById('fallback-save').click();await settle();assert.deepEqual(puts.at(-1).channels[0].messageTypes,all);});
  assert.equal(errors.filter(e=>!e.includes('لغو')).length,0,errors.join('\n'));
  console.log(`\n${passed}/${passed} routing DOM checks passed (actual panel JavaScript; mocked API).`);
}finally{dom?.window.close();await rm(dir,{recursive:true,force:true});}
