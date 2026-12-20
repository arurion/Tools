import fs from 'node:fs'; import crypto from 'node:crypto'; import zlib from 'node:zlib';
// GZ_Rerefactor.html の特性テスト（出力ハッシュ固定＋埋め込み往復＋高速モード）
// 実行: node GZ_Rerefactor.test.mjs [htmlパス]
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const htmlPath = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'GZ_Rerefactor.html');
const html=fs.readFileSync(htmlPath,'utf8');
const code=html.match(/<script type="text\/plain" id="predictionWorkerCode">([\s\S]*?)<\/script>/)[1];
let messages=[],handler=null;
globalThis.self={postMessage:m=>messages.push(m),set onmessage(f){handler=f}};
eval(code);
async function run(job){
  messages=[]; const t0=performance.now();
  const r=handler({data:job}); if(r?.then) await r;
  for(let i=0;i<500 && !messages.some(x=>/_complete$/.test(x.type)||x.type==='worker_error');i++) await new Promise(r=>setTimeout(r,5));
  const ms=performance.now()-t0;
  const c=messages.find(x=>/_complete$/.test(x.type)||x.type==='worker_error');
  return {ms,c,messages};
}
const base={filename:'bomb.txt',naming_mode:'layer_num',max_download_bytes:512*1024*1024};
const b64=s=>Buffer.from(s,'utf8').toString('base64');
let pass=0,fail=0;
function check(name,cond,extra=''){ if(cond){pass++;console.log('PASS',name,extra);} else {fail++;console.log('FAIL',name,extra);} }
function gunzipLayers(buf,layers){
  let cur=buf;
  for(let i=0;i<layers;i++) cur=zlib.gunzipSync(cur);
  return cur;
}
// golden
const golden=[
 ['1MiB-5',{size_expr:'1',unit_name:'MiB',count_layers:5},'08d0e7e04ef575949bd619d0386469f8b9de43ebd3ff1b45c121077027d04ce1'],
 ['100KiB-3',{size_expr:'100',unit_name:'KiB',count_layers:3},'6f80fe94a9cc2a905e02855f2823b8d60bd28d09538ecc34c975daf93cd66306'],
];
for(const [name,job,hash] of golden){
  const {c}=await run({action:'generate',...job,...base});
  const h=crypto.createHash('sha256').update(Buffer.from(c.buffer)).digest('hex');
  check('golden '+name,h===hash);
}
// embed modes
const payload='embed_test_payload_埋め込み';
for(const [mode,size,unit,layers] of [
  ['prefix','1','MiB',5],
  ['prefix','10','KiB',3],
  ['fname','1','MiB',5],
  ['fname','100','KiB',10],
  ['meta','1','MiB',10],
  ['stego','1','MiB',5],
  ['stego','100','KiB',4],
  ['scatter','1','MiB',5],
  ['scatter','100','KiB',3],
  ['center','1','MiB',5],
  ['center','10','KiB',3],
]){
  const job={action:'generate',size_expr:size,unit_name:unit,count_layers:layers,...base,embed_mode:mode,embed_payload_b64:b64(payload),embed_conceal:true};
  const {c,ms}=await run(job);
  if(c.type!=='generation_complete'){ check(`${mode} ${size}${unit}x${layers} generate`,false,c.message); continue; }
  const buf=Buffer.from(c.buffer);
  // normal decompression validity
  let innerOk=false, innerDesc='';
  try{
    const inner=gunzipLayers(buf,layers);
    const targetLen=Number(size)*(unit==='MiB'?1048576:1024);
    if(mode==='prefix'||mode==='center'){ innerOk=inner.includes(Buffer.from(payload)) && inner.length===targetLen; innerDesc='innerLen='+inner.length; }
    else if(mode==='scatter'){
      const hex=inner.toString('latin1').replace(/A/g,'');
      const frame=Buffer.from(hex,'hex');
      innerOk=inner.length===targetLen && frame.includes(Buffer.from(payload)) && frame.subarray(0,4).toString()==='EMB1';
      innerDesc='innerLen='+inner.length+' hexLen='+hex.length;
    }
    else { innerOk=/^A+$/.test(inner.toString()); innerDesc='innerLen='+inner.length; }
  }catch(e){ innerDesc=e.message; }
  check(`${mode} ${size}${unit}x${layers} gunzip`,innerOk,innerDesc+` file=${buf.length}B ${ms.toFixed(0)}ms`);
  const ex=await run({action:'extract',embed_mode:mode,buffer:buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength)});
  const got=ex.c.type==='extract_complete'?Buffer.from(ex.c.payload_b64,'base64').toString('utf8'):ex.c.message;
  check(`${mode} ${size}${unit}x${layers} extract`,got===payload,got===payload?'':got);
}
// larger payload prefix + fname
{
  const big='X'.repeat(5000)+'END';
  const {c}=await run({action:'generate',size_expr:'1',unit_name:'MiB',count_layers:5,...base,embed_mode:'prefix',embed_payload_b64:b64(big),embed_conceal:true});
  const buf=Buffer.from(c.buffer);
  const ex=await run({action:'extract',embed_mode:'prefix',buffer:buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength)});
  check('prefix 5KB payload',ex.c.type==='extract_complete'&&Buffer.from(ex.c.payload_b64,'base64').toString()===big,ex.c.message||'');
}
{
  const big='Y'.repeat(2000);
  const {c}=await run({action:'generate',size_expr:'1',unit_name:'MiB',count_layers:10,...base,embed_mode:'fname',embed_payload_b64:b64(big),embed_conceal:true});
  if(c.type!=='generation_complete') check('fname 2KB generate',false,c.message);
  else{
    const buf=Buffer.from(c.buffer);
    const ex=await run({action:'extract',embed_mode:'fname',buffer:buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength)});
    check('fname 2KB payload',ex.c.type==='extract_complete'&&Buffer.from(ex.c.payload_b64,'base64').toString()===big,ex.c.message||'');
  }
}
// capacity errors
for(const [mode,layers] of [['meta',2],['fname',1]]){
  const {c}=await run({action:'generate',size_expr:'1',unit_name:'MiB',count_layers:layers,...base,embed_mode:mode,embed_payload_b64:b64('Z'.repeat(5000)),embed_conceal:true});
  check(mode+' capacity error',c.type==='worker_error',c.message||'');
}
// conceal: outer file must not contain payload plainly (prefix mode)
{
  const secret='SECRET_PAYLOAD_12345';
  const {c}=await run({action:'generate',size_expr:'100',unit_name:'KiB',count_layers:5,...base,embed_mode:'prefix',embed_payload_b64:b64(secret),embed_conceal:true});
  const buf=Buffer.from(c.buffer);
  check('conceal payload not plain in outer',!buf.includes(Buffer.from(secret)));
}
// larger payload scatter + center
{
  const big='S'.repeat(2000)+'END';
  const {c}=await run({action:'generate',size_expr:'1',unit_name:'MiB',count_layers:5,...base,embed_mode:'scatter',embed_payload_b64:b64(big),embed_conceal:true});
  if(c.type!=='generation_complete') check('scatter 2KB generate',false,c.message);
  else{
    const buf=Buffer.from(c.buffer);
    const ex=await run({action:'extract',embed_mode:'scatter',buffer:buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength)});
    check('scatter 2KB payload',ex.c.type==='extract_complete'&&Buffer.from(ex.c.payload_b64,'base64').toString()===big,ex.c.message||'');
  }
}
{
  const big='C'.repeat(5000)+'END';
  const {c}=await run({action:'generate',size_expr:'1',unit_name:'MiB',count_layers:5,...base,embed_mode:'center',embed_payload_b64:b64(big),embed_conceal:true});
  if(c.type!=='generation_complete') check('center 5KB generate',false,c.message);
  else{
    const buf=Buffer.from(c.buffer);
    const ex=await run({action:'extract',embed_mode:'center',buffer:buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength)});
    check('center 5KB payload',ex.c.type==='extract_complete'&&Buffer.from(ex.c.payload_b64,'base64').toString()===big,ex.c.message||'');
  }
}
// capacity errors for scatter/center (target too small)
for(const mode of ['scatter','center']){
  const {c}=await run({action:'generate',size_expr:'1',unit_name:'KiB',count_layers:3,...base,embed_mode:mode,embed_payload_b64:b64('Z'.repeat(5000)),embed_conceal:true});
  check(mode+' capacity error',c.type==='worker_error',c.message||'');
}
// conceal: outer file must not contain payload plainly (scatter/center)
for(const mode of ['scatter','center']){
  const secret='SECRET_PAYLOAD_12345';
  const {c}=await run({action:'generate',size_expr:'100',unit_name:'KiB',count_layers:5,...base,embed_mode:mode,embed_payload_b64:b64(secret),embed_conceal:true});
  const buf=Buffer.from(c.buffer);
  check(mode+' conceal payload not plain in outer',c.type==='generation_complete'&&!buf.includes(Buffer.from(secret)),c.message||'');
}
// fast bottom
{
  const job={action:'predict',size_expr:'1',unit_name:'MiB',count_layers:2000,...base};
  const exact=await run(job);
  const fast=await run({...job,fast_bottom:true});
  check('fast predict completes',fast.c.type==='prediction_complete',`exact ${exact.ms.toFixed(0)}ms ${exact.c.finalSizeStr} / fast ${fast.ms.toFixed(0)}ms ${fast.c.finalSizeStr}`);
  console.log(`  timing exact=${exact.ms.toFixed(0)}ms fast=${fast.ms.toFixed(0)}ms exactSize=${exact.c.finalSizeStr} fastSize=${fast.c.finalSizeStr}`);
  const gen=await run({action:'generate',size_expr:'100',unit_name:'KiB',count_layers:300,...base,fast_bottom:true});
  if(gen.c.type!=='generation_complete') check('fast generate',false,gen.c.message);
  else{
    const buf=Buffer.from(gen.c.buffer);
    try{ const inner=gunzipLayers(buf,300); check('fast generate gunzip 300 layers',/^A+$/.test(inner.toString())&&inner.length===102400,`file=${buf.length}B`); }
    catch(e){ check('fast generate gunzip 300 layers',false,e.message); }
  }
}
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail?1:0);
