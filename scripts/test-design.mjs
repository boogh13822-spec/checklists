/** Small offline regressions for SMS estimates and progressive settings markup. */
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Script} from 'node:vm';
const dir=await mkdtemp(join(tmpdir(),'design-tests-'));let passed=0;
function test(name,fn){fn();passed++;console.log('✅ '+name);}
try{
  const file=join(dir,'module.mjs');await build({stdin:{contents:"export {estimateSmsSegments} from './src/lib/sms-length'; export * from './src/ui/settings-navigation'; export {adminSettingsPage} from './src/ui/adminManage'; export {DEFAULT_SETTINGS} from './src/lib/settings'; export {CORE_JS} from './src/ui/layout';",resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',outfile:file});
  const m=await import(pathToFileURL(file));
  for(const [name,text,want] of [['empty','',1],['single Unicode boundary','ت'.repeat(70),1],['Unicode multipart starts at 71','ت'.repeat(71),2],['Unicode second boundary','ت'.repeat(134),2],['Unicode third part','ت'.repeat(135),3],['GSM single boundary','a'.repeat(160),1],['GSM multipart starts at 161','a'.repeat(161),2],['GSM second boundary','a'.repeat(306),2],['GSM third part','a'.repeat(307),3],['extension uses two septets','^'.repeat(81),2],['non-Arabic Unicode is not GSM','漢'.repeat(71),2],['emoji use UTF16 units','🎂'.repeat(36),2],['extended Euro remains GSM','€'.repeat(80),1]])test('SMS estimate: '+name,()=>assert.equal(m.estimateSmsSegments(text),want));
  const html=m.adminSettingsPage({settings:m.DEFAULT_SETTINGS,userName:'مدیر',menu:[],smsToday:{sent:0,failed:0}});
  test('all nine original setting sections have unique navigation targets',()=>{assert.equal(m.SETTINGS_SECTIONS.length,9);assert.equal(new Set(m.SETTINGS_SECTIONS.map(s=>s.id)).size,9);for(const s of m.SETTINGS_SECTIONS)assert(html.includes('id="'+s.id+'"'));});
  test('settings remain visible without enhancement and have search label',()=>{for(const s of m.SETTINGS_SECTIONS)assert(!new RegExp('<section[^>]*id="'+s.id+'"[^>]*\\shidden(?:\\s|>)').test(html));assert(html.includes('for="settings-section-search"'));});
  test('all inline settings scripts parse after serializing the SMS estimator',()=>{for(const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))new Script(match[1]);});
  test('shared loading helper exposes busy state and legacy hidden modals are forced closed',()=>{assert(m.CORE_JS.includes("button.dataset.loading==='true'"));assert(m.CORE_JS.includes("setAttribute('aria-busy','true')"));assert(html.includes('.modal-backdrop.hidden { display:none!important; }'));});
  console.log(`\n${passed}/${passed} offline design checks passed.`);
}finally{await rm(dir,{recursive:true,force:true});}
