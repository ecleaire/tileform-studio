import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,extname,sep} from 'node:path';
import {createServer as createHttpServer} from 'node:http';
import {createServer} from 'node:net';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const chrome=[process.env.CHROME_BIN,'google-chrome','google-chrome-stable','chromium','chromium-browser']
  .filter(Boolean).find(bin=>spawnSync(bin,['--version'],{stdio:'ignore'}).status===0);
assert.ok(chrome,'Chrome/Chromium is required for browser tests');
const port=await new Promise((resolve,reject)=>{
  const server=createServer();server.on('error',reject);
  server.listen(0,'127.0.0.1',()=>{const p=server.address().port;server.close(()=>resolve(p));});
});
const dir=mkdtempSync(join(tmpdir(),'tileform-browser-'));
// Serve long-lived legacy model responses first, then navigate the same browser to
// the current app. Its model requests must escape the warmed HTTP cache.
const version=JSON.parse(readFileSync('package.json','utf8')).version;
const assetRequests=[],root=resolve('dist'),mime={'.html':'text/html','.xml':'application/xml','.svg':'image/svg+xml','.js':'text/javascript','.css':'text/css','.stl':'application/octet-stream','.wasm':'application/wasm'};
const server=createHttpServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/warmup.html'){res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><title>Cache warmup</title>');return;}
 const path=resolve(root,'.'+(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
 if(!path.startsWith(root+sep)){res.writeHead(403);res.end();return;}
 try{
  const model=/\/assets\/(?:(?:v2|v3)\/)?(corner|edge|center)\.stl$/.test(url.pathname);
  const body=model&&!url.search?Buffer.from('stale-model:'+url.pathname):readFileSync(path);
  if(model)assetRequests.push(url.pathname+url.search);
  res.writeHead(200,{'Content-Type':mime[extname(path)]||'application/octet-stream','Cache-Control':model?'public, max-age=31536000':'no-cache'});res.end(body);
 }catch{res.writeHead(404);res.end();}
});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const publicSite=process.env.TILEFORM_SITE_URL;
const origin=publicSite?new URL(publicSite).href.replace(/\/$/,''):'http://127.0.0.1:'+server.address().port;
const browser=spawn(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage',
  '--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader',
  '--remote-allow-origins=*','--remote-debugging-port='+port,
  '--user-data-dir='+dir,'about:blank'],{stdio:['ignore','ignore','pipe']});
let ws,inspectPage;
let chromeErrors='';
browser.stderr.on('data',chunk=>{chromeErrors=(chromeErrors+chunk.toString()).slice(-7000);});
async function poll(check,title,timeout=30000){
  const start=Date.now();
  while(Date.now()-start<timeout){
    try{const result=await check();if(result)return result;}catch{}
    await delay(200);
  }
  throw Error('Timed out waiting for '+title);
}
try{
  if(publicSite){
    const betaPage=readFileSync(join(root,'beta/index.html'),'utf8');
    await poll(async()=>{
      const response=await fetch(origin+'/beta/?verify='+version,{signal:AbortSignal.timeout(10000),cache:'no-store'});
      return response.ok&&(await response.text())===betaPage;
    },'published beta for '+version,180000);
    const {modelFile,presets}=await import('../dist/beta/technic-assets.js');
    const technicModels=[...presets].flatMap(shape=>['vertical','horizontal'].map(bore=>modelFile({shape,bore})))
      .filter(Boolean).map(file=>'beta/assets/'+file);
    for(const file of [...technicModels,'index.html','beta/assembly-view.js','beta/rotation-handles.js','beta/technic.css','beta/favicon.svg','beta/technic-assets.js','beta/assembly.js','beta/project.js','beta/share-link.js','beta/live-design.js','beta/assembly-solid.js','beta/assembly-templates.js','beta/assets/MetaFillet.stl','typography.css','guide.html','en.html','guide.css','sitemap.xml','changelog.html','changelog.css','history-dialog.js','history-dialog.css','formats.js','app.js','core.js','settings.js','split.js','split-panel.js','split-preview.js','language.js','export-worker.js','solid.js','style.css','assets/corner.stl','assets/edge.stl','assets/center.stl','assets/v2/corner.stl','assets/v2/edge.stl','assets/v2/center.stl','assets/v3/corner.stl','assets/v3/edge.stl','assets/v3/center.stl','vendor/manifold.wasm']){
      const response=await fetch(origin+'/'+file+'?v='+version,{signal:AbortSignal.timeout(15000),cache:'no-store'});
      assert.equal(response.status,200,'published '+file);
      const digest=buffer=>createHash('sha256').update(buffer).digest('hex');
      assert.equal(digest(Buffer.from(await response.arrayBuffer())),digest(readFileSync(join(root,file))),'published content mismatch: '+file);
    }
  }else await poll(async()=>(await fetch(origin+'/')).ok,'local server');
  const endpoint=await poll(async()=>{
    const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    return tabs.find(t=>t.type==='page')?.webSocketDebuggerUrl;
  },'Chrome debugger');
  ws=new WebSocket(endpoint);
  await new Promise((resolve,reject)=>{
    ws.addEventListener('open',resolve,{once:true});
    ws.addEventListener('error',reject,{once:true});
  });
  let seq=0;
  const pending=new Map();
  ws.addEventListener('message',({data})=>{
    const response=JSON.parse(data);
    if(!response.id||!pending.has(response.id))return;
    const current=pending.get(response.id);pending.delete(response.id);
    response.error?current.reject(Error(response.error.message)):current.resolve(response.result);
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;pending.set(id,{resolve,reject});
    ws.send(JSON.stringify({id,method,params}));
  });
  ws.addEventListener('message',({data})=>{const entry=JSON.parse(data);if(entry.method==='Runtime.exceptionThrown')console.error('Browser exception:',entry.params?.exceptionDetails?.exception?.description||entry.params?.exceptionDetails?.text);});
  const evaluate=async expression=>{
    const reply=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description||reply.exceptionDetails.text);
    return reply.result.value;
  };
  const reloadReady=async title=>{
    const before=await evaluate('performance.timeOrigin');
    await send('Page.reload');
    await poll(()=>evaluate(`performance.timeOrigin!==${before} && document.querySelector('#model-status')?.textContent.includes('自動配置済み') && !document.querySelector('#export')?.disabled`),title);
  };
  inspectPage=evaluate;
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    document.addEventListener('click',event=>{if(event.target instanceof HTMLAnchorElement && event.target.download)window.__lastFilename=event.target.download;},true);
    const createObjectURL=URL.createObjectURL.bind(URL);
    URL.createObjectURL=blob=>{if(blob.type==='application/json')window.__projectFile=blob;if(blob.type==='model/stl')window.__lastExport=blob;if(['model/stl','text/plain','model/gltf-binary'].includes(blob.type))window.__lastModelBlob=blob;return createObjectURL(blob);};
    window.__tileformScenes=[];window.__THREE_DEVTOOLS__=new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener('observe',event=>{
      if(!event.detail.isScene)return;
      window.__tileformScenes.push(event.detail);
      event.detail.onBeforeRender=(renderer,scene,camera)=>{
        if(scene.children.some(group=>group.children.some(mesh=>mesh.userData.type))){window.__tileformScene=scene;window.__tileformCamera=camera;}
      };
    });
  `});
  await send('Page.enable');
  await send('Runtime.enable');
  if(!publicSite){
  await send('Page.navigate',{url:origin+'/warmup.html'});
  await poll(()=>evaluate("document.title==='Cache warmup'"),'cache warmup page');
  assert.equal(await evaluate("(async()=>{const urls=['corner','edge','center'].map(type=>'/assets/'+type+'.stl');for(const url of urls){const stale=await (await fetch(url)).text();if(!stale.startsWith('stale-model:'))return false;}return true;})()"),true);
  assert.equal(assetRequests.length,3);
  // These repeat requests must hit the browser's cache, proving the fixture is warm.
  await evaluate("Promise.all(['corner','edge','center'].map(type=>fetch('/assets/'+type+'.stl').then(r=>r.text())))");
  assert.equal(assetRequests.length,3,'legacy models should remain in browser HTTP cache');
  }
  await send('Page.navigate',{url:origin+'/?verify='+version});
  await poll(()=>evaluate("document.querySelector('#model-status')?.textContent.includes('自動配置済み') && !document.querySelector('#export')?.disabled"),'3D model initialized',45000);
  if(!publicSite)assert.deepEqual(assetRequests.slice(3).sort(),['corner','edge','center','v2/corner','v2/edge','v2/center','v3/corner','v3/edge','v3/center'].map(type=>`/assets/${type}.stl?v=${version}`).sort(),'current app must bypass the warmed legacy model cache');
  async function verifyReadableText(){
    const small=await evaluate("[...document.querySelectorAll('body *')].filter(el=>el.childElementCount===0&&el.textContent.trim()&&el.getBoundingClientRect().width&&el.getBoundingClientRect().height&&!(el instanceof SVGElement)&&getComputedStyle(el).visibility!=='hidden').map(el=>({text:el.textContent.slice(0,60),size:parseFloat(getComputedStyle(el).fontSize)})).filter(item=>item.size<14)");
    assert.deepEqual(small,[],'visible text should be at least 14px');
    assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"),true,'no horizontal page overflow');
  }
  await verifyReadableText();
  const initial=await evaluate("({rows:document.querySelector('#rows').value,cols:document.querySelector('#cols').value,preset:document.querySelector('[data-size].active')?.dataset.size,closed:[...document.querySelectorAll('.collapsible-section')].every(x=>!x.open)})");
  assert.deepEqual(initial,{rows:'2',cols:'4',preset:'2,4',closed:true});
  await evaluate("Array.from(document.querySelectorAll('[data-size]')).find(el=>el.dataset.size==='4,6').click()");
  const axisLabels = await evaluate(`['rows','cols'].map(id => {
    const input = document.getElementById(id);
    const label = input.labels[0];
    label?.click();
    return { linked: label?.control === input, value: input.value };
  })`);
  assert.deepEqual(axisLabels,[{linked:true,value:'4'},{linked:true,value:'6'}]);
  await evaluate("Array.from(document.querySelectorAll('[data-size]')).find(el=>el.dataset.size==='2,4').click()");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#parts-details')).display"),'none');
  await evaluate("document.querySelector('#parts-toggle').click()");
  assert.equal(await evaluate("document.querySelector('#parts-toggle').getAttribute('aria-expanded')"),'true');
  assert.notEqual(await evaluate("getComputedStyle(document.querySelector('#parts-details')).display"),'none');
  await evaluate("document.querySelector('#parts-toggle').click()");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#parts-details')).display"),'none');
  assert.ok(await evaluate("[...document.querySelectorAll('.step-heading')].every(el=>parseFloat(getComputedStyle(el).fontSize)>=28) && document.querySelector('#export').getBoundingClientRect().height>=58"));
  assert.equal(await evaluate("document.querySelector('#model-version').value"),'v4');
  assert.equal(await evaluate("document.querySelector('#relief-toggle').checked"),true);
  assert.equal(await evaluate("document.querySelector('#other-formats').open"),false);
  const advancedItemsVisible = () => evaluate("Array.from(document.querySelectorAll('.advanced-settings-content summary')).filter(el=>el.checkVisibility()).length");
  assert.equal(await advancedItemsVisible(), 0);
  assert.equal(await evaluate("document.querySelector('#export').checkVisibility()"),true);
  await evaluate("document.querySelector('#advanced-settings > summary').click()");
  assert.equal(await advancedItemsVisible(), 4);
  const dimensionsVisible = () => evaluate("document.querySelector('#size-mm').checkVisibility()");
  assert.equal(await dimensionsVisible(), false);
  await evaluate("document.querySelector('#dimension-details summary').click()");
  assert.equal(await dimensionsVisible(), true);
  assert.match(await evaluate("document.querySelector('#size-mm').textContent"), /31\.2 mm/);
  assert.match(await evaluate("document.querySelector('.dimension-pitch').textContent"), /8 mm/);
  await evaluate("document.querySelector('#dimension-details summary').click()");
  assert.equal(await dimensionsVisible(), false);
  await evaluate("document.querySelector('#advanced-settings > summary').click()");
  assert.equal(await advancedItemsVisible(), 0);
  await evaluate("localStorage.setItem('tileform.settings.v1',JSON.stringify({version:1,settings:{modelVersion:'v3',rows:2,cols:4}}))");
  await reloadReady('legacy v3 automatically upgrades to v4');
  assert.equal(await evaluate("document.querySelector('#model-version').value"),'v4');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#model-version option')].map(el=>el.value)"),['v4','v3.2','v2']);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.part-source')].map(el=>el.textContent)"),['角v4.stl','端v4.stl','中v4.stl']);
  await evaluate("document.querySelector('#model-version').value='v3.2';document.querySelector('#model-version').dispatchEvent(new Event('change'))");
  await reloadReady('explicit v3.2 selection persists after upgrade');
  assert.equal(await evaluate("document.querySelector('#model-version').value"),'v3.2');
  await evaluate("document.querySelector('#model-version').value='v4';document.querySelector('#model-version').dispatchEvent(new Event('change'))");
  // The v3 clearance must increase capacity exactly at a physical-size boundary.
  await evaluate("for(const [id,value] of [['plate-width','31.8'],['plate-depth','47.8']]){const el=document.querySelector('#'+id);el.value=value;el.dispatchEvent(new Event('input'));}document.querySelector('#plate-max').click()");
  assert.deepEqual(await evaluate("[document.querySelector('#rows').value,document.querySelector('#cols').value]"),['6','4']);
  assert.ok((await evaluate("document.querySelector('#plate-capacity').textContent")).includes('31.2 × 47.2'));
  await evaluate("document.querySelector('#model-version').value='v2';document.querySelector('#model-version').dispatchEvent(new Event('change'));document.querySelector('#plate-max').click()");
  assert.deepEqual(await evaluate("[document.querySelector('#rows').value,document.querySelector('#cols').value]"),['5','3']);
  await evaluate("document.querySelector('#settings-reset').click()");
  await evaluate("document.querySelector('#plate-preset').value='custom';document.querySelector('#plate-preset').dispatchEvent(new Event('change'))");
  await reloadReady('custom printer selection saved');
  assert.equal(await evaluate("document.querySelector('#plate-preset').value"),'custom');
  await evaluate("document.querySelector('[data-size=\"4,6\"]').click()");
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"),'Tile_4×6');
  // Raycast the actual rendered meshes, including their Three.js transforms.
  // This catches preview-only rotation errors and mismatched cached source models.
  const orientation=await evaluate(`(async()=>{
    const {Raycaster,Vector3}=await import('./vendor/three.js');
    const scene=window.__tileformScenes.find(scene=>scene.children.some(group=>group.children.some(mesh=>mesh.userData.type)));
    if(!scene)return {ok:false,reason:'Missing preview scene'};
    scene.updateMatrixWorld(true);
    const parts=scene.children.flatMap(group=>group.children.filter(mesh=>mesh.userData.type));
    const ray=new Raycaster(),rows=4,cols=6;
    function height(mesh,x,y){ray.set(new Vector3(mesh.position.x+x,mesh.position.y+y,10),new Vector3(0,0,-1));return ray.intersectObject(mesh,false)[0]?.point.z;}
    for(const mesh of parts){
      const c=Math.round(mesh.position.x/8+(cols-1)/2),r=Math.round((rows-1)/2-mesh.position.y/8);
      for(const [nx,ny,outer] of [[-1,0,c===0],[1,0,c===cols-1],[0,1,r===0],[0,-1,r===rows-1]]){
        if(outer&&![-3.5,-2,0,2,3.5].every(t=>height(mesh,nx?nx*3.5:t,ny?ny*3.5:t)>2.5))return {ok:false,reason:'Broken exterior wall',r,c};
      }
      for(const dx of [-1,1])for(const dy of [-1,1]){
        if((dx===-1&&c===0)||(dx===1&&c===cols-1)||(dy===1&&r===0)||(dy===-1&&r===rows-1))continue;
        const z=height(mesh,dx*3.6,dy*3.6);
        if(!(z>=0.9&&z<1.1))return {ok:false,reason:'Mismatched inner recess',r,c,z};
      }
    }
    return {ok:true,parts:parts.length};
  })()`);
  assert.deepEqual(orientation,{ok:true,parts:24});
  await evaluate("{const el=document.querySelector('#rows');el.value='2.5';el.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.stepper button[data-axis=\"rows\"][data-delta=\"1\"]').click();}");
  assert.equal(await evaluate("document.querySelector('#rows').value"),'3');
  await evaluate("document.querySelector('[data-view=\"top\"]').click();document.querySelector('#fit').click()");
  assert.equal(await evaluate("document.querySelector('[data-view=\"top\"]').getAttribute('aria-pressed')"),'true');
  await evaluate("document.querySelector('#model-color-hex').closest('details').open=true;{const el=document.querySelector('#model-color-hex');el.value='#abc';el.dispatchEvent(new Event('input',{bubbles:true}));}");
  assert.equal(await evaluate("document.querySelector('#model-color').value"),'#aabbcc');
  assert.equal(await evaluate("document.querySelector('#model-color-hex').value"),'#abc');
  await evaluate("{const el=document.querySelector('#model-color-hex');el.value='#123456';el.dispatchEvent(new Event('input',{bubbles:true}));}");
  assert.equal(await evaluate("document.querySelector('#model-color').value"),'#123456');
  await evaluate("document.querySelector('[data-size=\"2,4\"]').click();document.querySelector('#zoom-in').click();document.querySelector('#zoom-in').click()");
  const zoomBeforeExport=await evaluate("window.__tileformCamera.zoom");
  await evaluate("document.querySelector('#export').click()");
  assert.equal(await evaluate("document.querySelector('#rows').disabled && document.querySelector('#cols').disabled"),true);
  await poll(()=>evaluate("document.querySelector('#export-status').textContent.includes('ダウンロードを開始しました')"),'STL export finished',90000);
  assert.equal(await evaluate("!document.querySelector('#rows').disabled && !document.querySelector('#export').disabled"),true);
  assert.equal(await evaluate("window.__tileformCamera.zoom"),zoomBeforeExport,'export must preserve the current zoom');
  const stlHash = "(async()=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await window.__lastExport.arrayBuffer()))))()";
  const visibleFloorExport = await evaluate(stlHash);
  const floorState = `({pressed:document.querySelector('#floor-toggle').getAttribute('aria-pressed'),visible:window.__tileformScene.children.find(group=>group.children.some(mesh=>mesh.isLineLoop)).visible})`;
  await poll(()=>evaluate("Boolean(window.__tileformScene)"),'preview frame');
  assert.deepEqual(await evaluate(floorState),{pressed:'true',visible:true});
  await evaluate("document.querySelector('#floor-toggle').click()");
  assert.deepEqual(await evaluate(floorState),{pressed:'false',visible:false});
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await delay(300);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.studio')).order"),'-1');
  await evaluate("document.querySelector('#model-color-hex').closest('details').open=false");
  assert.equal(await evaluate("[...document.querySelectorAll('.collapsible-section')].every(x=>!x.open)"),true);
  // The maximum-size action follows the bed axes and obeys the application cap.
  await evaluate("document.querySelector('#plate-max').closest('details').open=true;document.querySelector('#plate-max').click()");
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"),'Tile_22×22');
  assert.equal(await evaluate("document.querySelector('#export-progress').hidden && !document.querySelector('#export-status').textContent"),true,'editing tile size must clear old export feedback');
  await evaluate("document.querySelector('#plate-preset').value='prusa-mk4s';document.querySelector('#plate-preset').dispatchEvent(new Event('change'));document.querySelector('#plate-max').click()");
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"),'Tile_26×31');
  await evaluate("{const el=document.querySelector('#plate-width');el.value='';el.dispatchEvent(new Event('input'));}");
  assert.equal(await evaluate("document.querySelector('#plate-max').disabled"),true);
  // Save a manageable model plus custom, decimal bed dimensions and color settings.
  await evaluate("document.querySelector('[data-size=\"4,6\"]').click();for(const [id,value] of [['plate-width','179.5'],['plate-depth','120']]){const el=document.querySelector('#'+id);el.value=value;el.dispatchEvent(new Event('input'));}document.querySelector('#color-toggle').checked=true;document.querySelector('#color-toggle').dispatchEvent(new Event('change'));");
  await reloadReady('restored settings');
  await poll(()=>evaluate("Boolean(window.__tileformScene)"),'restored preview frame');
  assert.deepEqual(await evaluate(floorState),{pressed:'false',visible:false});
  assert.deepEqual(await evaluate("({rows:document.querySelector('#rows').value,cols:document.querySelector('#cols').value,width:document.querySelector('#plate-width').value,depth:document.querySelector('#plate-depth').value,preset:document.querySelector('#plate-preset').value,color:document.querySelector('#model-color').value,parts:document.querySelector('#color-toggle').checked})"),{rows:'4',cols:'6',width:'179.5',depth:'120',preset:'custom',color:'#123456',parts:true});
  // A genuinely running large union can be terminated, without producing an STL.
  await evaluate("window.__lastExport=null;for(const id of ['rows','cols']){const el=document.querySelector('#'+id);el.value='32';el.dispatchEvent(new Event('input'));}document.querySelector('#export').click()");
  await poll(()=>evaluate("document.querySelector('#export-progressbar').value>=.45 && !document.querySelector('#export-cancel').hidden"),'union progress',60000);
  await evaluate("document.querySelector('#export-cancel').click()");
  await poll(()=>evaluate("document.querySelector('#export-status').textContent.includes('キャンセル') && !document.querySelector('#export').disabled"),'cancelled worker',5000);
  assert.equal(await evaluate("window.__lastExport==null && !document.querySelector('#rows').disabled && document.querySelector('#export-cancel').hidden"),true);
  await evaluate("document.querySelector('[data-size=\"2,4\"]').click();document.querySelector('#export').click()");
  await poll(()=>evaluate("document.querySelector('#export-status').textContent.includes('ダウンロードを開始しました')"),'export after cancellation',90000);
  assert.deepEqual(await evaluate(stlHash),visibleFloorExport,'floor visibility must not change exported STL bytes');
  assert.equal(await evaluate("document.querySelector('#export-progressbar').value"),1);
  const output=await evaluate("(async()=>{const buffer=await window.__lastExport.arrayBuffer(),view=new DataView(buffer),n=view.getUint32(80,true),min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];for(let i=0;i<n;i++)for(let j=0;j<9;j++){const x=view.getFloat32(84+i*50+12+j*4,true),axis=j%3;min[axis]=Math.min(min[axis],x);max[axis]=Math.max(max[axis],x);}return {valid:buffer.byteLength===84+50*n,n,size:max.map((v,i)=>Math.round((v-min[i])*100)/100)};})()");
  assert.ok(output.valid&&output.n>0);assert.deepEqual(output.size,[31.2,15.2,3.12]);
  assert.equal(await evaluate("window.__lastFilename"),'tileform_v4_2x4.stl');
  await evaluate("document.querySelector('#other-formats').open=true");
  for(const format of ['obj','glb']){
    await evaluate(`window.__lastModelBlob=null;document.querySelector('[data-export-format="${format}"]').click()`);
    await poll(()=>evaluate("window.__lastModelBlob!=null && !document.querySelector('#export').disabled"),'export '+format,90000);
    assert.equal(await evaluate("window.__lastFilename"),'tileform_v4_2x4.'+format);
    const exported=await evaluate("(async()=>{const b=window.__lastModelBlob;return {type:b.type,size:b.size,head:[...new Uint8Array(await b.slice(0,4).arrayBuffer())],text:b.type==='text/plain'?(await b.text()).slice(0,100):''};})()");
    assert.ok(exported.size>1000);
    if(format==='glb'){assert.equal(exported.type,'model/gltf-binary');assert.deepEqual(exported.head,[103,108,84,70]);}
    else {assert.equal(exported.type,'text/plain');assert.ok(exported.text.includes('units: millimeters'));}
  }
  await evaluate("document.querySelector('#other-formats').open=false");
  const reliefHash=await evaluate("(async()=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',await window.__lastExport.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join(''))()");
  await evaluate("document.querySelector('#relief-toggle').checked=false;document.querySelector('#relief-toggle').dispatchEvent(new Event('change'))");
  await reloadReady('relief preference restored');
  assert.equal(await evaluate("document.querySelector('#relief-toggle').checked"),false);
  await poll(()=>evaluate("Boolean(window.__tileformScene)"),'relief preview frame');
  assert.equal(await evaluate("window.__tileformScene.children.flatMap(g=>g.children.filter(m=>m.userData.type)).every(m=>m.material.vertexColors===false)"),true);
  await evaluate("window.__lastExport=null;document.querySelector('#export').click()");
  await poll(()=>evaluate("window.__lastExport!=null && !document.querySelector('#export').disabled"),'export without relief',90000);
  assert.equal(await evaluate("(async()=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',await window.__lastExport.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join(''))()"),reliefHash,'relief shading must not change exported STL bytes');

  await evaluate("document.querySelector('#model-version').value='v2';document.querySelector('#model-version').dispatchEvent(new Event('change'))");
  assert.ok((await evaluate("document.querySelector('#size-mm').textContent")).includes('32 mm'));
  await reloadReady('restored v2 model');
  assert.equal(await evaluate("document.querySelector('#model-version').value"),'v2');
  await evaluate("window.__lastExport=null;document.querySelector('#export').click()");
  await poll(()=>evaluate("window.__lastExport!=null && !document.querySelector('#export').disabled"),'v2 STL export',90000);
  const alternateOutput=await evaluate("(async()=>{const buffer=await window.__lastExport.arrayBuffer(),view=new DataView(buffer),n=view.getUint32(80,true),min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];for(let i=0;i<n;i++)for(let j=0;j<9;j++){const x=view.getFloat32(84+i*50+12+j*4,true),axis=j%3;min[axis]=Math.min(min[axis],x);max[axis]=Math.max(max[axis],x);}return {valid:buffer.byteLength===84+50*n,n,size:max.map((v,i)=>Math.round((v-min[i])*100)/100)};})()");
  assert.equal(await evaluate("window.__lastFilename"),'tileform_v2_2x4.stl');
  assert.ok(alternateOutput.valid);assert.deepEqual(alternateOutput.size,[32,16,3.12]);

  await evaluate("{const el=document.querySelector('#explode-toggle');el.checked=true;el.dispatchEvent(new Event('change'));}document.querySelector('[data-view=\"bottom\"]').click();document.querySelector('#settings-reset').click()");
  assert.equal(await evaluate("document.querySelector('#explode-toggle').checked"),false);
  assert.equal(await evaluate("document.querySelector('#model-version').value"),'v4');
  assert.equal(await evaluate("document.querySelector('[data-view][aria-pressed=\"true\"]').dataset.view"),'iso');
  assert.deepEqual(await evaluate(floorState),{pressed:'true',visible:true});

  assert.equal(await evaluate("document.querySelector('#project-name').textContent"),'Tile_2×4');
  assert.equal(await evaluate("document.querySelector('#plate-preset').value"),'a1-mini');
  assert.equal(await evaluate("document.querySelector('#model-color').value"),'#adb4bc');
  await verifyReadableText();
  // Check actual on-screen sprite bounds for narrow viewports and wide models.
  await evaluate("for(const [id,value] of [['rows','2'],['cols','32']]){const el=document.querySelector('#'+id);el.value=value;el.dispatchEvent(new Event('input'));}");
  for(const width of [320,390]){
  await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});
  await verifyReadableText();
  assert.equal(await evaluate("Array.from(document.querySelectorAll('.step-heading')).every(el=>el.getBoundingClientRect().right<=el.parentElement.getBoundingClientRect().right+1)"),true,'step headings must fit in the mobile controls');
  for(const view of ['top','bottom','iso']){
    await evaluate(`document.querySelector('[data-view="${view}"]').click();document.querySelector('#fit').click()`);
    await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    const fitted=await evaluate(`(async()=>{
      const {Box3,Vector3}=await import('./vendor/three.js'),camera=window.__tileformCamera,wrap=document.querySelector('#canvas-wrap'),rect=wrap.getBoundingClientRect();
      const group=window.__tileformScene.children.find(g=>g.children.some(m=>m.userData.type)),box=new Box3().setFromObject(group),points=[];
      for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){const p=new Vector3(x,y,z).project(camera);points.push([(p.x+1)*rect.width/2,(1-p.y)*rect.height/2]);}
      const tools=document.querySelector('.viewport-tools').getBoundingClientRect();
      return {left:Math.min(...points.map(p=>p[0])),right:Math.max(...points.map(p=>p[0])),top:Math.min(...points.map(p=>p[1])),bottom:Math.max(...points.map(p=>p[1])),w:rect.width,h:rect.height,tools:{left:tools.left-rect.left,right:tools.right-rect.left,top:tools.top-rect.top,bottom:tools.bottom-rect.top}};
    })()`);
    assert.ok(fitted.left>=0&&fitted.right<=fitted.w&&fitted.top>=0&&fitted.bottom<=fitted.h,view+': model must fit');
    assert.ok(Math.max((fitted.right-fitted.left)/fitted.w,(fitted.bottom-fitted.top)/fitted.h)>.35,view+': tile must be large enough to inspect');
    const overlapW=Math.min(fitted.right,fitted.tools.right)-Math.max(fitted.left,fitted.tools.left),overlapH=Math.min(fitted.bottom,fitted.tools.bottom)-Math.max(fitted.top,fitted.tools.top);
    assert.ok(overlapW<=0||overlapH<=0,view+': controls must not cover fitted tile');
    await evaluate("for(let i=0;i<4;i++)document.querySelector('#zoom-in').click()");;
    await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    const bounds=await evaluate(`(()=>{
      const camera=window.__tileformCamera,wrap=document.querySelector('#canvas-wrap'),w=wrap.clientWidth,h=wrap.clientHeight;
      return window.__tileformScene.children.flatMap(group=>group.children.filter(mesh=>mesh.isSprite)).map(sprite=>{
        const position=sprite.position.clone().project(camera),width=sprite.scale.x/(camera.right-camera.left)*w*camera.zoom,height=sprite.scale.y/(camera.top-camera.bottom)*h*camera.zoom;
        return {left:(position.x+1)*w/2-width/2,right:(position.x+1)*w/2+width/2,top:(1-position.y)*h/2-height/2,bottom:(1-position.y)*h/2+height/2,w,h};
      });
    })()`);
    assert.equal(bounds.length,2);
    for(const box of bounds)assert.ok(box.left>=-0.1&&box.right<=box.w+.1&&box.top>=-.1&&box.bottom<=box.h+.1,`${view}: cropped label ${JSON.stringify(box)}`);
  }
  }
  // Resize, split the center piece through the actual map, and verify both unique downloads.
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:844,deviceScaleFactor:1,mobile:false});
  const setField = (id, value, event='input') => evaluate(`{const field=document.querySelector('#${id}');field.value=${JSON.stringify(value)};field.dispatchEvent(new Event('${event}',{bubbles:true}));}`);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const counts = () => evaluate("[...document.querySelectorAll('#split-files li')].map(row=>[row.dataset.size,Number(row.dataset.count)])");
  const previewLayers = () => evaluate("window.__tileformScene.getObjectByName('tile-split').children.map(layer=>layer.name)");
  const partCounts = () => evaluate("['corner','edge','center'].map(type=>Number(document.querySelector('#count-'+type).textContent))");
  assert.equal(await evaluate("document.querySelector('#split-panel').nextElementSibling.id"),'advanced-settings');
  await setField('rows','8');
  await setField('cols','12');
  await click('#split-panel>summary');
  assert.equal(await evaluate("document.querySelector('.split-early-badge').textContent"),'先行機能');
  assert.match(await evaluate("document.querySelector('.split-early-note').textContent"),/試験公開中/);
  assert.match(await evaluate("document.querySelector('#split-selected-size').textContent"),/12 × 8/);
  assert.equal(await evaluate("document.querySelector('#split-picker').hidden"),true);
  assert.equal(await evaluate("document.querySelector('#split-count-editor').hidden"),true);
  await click('[data-method="counts"]');
  await click('[data-count="across"][data-step="1"]');
  assert.equal(await evaluate("document.querySelector('#split-across').valueAsNumber"),2);
  assert.deepEqual(await previewLayers(),['selected','draft']);
  await click('[data-count="across"][data-step="-1"]');
  assert.equal(await evaluate("document.querySelector('#split-across').valueAsNumber"),1);
  assert.deepEqual(await previewLayers(),[]);
  await setField('split-across','7');
  assert.equal(await evaluate("document.querySelector('#split-across').getAttribute('aria-invalid')"),'true');
  assert.equal(await evaluate("document.querySelector('#split-confirm').disabled"),true);
  await click('[data-method="suggestions"]');
  await click('[data-split-counts="3,1"]');
  assert.equal(await evaluate("document.querySelector('[data-split-counts=\"3,1\"]').getAttribute('aria-pressed')"),'true');
  assert.deepEqual(await partCounts(),[4,32,60],'a draft preserves the assembled parts');
  assert.deepEqual(await previewLayers(),['selected','draft']);
  assert.equal(await evaluate("document.querySelector('#split-key-draft').hidden"),false);
  assert.match(await evaluate("document.querySelector('#split-preview').textContent"),/4 × 8.*31.2 × 63.2 mm.*3/);
  await click('#split-confirm');
  assert.deepEqual(await counts(),[['4,8',3]]);
  assert.equal(await evaluate("document.querySelector('#split-picker').hidden"),false);
  assert.equal(await evaluate("document.querySelector('#split-summary-count').textContent"),'3 ピース');
  assert.deepEqual(await previewLayers(),['confirmed','selected']);
  assert.deepEqual(await partCounts(),[12,48,36]);
  await setField('split-piece','1','change');
  await click('[data-method="boundary"]');
  assert.equal(await evaluate("document.querySelector('#split-map').parentElement.id"),'split-cut-map');
  await setField('split-axis','y','change');
  const cut = await evaluate(`(async()=>{
    const line = document.querySelectorAll('#split-map .split-boundary.y')[2];
    line.scrollIntoView({block:'center'});
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const rect=line.getBoundingClientRect();
    return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...cut});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...cut});
  assert.deepEqual(await previewLayers(),['confirmed','selected','draft']);
  const draftExtent = await evaluate(`(()=>{
    const draft=window.__tileformScene.getObjectByName('tile-split').getObjectByName('draft');
    draft.geometry.computeBoundingBox();
    const {min,max}=draft.geometry.boundingBox;
    return [min.x, Math.round(min.y), max.x, Math.round(max.y)];
  })()`);
  assert.ok(draftExtent[2] > 14 && draftExtent[2] <= 16);
  assert.deepEqual([draftExtent[0],Math.abs(draftExtent[1]),draftExtent[3]],[-16,0,0]);
  assert.match(await evaluate("document.querySelector('#split-preview').textContent"),/4 × 4.*31.2 × 31.2 mm.*2/);
  await click('#split-confirm');
  assert.deepEqual(await counts(),[['4,8',2],['4,4',2]]);
  assert.deepEqual(await partCounts(),[16,48,32]);
  const insetCorner = await evaluate(`(()=>{
    const group=window.__tileformScene.children.find(child=>child.children.some(part=>part.userData.type));
    const part=group.children.find(child=>child.position.x===12&&child.position.y===4);
    return {type:part.userData.type,rotation:part.rotation.z};
  })()`);
  assert.deepEqual(insetCorner,{type:'corner',rotation:0});
  assert.match(await evaluate("document.querySelector('#split-total').textContent"),/^96 /);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#split-map .split-piece')].map(piece=>piece.style.gridColumnStart)"),['1','5','5','9']);
  await click('#split-undo');
  assert.deepEqual(await counts(),[['4,8',3]]);
  assert.deepEqual(await previewLayers(),['confirmed','selected']);
  assert.deepEqual(await partCounts(),[12,48,36]);
  assert.equal(await evaluate("document.querySelector('#split-piece').value"),'1');
  await click('[data-method="counts"]');
  await setField('split-down','2');
  await click('#split-confirm');
  assert.deepEqual(await counts(),[['4,8',2],['4,4',2]]);
  assert.equal(await evaluate("document.querySelector('#split-output').parentElement.className"),'export-section');
  assert.match(await evaluate("document.querySelector('#export').textContent"),/タイル全体のSTL/);
  await click('#split-go-to-print');
  assert.equal(await evaluate('document.activeElement.id'),'split-output-heading');
  await click('#split-panel>summary');
  assert.equal(await evaluate("document.querySelector('#split-panel').open"),false);
  assert.equal(await evaluate("document.querySelector('#split-output').checkVisibility()"),true);
  for (const rows of [8,4]) {
    await evaluate("window.__lastExport=null");
    await click('#split-files [data-size="4,'+rows+'"] button');
    await poll(()=>evaluate("window.__lastExport !== null && document.querySelector('#split-feedback #export-status').textContent.includes('ダウンロードを開始しました')"),'split STL download');
    assert.equal(await evaluate("window.__lastFilename"),'tileform_v4_4x'+rows+'.stl');
    const extents = await evaluate(`(async()=>{
      const view=new DataView(await window.__lastExport.arrayBuffer()), lo=[Infinity,Infinity], hi=[-Infinity,-Infinity];
      for(let i=0;i<view.getUint32(80,true);i++)for(let j=0;j<9;j++)if(j%3<2){
        const axis=j%3, v=view.getFloat32(96+i*50+j*4,true);
        lo[axis]=Math.min(lo[axis],v);
        hi[axis]=Math.max(hi[axis],v);
      }
      return hi.map((v,i)=>Math.round((v-lo[i])*10)/10);
    })()`);
    assert.deepEqual(extents,[31.2,8*rows-.8]);
  }
  await setField('cols','10');
  await click('#split-panel>summary');
  assert.match(await evaluate("document.querySelector('[data-split-counts=\"2,2\"] .split-candidate-size').textContent"),/5 × 4 マス · 4 個/);
  await click('[data-split-counts="2,2"]');
  await click('#split-confirm');
  assert.deepEqual(await counts(),[['5,4',4]]);
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:844,deviceScaleFactor:1,mobile:true});
  const mobileControls = await evaluate(`(()=>{
    const views = document.querySelector('.view-buttons');
    return {
      touch: [...views.querySelectorAll('button')].every(button=>button.getBoundingClientRect().height>=44),
      viewBottom: views.getBoundingClientRect().bottom,
      toolsTop: document.querySelector('.viewport-tools').getBoundingClientRect().top
    };
  })()`);
  assert.equal(mobileControls.touch,true);
  assert.ok(mobileControls.viewBottom<=mobileControls.toolsTop,'mobile preview controls must not overlap');
  await send('Emulation.setDeviceMetricsOverride',{width:640,height:360,deviceScaleFactor:1,mobile:true});
  await poll(()=>evaluate("getComputedStyle(document.querySelector('.viewport')).position==='relative'"),'short-screen preview scrolls with controls');
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:844,deviceScaleFactor:1,mobile:true});
  await poll(()=>evaluate("getComputedStyle(document.querySelector('.viewport')).position==='sticky'"),'portrait preview remains visible');
  await setField('split-axis','x','change');
  await click('[data-method="boundary"]');
  const tap = await evaluate(`(async()=>{
    const line = document.querySelector('#split-map .split-boundary.x');
    line.scrollIntoView({block:'center'});
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const rect=line.getBoundingClientRect();
    return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
  })()`);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.viewport')).position"),'sticky');
  assert.ok(Math.abs(await evaluate("document.querySelector('.viewport').getBoundingClientRect().top"))<=1);
  const beforeTap=await evaluate('scrollY');
  await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[tap]});
  await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await poll(()=>evaluate("!document.querySelector('#split-confirm').disabled"),'touch boundary selection');
  assert.ok(Math.abs(await evaluate('scrollY')-beforeTap)<=1,'choosing a boundary must keep the page position');
  await click('#split-confirm');
  assert.deepEqual(await counts(),[['2,4',1],['3,4',1],['5,4',3]]);
  await click('#split-undo');
  assert.deepEqual(await counts(),[['5,4',4]]);
  await click('#language-toggle');
  assert.equal(await evaluate('document.documentElement.lang'),'en');
  await poll(()=>evaluate("document.querySelector('#split-panel summary').firstChild.textContent.trim()==='Split tile'"),'English split labels');
  assert.equal(await evaluate("document.querySelector('.split-early-badge').textContent"),'Early access');
  await verifyReadableText();
  await click('#help-open');
  assert.equal(await evaluate("document.querySelector('[data-en-help]').hidden"),false);
  await click('#help-close');
  await click('#language-toggle');
  assert.equal(await evaluate('document.documentElement.lang'),'ja');
  assert.deepEqual(await counts(),[['5,4',4]]);
  await click('[data-method="suggestions"]');
  await click('[data-split-counts="2,1"]');
  assert.deepEqual(await previewLayers(),['confirmed','selected','draft']);
  await click('#split-clear');
  assert.deepEqual(await previewLayers(),['confirmed','selected']);
  assert.deepEqual(await counts(),[['5,4',4]],'clearing a proposal preserves applied cuts');
  await click('#split-restart');
  assert.equal(await evaluate("document.querySelector('#split-output').hidden"),true);
  assert.doesNotMatch(await evaluate("document.querySelector('#export').textContent"),/タイル全体/);
  assert.equal(await evaluate("document.querySelector('#split-undo').disabled"),false);
  assert.deepEqual(await previewLayers(),[]);
  assert.deepEqual(await partCounts(),[4,28,48]);
  await click('#split-undo');
  assert.deepEqual(await counts(),[['5,4',4]],'Undo restores the layout before restarting');
  assert.deepEqual(await previewLayers(),['confirmed','selected']);
  await click('#split-panel>summary');
  await poll(async()=>(await previewLayers()).join(',')==='confirmed','closed panel keeps confirmed cuts');
  await setField('plate-width','31.2');
  await setField('plate-depth','39.2');
  assert.equal(await evaluate("document.querySelector('#split-files .split-fit-status').dataset.fit"),'rotated');
  await setField('plate-width','31.1');
  assert.equal(await evaluate("document.querySelector('#split-files .split-fit-status').dataset.fit"),'outside');
  await click('#split-panel>summary');
  assert.equal(await evaluate("document.querySelector('#split-fit-plate').checkVisibility()"),true);
  await click('#split-fit-plate');
  assert.equal(await evaluate("document.querySelector('#split-confirm').disabled"),false);
  await click('#split-confirm');
  assert.deepEqual(await counts(),[['3,4',1],['2,4',1],['5,4',3]]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#split-files .split-fit-status')].map(el=>el.dataset.fit)"),['fits','fits','outside']);
  await reloadReady('saved split layout restored');
  await poll(async()=>(await previewLayers()).join(',')==='confirmed','restored cut lines');
  assert.deepEqual(await counts(),[['3,4',1],['2,4',1],['5,4',3]]);
  await click('#split-panel>summary');
  assert.equal(await evaluate("document.querySelector('#split-restart').checkVisibility()"),true);
  await click('#split-restart');
  assert.equal(await evaluate("document.querySelector('#split-output').hidden"),true);
  await click('#split-undo');
  assert.deepEqual(await counts(),[['3,4',1],['2,4',1],['5,4',3]]);

  const standardSettings = () => evaluate("['settings.v1','split.v1','language'].map(key=>localStorage.getItem('tileform.'+key))");
  const standardBeforeBeta = await standardSettings();
  assert.equal(await evaluate("document.querySelector('#beta-link').textContent"),'ベータ版を試す');
  await click('#beta-link');
  const betaReady = "location.pathname.endsWith('/beta/') && document.querySelectorAll('.maker-cell').length===441 && Boolean(document.querySelector('#maker-view canvas'))";
  await poll(()=>evaluate(betaReady),'Technic beta from standard app');
  assert.equal(await evaluate('location.href'),origin+'/beta/');
  assert.equal(await evaluate("document.querySelector('#normal-link').textContent"),'通常版に戻る');
  assert.equal(await evaluate("document.querySelector('#split-panel,#canvas-wrap,#rows,#export')===null"),true);
  assert.equal(await evaluate("!document.querySelector('.plan-view').open && !document.querySelector('.layout-options').open"),true);
  assert.equal(await evaluate(`(async()=>{
    const icon=document.querySelector('link[rel=icon]');
    const response=await fetch(icon.href);
    return response.ok && response.headers.get('content-type').includes('image/svg+xml');
  })()`),true,'beta tab icon is served as SVG');
  assert.equal(await evaluate("document.querySelector('#beta-version').textContent"),'v'+version);
  assert.equal(await evaluate("document.querySelector('#maker-open-project').getAttribute('aria-label')"),'インポート');
  assert.equal(await evaluate("document.querySelector('#maker-export-menu').getAttribute('aria-label')"),'エクスポート');
  assert.equal(await evaluate(`(()=>{
    const file=document.querySelector('#maker-project-file');
    let opened=false;
    file.click=()=>{opened=true;};
    document.querySelector('#maker-open-project').click();
    delete file.click;
    return opened && file.accept.includes('.json');
  })()`),true,'Import opens the editable project chooser');
  const screens=[[568,320],[360,640],[1024,1366],[320,568],[393,740],[390,780],[390,844],[667,375],[844,390],[768,1024],[820,1180],[1024,768],[1366,1024],[1920,1080],[1280,844]];
  for (const [width,height] of screens) {
    const touch=width<=1024 || height===1024;
    await send('Emulation.setTouchEmulationEnabled',{enabled:touch});
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:touch});
    const layout=await evaluate(`(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const rect=selector=>document.querySelector(selector).getBoundingClientRect();
      const view=rect('#maker-view'), panel=rect('.maker-inspector'), nav=rect('.view-navigation');
      const inspector=document.querySelector('.maker-inspector');
      inspector.scrollTop=inspector.scrollHeight;
      const stable=rect('#maker-view').top===view.top;
      inspector.scrollTop=0;
      const editor=rect('#technic-assembly');
      const versionLabel=rect('#beta-version');
      const compactDesktop=innerWidth<1200 ||
        Math.abs((rect('#maker-export-menu').top+rect('#maker-export-menu').bottom)/2 -
          (rect('.edit-icon-bar').top+rect('.edit-icon-bar').bottom)/2)<3;
      const versionFits=versionLabel.width>0 && versionLabel.right<=innerWidth;
      const editBar=[...document.querySelectorAll('.editor-tools button,.edit-icon-bar button,#maker-open-project,#maker-export-menu')];
      const editButtonsFit=editBar.every(button=>{
        const {left,right,top,bottom,width,height}=button.getBoundingClientRect();
        return left>=0 && right<=innerWidth && width>=40 && height>=40 && bottom<=view.top+1 &&
          button.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2));
      });
      const editBarRect=rect('.edit-icon-bar'), mode=rect('.editor-tools'), cameraTools=rect('.camera-tools');
      const toolbarPositions=editBarRect.left<8 && editBarRect.top<=mode.top+1 &&
        cameraTools.bottom<=view.top+1 &&
        rect('.more-tools summary').right<=cameraTools.right &&
        rect('#maker-show-parts').left>=cameraTools.left;
      return {compactDesktop,versionFits,toolbarPositions,editButtonsFit,stacked:panel.top>=view.bottom-1, stable, width:document.documentElement.scrollWidth,
        edgeToEdge:editor.left===0 && editor.right===document.documentElement.clientWidth &&
          getComputedStyle(document.querySelector('.view-mode-label')).borderTopWidth==='0px',
        usable:view.width>=220 && view.height>=115 && panel.height>=85 && panel.bottom<=innerHeight+1,
        navFits:nav.bottom<=view.bottom+1 && nav.right<=view.right+1,
        toolbar:rect('#maker-export-menu').right<=innerWidth+1 && rect('#maker-undo').left>=0};
    })()`);
    assert.deepEqual(layout,{compactDesktop:true,versionFits:true,toolbarPositions:true,editButtonsFit:true,stacked:width<height && width<=900,stable:true,width,edgeToEdge:true,usable:true,navFits:true,toolbar:true},'editor layout '+width+'×'+height);
  }
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.edit-icon-bar button')].map(button=>button.getAttribute('aria-label'))"),
    ['コピー','貼り付け','複製','削除','元に戻す','やり直す']);
  assert.ok(await evaluate("[...document.querySelectorAll('.edit-icon-bar button')].every(button=>button.disabled)"));
  assert.equal(await evaluate("document.querySelector('#maker-panel-edge').checkVisibility()"),true);
  await click('#maker-panel-edge');
  assert.equal(await evaluate("document.querySelector('#maker-panel').getAttribute('aria-expanded')"),'false');
  await click('#maker-panel');
  assert.equal(await evaluate("document.querySelector('#maker-panel-edge').getAttribute('aria-expanded')"),'true');
  await send('Emulation.setTouchEmulationEnabled',{enabled:true});
  await click('#maker-measure');
  await click('[name="maker-shape"][value="beam"]');
  await click('[data-cell="0"]');
  await poll(()=>evaluate("document.querySelector('.beam-grips').checkVisibility()"),'selected beam controls');
  for (const [width,height] of [[320,568],[393,740],[568,320],[844,390],[768,1024],[1024,768],[1024,1366],[1366,1024]]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    for(const expanded of [true,false,true]) {
      const actual=await evaluate("document.querySelector('#maker-panel').getAttribute('aria-expanded')==='true'");
      if(actual!==expanded) await click('#maker-panel');
      const blocked=await evaluate(`(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const stage=document.querySelector('.view-stage').getBoundingClientRect();
        const dimensions=document.querySelector('#maker-dimensions').getBoundingClientRect();
        const inspector=document.querySelector('.maker-inspector').getBoundingClientRect();
        const cameraTools=document.querySelector('.camera-tools');
        const controls=[...document.querySelectorAll('.cube-space,.view-buttons button,.rotation-tools button,.beam-grips button,.camera-tools button,.view-stage .plan-view summary')]
          .filter(control=>control.checkVisibility());
        const blocked=[];
        for(const control of controls) {
          let r=control.getBoundingClientRect();
          if(cameraTools.contains(control)) {
            const toolbar=cameraTools.getBoundingClientRect();
            if(r.left<toolbar.left) cameraTools.scrollLeft+=r.left-toolbar.left;
            if(r.right>toolbar.right) cameraTools.scrollLeft+=r.right-toolbar.right;
            r=control.getBoundingClientRect();
          }
          const inStage=control.closest('.view-stage');
          const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          const outside=inStage && (r.top<stage.top-1 || r.bottom>stage.bottom+1 || r.left<stage.left-1 || r.right>stage.right+1);
          const overlaps=box=>r.left<box.right-1 && r.right>box.left+1 && r.bottom>box.top+1 && r.top<box.bottom-1;
          const overlapsPanel=${expanded} && overlaps(inspector);
          if(outside || overlapsPanel || overlaps(dimensions) || !control.contains(hit)) {
            blocked.push(control.id || control.getAttribute('aria-label') || control.className);
          }
        }
        cameraTools.scrollLeft=0;
        return blocked;
      })()`);
      assert.deepEqual(blocked,[],`camera and beam controls at ${width}×${height}, inspector ${expanded}`);
    }
  }
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:568,deviceScaleFactor:1,mobile:true});
  await click('.plan-view summary');
  assert.ok(await evaluate(`(async()=>{
    await new Promise(resolve=>requestAnimationFrame(resolve));
    const stage=document.querySelector('.view-stage').getBoundingClientRect();
    const plan=document.querySelector('.plan-scroll').getBoundingClientRect();
    return plan.height>0 && plan.top>=stage.top && plan.right<=stage.right;
  })()`),'open plan fits within a small phone viewport');
  await click('.plan-view summary');
  assert.equal(await evaluate("document.querySelector('.plan-scroll').checkVisibility()"),false);
  await click('#maker-measure');
  await click('#maker-undo');
  await click('#maker-pointer');
  await send('Emulation.setTouchEmulationEnabled',{enabled:false});
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:844,deviceScaleFactor:1,mobile:false});
  assert.equal(await evaluate("document.querySelector('.part-tools').checkVisibility()"),false);
  await click('[name="maker-shape"][value="square"]');
  assert.equal(await evaluate("document.querySelector('#maker-mode').textContent"),'1L 角型を配置');
  assert.equal(await evaluate("document.querySelector('#maker-placement').checkVisibility()"),true);
  await click('#maker-finish-placement');
  assert.equal(await evaluate("document.querySelector('#maker-mode').textContent"),'移動モード');
  assert.equal(await evaluate("document.querySelector('#maker-placement').checkVisibility()"),false);
  await click('[name="maker-shape"][value="square"]');
  assert.equal(await evaluate("document.querySelector('#maker-pointer').getAttribute('aria-pressed')"),'false');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
  assert.equal(await evaluate("document.querySelector('#maker-pointer').getAttribute('aria-pressed')"),'true');
  const selectionMode=()=>evaluate(`({
    pressed:[...document.querySelectorAll('.editor-tools button[aria-pressed=true]')].map(button=>button.id),
    badge:document.querySelector('#maker-mode').textContent,
    marked:getComputedStyle(document.querySelector('.editor-tools button[aria-pressed=true]')).boxShadow!=='none'
  })`);
  await click('#maker-range');
  assert.deepEqual(await selectionMode(),{pressed:['maker-range'],badge:'範囲選択',marked:true});
  await click('#maker-pointer');
  assert.deepEqual(await selectionMode(),{pressed:['maker-pointer'],badge:'移動モード',marked:true});
  await click('.plan-view summary');
  await click('.layout-options summary');
  assert.equal(await evaluate("['#maker-grid','#maker-clear'].every(s=>document.querySelector(s).checkVisibility())"),true);
  assert.ok(await evaluate(`(()=>{
    const stage=document.querySelector('.view-stage').getBoundingClientRect();
    const toggle=document.querySelector('.plan-view summary').getBoundingClientRect();
    return toggle.right<=stage.right && toggle.right>=stage.right-8 &&
      toggle.bottom<=stage.bottom && toggle.bottom>=stage.bottom-8;
  })()`),'plan toggle is inside the lower-right corner of the 3D viewport');
  await click('.plan-view summary');
  assert.equal(await evaluate("document.querySelector('#maker-grid').checkVisibility()"),false);
  assert.deepEqual(await evaluate("performance.getEntriesByType('resource').map(entry=>new URL(entry.name).pathname).filter(path=>/\\/(app|split-panel|split-preview)\\.js$|\\/assets\\/(v[23]\\/)?(corner|edge|center)\\.stl$/.test(path))"),[]);
  assert.equal(await evaluate("document.querySelector('#beta-help').checkVisibility()"),false);
  await click('#help-open');
  assert.equal(await evaluate("document.querySelector('#beta-help').matches(':modal')"),true);
  await click('#beta-help button');
  await poll(()=>evaluate("document.activeElement.id==='help-open'"),'focus returns from beta help');
  await click('#maker-clear');
  await click('[name="maker-shape"][value="beam"]');
  assert.equal(await evaluate("document.querySelector('#length-panel').checkVisibility()"),true);
  await setField('beam-holes','4');
  assert.equal(await evaluate("document.querySelector('#beam-thickness').checkVisibility()"),false);
  await click('#beam-advanced summary');
  // An invalid dimension can be hidden behind both the direction tab and Advanced settings.
  await setField('beam-thickness','20');
  await click('#beam-advanced summary');
  await click('#direction-tab');
  await click('[data-cell="64"]');
  assert.equal(await evaluate("document.querySelector('#length-panel').checkVisibility() && document.querySelector('#beam-advanced').open && document.activeElement.id==='beam-thickness'"),true);
  await setField('beam-thickness','6');
  const cameraState = () => evaluate(`(()=>{
    const scene=window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly'));
    const c=scene.children.find(obj=>obj.isCamera);
    return {type:c.type,zoom:c.zoom,span:c.top-c.bottom,position:c.position.toArray(),cube:document.querySelector('#view-cube').style.transform};
  })()`);
  await click('#maker-iso');
  const homeCamera = await cameraState();
  await evaluate("document.activeElement.blur(); document.querySelector('.cube-space').scrollIntoView({block:'center',behavior:'instant'}); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  const cubePoint = await poll(()=>evaluate(`(()=>{
    const box=document.querySelector('.cube-space').getBoundingClientRect();
    const x=box.left+box.width/2, y=box.top+box.height/2;
    return document.elementFromPoint(x,y)?.closest('.cube-space') && {x,y};
  })()`),'visible navigation cube');
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...cubePoint});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:cubePoint.x+18,y:cubePoint.y+8});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:cubePoint.x+18,y:cubePoint.y+8});
  await poll(async()=>JSON.stringify((await cameraState()).position)!==JSON.stringify(homeCamera.position),'camera responds to cube drag');
  await click('#maker-front');
  assert.notEqual((await cameraState()).cube,homeCamera.cube);
  await click('#maker-zoom-in');
  assert.ok((await cameraState()).zoom>homeCamera.zoom);
  await click('#maker-zoom-out');
  assert.equal((await cameraState()).zoom,homeCamera.zoom);
  await click('#maker-fit');
  assert.equal((await cameraState()).span,homeCamera.span);
  await click('#maker-projection');
  assert.equal((await cameraState()).type,'PerspectiveCamera');
  const perspectivePosition = (await cameraState()).position;
  await click('#maker-zoom-in');
  assert.notDeepEqual((await cameraState()).position,perspectivePosition);
  await click('#maker-projection');
  assert.equal((await cameraState()).type,'OrthographicCamera');
  await click('#maker-iso');
  assert.equal((await cameraState()).span,homeCamera.span);
  await click('#maker-top');
  const screenPoint = (x,y,z=0) => evaluate(`(async()=>{
    const canvas=document.querySelector('#maker-view canvas');
    canvas.scrollIntoView({block:'center',behavior:'instant'});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const camera=window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).children.find(obj=>obj.isCamera);
    const point=camera.position.clone().set(${x},${y},${z}).project(camera);
    const box=canvas.getBoundingClientRect();
    return {x:box.left+(point.x+1)*box.width/2,y:box.top+(1-point.y)*box.height/2};
  })()`);
  // Orbit out and back to the starting pixel while a beam is armed.
  const orbitStart = await screenPoint(80,-80);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...orbitStart});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,x:orbitStart.x+24,y:orbitStart.y+12});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...orbitStart});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...orbitStart});
  assert.equal(await evaluate("document.querySelectorAll('.maker-cell .maker-piece:not([hidden])').length"),0,'rotating the view must not place a beam');
  const finger = {...orbitStart,id:1}, secondFinger = {...orbitStart,x:orbitStart.x+36,id:2};
  for (const [type,touchPoints] of [['touchStart',[finger]],['touchStart',[finger,secondFinger]],['touchMove',[finger,{...secondFinger,x:secondFinger.x+12}]],['touchEnd',[finger]],['touchEnd',[]]]) {
    await send('Input.dispatchTouchEvent',{type,touchPoints});
  }
  assert.equal(await evaluate("document.querySelectorAll('.maker-cell .maker-piece:not([hidden])').length"),0,'pinching with a stationary first finger must not place a beam');
  await click('#maker-iso');
  await click('#maker-top');
  const target = await screenPoint(8,-24);
  for (const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...target});
  assert.equal(await evaluate("document.querySelectorAll('.maker-cell .maker-piece:not([hidden])').length"),4);
  await setField('beam-holes','6');
  await click('#beam-apply');
  assert.equal(await evaluate("document.querySelectorAll('.maker-cell .maker-piece:not([hidden])').length"),6);
  await click('[name="maker-shape"][value="beam"]');
  assert.equal(await evaluate("document.querySelectorAll('[name=maker-shape][aria-pressed=true]').length"),0);
  assert.equal(await evaluate("document.querySelector('#maker-mode').textContent"),'移動モード');
  await click('[data-cell="0"]');
  assert.equal(await evaluate("document.querySelector('[data-cell=\"0\"] .maker-piece').hidden"),true);
  await poll(()=>evaluate("window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName('technic-assembly').children.length===6"),'beam ready to frame');
  await click('#maker-fit');
  assert.ok((await cameraState()).span<homeCamera.span);
  await click('#maker-iso');
  await click('#maker-top');
  await click('[data-cell="64"]');
  await click('#maker-measure');
  assert.equal(await evaluate("document.querySelector('#maker-part-length').textContent"),'47.8 mm');
  assert.equal(await evaluate("document.querySelector('#maker-size').textContent"),'47.8 × 7.8 × 6 mm');
  await click('#maker-copy');
  const ghostState = () => evaluate(`(()=>{
    const group=window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName('placement-preview');
    return group.children.map(mesh=>[mesh.position.x,mesh.material.color.getHex()]);
  })()`);
  await click('.plan-view summary');
  const ghostTarget=await evaluate(`(async()=>{
    const cell=document.querySelector('[data-cell="83"]');
    cell.scrollIntoView({block:'center',behavior:'instant'});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const box=cell.getBoundingClientRect();
    return {x:box.left+box.width/2,y:box.top+box.height/2};
  })()`);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...ghostTarget});
  await poll(async()=>(await ghostState()).length===6,'duplicate preview');
  assert.equal((await ghostState()).filter(([,color])=>color===0xd23841).length,5);
  await click('[data-cell="83"]');
  await click('.plan-view summary');
  assert.equal(await evaluate("document.querySelectorAll('.maker-cell .maker-piece:not([hidden])').length"),6);
  const copyPoint = await screenPoint(32,-72), copyDrop = await screenPoint(40,-72);
  for(const [type,touchPoints] of [['touchStart',[copyPoint]],['touchMove',[copyDrop]],['touchEnd',[]]]) {
    await send('Input.dispatchTouchEvent',{type,touchPoints});
  }
  await poll(()=>evaluate("document.querySelectorAll('.maker-cell .maker-piece:not([hidden])').length===12"),'touch drag to duplicate a beam');
  assert.equal(await evaluate("document.querySelector('[data-cell=\"194\"]').getAttribute('aria-pressed')"),'true');
  const copyRecords = await evaluate("JSON.parse(localStorage.getItem('tileform.beta.assembly.v1')).pieces.filter(p=>p.y===9)");
  assert.ok(copyRecords.length===6 && copyRecords.every(p=>p.diameter===5 && p.thickness===6 && p.direction===0));
  assert.equal(new Set(copyRecords.map(p=>p.beam)).size,1);
  await click('#maker-undo');
  await click('#maker-measure');
  await click('#maker-front');
  const sideDrag = await evaluate(`(async()=>{
    const canvas=document.querySelector('#maker-view canvas');
    canvas.scrollIntoView({block:'center',behavior:'instant'});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const camera=window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).children.find(o=>o.isCamera);
    const box=canvas.getBoundingClientRect();
    return [16,24].map(x=>{
      const pos=camera.position.clone().set(x,-24,3).project(camera);
      return {x:box.left+(pos.x+1)*box.width/2,y:box.top+(1-pos.y)*box.height/2};
    });
  })()`);
  const [sideGrab,sideDrop]=sideDrag;
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...sideGrab});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...sideDrop});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...sideDrop});
  assert.equal(await evaluate("document.querySelector('[data-cell=\"64\"] .maker-piece').hidden"),true,'side view drag moves the beam horizontally');
  await click('#maker-undo');
  await click('#maker-top');
  // Grab the second hole and move the entire beam two rows.
  const grab = await screenPoint(16,-24), drop = await screenPoint(16,-40);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...grab});
  const frameState = () => evaluate(`(()=>{
    const frame=window.__tileformScenes.find(scene=>scene.getObjectByName('technic-assembly')).getObjectByName('selected-technic-part');
    const box=frame.children[0].box;
    return {visible:frame.visible,width:box.max.x-box.min.x,dy:frame.position.y};
  })()`);
  assert.ok((await frameState()).visible && (await frameState()).width>47);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...drop});
  assert.equal((await frameState()).dy,-16);
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...drop});
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.maker-cell')).filter(el=>!el.firstElementChild.hidden).map(el=>Number(el.dataset.cell))"),[106,107,108,109,110,111]);
  // Drag a different beam onto the selected beam. A rejected move must preserve its inspector.
  await click('[name="maker-shape"][value="beam"]');
  await setField('beam-holes','3');
  await click('[data-cell="169"]');
  await click('[name="maker-shape"][value="beam"]');
  await click('[data-cell="106"]');
  const other = await screenPoint(16,-64), occupiedDrop=await screenPoint(16,-40);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...other});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...occupiedDrop});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...occupiedDrop});
  assert.equal(await evaluate("document.querySelector('#maker-status').textContent.includes('空きマスが足りません')"),true);
  assert.equal(await evaluate("document.querySelector('#beam-holes').valueAsNumber"),6);
  assert.equal(await evaluate("document.querySelector('[data-cell=\"106\"]').getAttribute('aria-pressed')"),'true');
  await click('#maker-undo');
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.history-button'),button=>[button.textContent,button.getAttribute('aria-label')])"),[['↩','元に戻す'],['↪','やり直す']]);
  const otherBeamPresent = () => evaluate("!document.querySelector('[data-cell=\"169\"] .maker-piece').hidden");
  assert.equal(await otherBeamPresent(),false);
  await click('#maker-redo');
  assert.equal(await otherBeamPresent(),true);
  const historyKey = shift => evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,shiftKey:${shift},bubbles:true,cancelable:true}))`);
  await historyKey(false);
  assert.equal(await otherBeamPresent(),false);
  await historyKey(true);
  assert.equal(await otherBeamPresent(),true);
  await click('#maker-undo');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate(`window.__lastFilename==='Tileform_Technic_Assembly_v${version}.stl' && Boolean(window.__lastExport)`),'integrated beam export');
  const exportedMesh = () => evaluate(`(async()=>{
    const view = new DataView(await window.__lastExport.arrayBuffer());
    const triangles = view.getUint32(80,true), vertices = new Set(), edges = new Map();
    const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
    for (let face=0;face<triangles;face++) {
      const points = Array.from({length:3},(_,vertex)=>Array.from({length:3},(_,axis)=>{
        const value = view.getFloat32(96+face*50+vertex*12+axis*4,true);
        min[axis] = Math.min(min[axis],value);
        max[axis] = Math.max(max[axis],value);
        return value;
      }).join(','));
      for (let index=0;index<3;index++) {
        vertices.add(points[index]);
        const edge = [points[index],points[(index+1)%3]].sort().join('|');
        edges.set(edge,(edges.get(edge)||0)+1);
      }
    }
    return {
      dimensions: max.map((value,axis)=>Number((value-min[axis]).toFixed(3))),
      closed: [...edges.values()].every(count=>count===2),
      euler: vertices.size-edges.size+triangles
    };
  })()`);
  assert.deepEqual(await exportedMesh(),{dimensions:[47.8,7.8,6],closed:true,euler:2-2*6});
  const actualBore = (side, exported) => evaluate(`(async()=>{
    let radius=Infinity;
    const check=(x,y,z)=>{radius=Math.min(radius,Math.hypot(${side==='x'?'y+40':'x-16'},${side?'z-3.9':'y+40'}));};
    if (${exported}) {
      const data=new DataView(await window.__lastExport.arrayBuffer());
      for(let t=0;t<data.getUint32(80,true);t++) for(let v=0;v<3;v++) {
        const pos=96+t*50+v*12;
        check(data.getFloat32(pos,true),data.getFloat32(pos+4,true),data.getFloat32(pos+8,true));
      }
    } else {
      const model=window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName('technic-assembly');
      for(const mesh of model.children) {
        const points=mesh.geometry.attributes.position;
        for(let i=0;i<points.count;i++) check(points.getX(i),points.getY(i),points.getZ(i));
      }
    }
    return Number((radius*2).toFixed(2));
  })()`);
  assert.equal(await actualBore(false,true),5);
  assert.equal(await actualBore(false,false),5);
  await click('[data-cell="106"]');
  await setField('maker-selected-axis','y','change');
  await poll(async()=>await actualBore(true,false)===4.9,'horizontal 4.9 mm bore in live preview');
  await evaluate('window.__lastExport=null');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'side-facing beam export');
  assert.equal(await actualBore(true,true),4.9);
  assert.deepEqual(await exportedMesh(),{dimensions:[47.8,6,7.8],closed:true,euler:2-2*6});
  await setField('maker-selected-axis','x','change');
  await poll(async()=>await actualBore('x',false)===4.9,'X-axis bore in live preview');
  await evaluate('window.__lastExport=null');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'longitudinal beam exports as one solid');
  assert.equal(await actualBore('x',true),4.9);
  assert.equal((await exportedMesh()).closed,true);
  await click('#maker-undo');
  await click('#maker-undo');
  await poll(async()=>await actualBore(false,false)===5,'undo restores 5 mm upright bores');
  await click('#maker-l');
  assert.equal(await evaluate("document.querySelector('#maker-redo').disabled"),true);
  await click('[name="maker-shape"][value="square"]');
  await evaluate("window.__lastFilename=null");
  assert.equal(await evaluate("document.querySelectorAll('.maker-fillet').length"),0);
  const placedShape = index => evaluate(`document.querySelector('[data-cell="${index}"] .maker-piece').dataset.shape`);
  const previewParts = () => evaluate("window.__tileformScenes.flatMap(scene=>scene.getObjectByName('technic-assembly')?.children.map(mesh=>Array.from(mesh.geometry.attributes.position.array.slice(0,9))) || [])");
  await poll(async()=>(await previewParts()).length===5,'four parts and inside fillet in 3D');
  await click('[data-cell="199"]');
  assert.equal(await placedShape(199),'square');
  await click('[name="maker-shape"][value="two-rounded"]');
  await click('#maker-change');
  assert.equal(await placedShape(199),'two-rounded');
  const beforeRotation = await previewParts();
  await click('#maker-rotate');
  await poll(async()=>JSON.stringify(await previewParts())!==JSON.stringify(beforeRotation),'3D rotation');
  assert.equal(await evaluate("document.querySelector('[data-cell=\"199\"] .maker-piece').style.transform"),'rotate(90deg)');
  await click('#maker-move');
  await click('[data-cell="200"]');
  assert.equal(await placedShape(199),'');
  assert.equal(await placedShape(200),'two-rounded');
  await poll(async()=>(await previewParts()).length===7,'moved part and two fillets in 3D');
  await click('#maker-delete');
  assert.equal(await placedShape(200),'');
  await click('#maker-undo');
  assert.equal(await placedShape(200),'two-rounded');
  await click('#maker-clear');
  await poll(async()=>(await previewParts()).length===0,'empty 3D view');
  await click('#maker-line');
  await poll(async()=>(await previewParts()).length===4,'straight assembly in 3D');
  await click('#maker-l');
  await click('[name="maker-shape"][value="square"]');
  await click('[data-cell="221"]');
  await click('#maker-change');
  await click('[name="maker-shape"][value="two-rounded"]');
  await click('[data-cell="222"]');
  assert.equal(await evaluate("document.querySelector('[data-cell=\"222\"] .maker-piece').style.transform"),'rotate(90deg)');
  await click('#maker-undo');
  await click('#maker-undo');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate(`window.__lastFilename==='Tileform_Technic_Assembly_v${version}.stl'`),'assembled part STL');
  assert.deepEqual(await exportedMesh(),{dimensions:[23.8,15.8,7.8],closed:true,euler:2-2*4});
  const exportedFillet = await evaluate(`(async()=>{
    const view = new DataView(await window.__lastExport.arrayBuffer()), x = 76.1, y = -75.9;
    for (let face=0;face<view.getUint32(80,true);face++) {
      const start = 84+face*50;
      if (view.getFloat32(start+8,true)<.99 || view.getFloat32(start+20,true)<7.79) continue;
      const sides = [0,1,2].map(index=>{
        const a = start+12+index*12, b = start+12+((index+1)%3)*12;
        const ax = view.getFloat32(a,true), ay = view.getFloat32(a+4,true);
        return (view.getFloat32(b,true)-ax)*(y-ay)-(view.getFloat32(b+4,true)-ay)*(x-ax);
      });
      if (sides.every(side=>side>=0)) return true;
    }
    return false;
  })()`);
  assert.equal(exportedFillet,true,'STL covers the inside fillet beyond the adjoining part edges');
  await click('[data-cell="0"]');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  const reviewOpen = () => evaluate("document.querySelector('#export-review').open");
  await poll(reviewOpen,'first disconnected export confirmation');
  assert.equal(await evaluate("document.querySelector('#export-component-count').textContent"),'2');
  await click('#review-inspect');
  await poll(()=>evaluate("!document.querySelector('#maker-export').disabled"),'inspection returns to editor');
  assert.equal(await evaluate("window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName('disconnected-components').children.length"),2);
  await click('#maker-end-inspection');
  await evaluate("window.__lastFilename=null");
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(reviewOpen,'repeat disconnected export');
  await click('#review-next');
  assert.equal(await evaluate("window.__lastFilename"),null);
  await click('#export-review form button');
  await poll(()=>evaluate("!document.querySelector('#maker-export').disabled"),'second confirmation cancelled');
  assert.equal(await evaluate("window.__lastFilename"),null);
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(reviewOpen,'disconnected export retry');
  await click('#review-next');
  await click('#review-save');
  await poll(()=>evaluate(`window.__lastFilename==='Tileform_Technic_Assembly_v${version}.stl'`),'confirmed disconnected STL');
  assert.equal((await exportedMesh()).closed,true);
  await click('#maker-undo');

  await click('#language-toggle');
  assert.equal(await evaluate("document.querySelector('#normal-link').textContent"),'Back to the standard version');
  assert.deepEqual(await standardSettings(),standardBeforeBeta);
  await click('#language-toggle');
  const betaTime = await evaluate('performance.timeOrigin');
  await send('Page.reload');
  await poll(()=>evaluate(`performance.timeOrigin!==${betaTime} && ${betaReady}`),'beta settings reloaded');
  assert.equal(await placedShape(0),'');
  assert.equal(await placedShape(220),'square');
  await click('#maker-clear');
  const chooseCell=(x,y)=>click('[data-cell="'+(21*y+x)+'"]');
  const savedParts=()=>evaluate("JSON.parse(localStorage.getItem('tileform.beta.assembly.v1')).pieces");
  await click('[name="maker-shape"][value="solid-square"]');
  assert.equal(await evaluate("document.querySelector('#maker-bore').hidden"),true);
  await chooseCell(5,5);
  assert.equal((await savedParts())[0].shape,'solid-square');
  await poll(async()=>(await previewParts()).length===1,'solid filler in 3D');
  assert.equal(await evaluate("document.querySelector('#maker-selected-bore').hidden"),true);
  await evaluate('window.__lastExport=null');
  await click('#maker-export-menu');
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'solid filler STL');
  assert.deepEqual(await exportedMesh(),{dimensions:[7.8,7.8,7.8],closed:true,euler:2});
  await click('[name="maker-shape"][value="square"]');
  await setField('maker-bore-axis','vertical','change');
  await chooseCell(6,5);
  await evaluate('window.__lastExport=null');
  await click('#maker-export-menu');
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'filler joins the adjacent holed part');
  assert.deepEqual(await exportedMesh(),{dimensions:[15.8,7.8,7.8],closed:true,euler:0});
  await click('#maker-clear');
  const rotateTemplate=()=>click('#maker-template-rotate');
  const templateAngle=()=>evaluate("document.querySelector('#maker-template-angle').textContent");
  const hoverTemplateCell=(x,y)=>evaluate(`document.querySelector('[data-cell="${21*y+x}"]').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))`);
  const templatePreviewCells=()=>evaluate(`window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly'))
    .getObjectByName('placement-preview').children.map(m=>[m.position.x/8,Math.round(-m.position.y/8),m.material.color.getHex()])`);
  await click('.builtin-templates summary');
  for (const [id,count] of [['frame-15x11',48],['frame-11x7',32],['frame-7x5',20],['angle-3x5',7],['i-3x5',9]]) {
    await setField('maker-builtin-template',id,'change');
    await click('#maker-builtin-template-place');
    assert.equal(await evaluate("document.querySelector('#maker-mode').textContent"),'テンプレートを配置');
    if (id==='frame-15x11') {
      await chooseCell(20,20);
      assert.equal((await savedParts()).length,0,'a template cannot extend outside the workplane');
    }
    if (id==='frame-15x11') {
      await hoverTemplateCell(3,3);
      await rotateTemplate();
      assert.equal(await templateAngle(),'90°');
      await poll(async()=>{
        const cells=await templatePreviewCells();
        return cells.length===count && Math.max(...cells.map(([x])=>x))===13 && Math.max(...cells.map(([,y])=>y))===17;
      },'rotated rectangular template preview');
    }
    await chooseCell(3,3);
    const placed=await savedParts();
    assert.equal(placed.length,count);
    assert.equal(await evaluate("document.querySelector('#maker-template-rotate').hidden"),true);
    if (id==='frame-15x11') {
      assert.equal(Math.max(...placed.map(p=>p.x)),13);
      assert.equal(Math.max(...placed.map(p=>p.y)),17);
      assert.equal(placed.find(p=>p.x===13 && p.y===4).turn,1,'side-facing holes rotate with the frame');
    }
    if (id==='i-3x5') {
      await poll(async()=>(await previewParts()).length>=count,'I-shaped template in 3D');
      assert.equal((await savedParts()).filter(p=>p.bore==='horizontal').length,3);
    }
    await click('#maker-undo');
    assert.equal((await savedParts()).length,0,'undo removes the entire template');
  }
  await setField('maker-builtin-template','straight','change');
  await setField('maker-template-length','1','input');
  await click('#maker-builtin-template-place');
  assert.equal(await evaluate("document.querySelector('#maker-template-length').validity.rangeUnderflow"),true);
  for (const length of [2,5]) {
    await setField('maker-template-length',String(length),'input');
    await click('#maker-builtin-template-place');
    assert.equal(await templateAngle(),'0°');
    if (length===5) {
      await hoverTemplateCell(3,18);
      await rotateTemplate();
      await poll(async()=>(await templatePreviewCells()).filter(([,y,color])=>y>20 && color===0xd23841).length===2,'rotated preview marks off-board cells');
      await chooseCell(3,18);
      assert.equal((await savedParts()).length,0);
      for (const angle of ['180°','270°','0°','90°']) {
        await rotateTemplate();
        assert.equal(await templateAngle(),angle);
      }
      await hoverTemplateCell(3,3);
      await poll(async()=>JSON.stringify((await templatePreviewCells()).map(p=>p.slice(0,2)))===JSON.stringify([[3,3],[3,4],[3,5],[3,6],[3,7]]),'rotated straight part preview');
    }
    await chooseCell(3,3);
    const parts=await savedParts();
    if (length===5) {
      assert.deepEqual(parts.map(p=>[p.x,p.y,p.turn]),[[3,3,0],[3,4,1],[3,5,1],[3,6,1],[3,7,2]]);
    }
    assert.deepEqual(parts.map(p=>p.shape),['two-rounded',...Array(length-2).fill('square'),'two-rounded']);
    assert.ok(parts.every(p=>!p.beam),'template cells remain individually editable');
    await chooseCell(3,3);
    await click('#maker-delete');
    assert.equal((await savedParts()).length,length-1,'delete one template cell');
    await click('#maker-clear');
  }
  await click('.builtin-templates summary');
  await click('[name="maker-shape"][value="beam"]');
  await setField('maker-bore-axis','y','change');
  await click('#maker-endpoints');
  await click('#maker-top');
  const beamStart=await screenPoint(5*8,-5*8), beamEnd=await screenPoint(8*8,-6*8);
  await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[beamStart]});
  await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[beamEnd]});
  await poll(()=>evaluate("document.querySelector('#maker-endpoint-count').textContent==='4 L'"),'endpoint beam snaps and previews four holes');
  await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.deepEqual((await savedParts()).map(p=>[p.x,p.y]),[[5,5],[6,5],[7,5],[8,5]]);
  await click('[name="maker-shape"][value="one-rounded"]');
  await chooseCell(5,6);
  await click('#maker-distance');
  await chooseCell(8,5);
  await chooseCell(5,6);
  assert.equal(await evaluate("document.querySelector('#maker-distance-result').textContent"),'25.3 mm');
  await click('#maker-range');
  await click('#maker-top');
  const corner1=await screenPoint(5*8,-5*8), corner2=await screenPoint(6*8,-6*8);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...corner1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...corner2});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...corner2});
  assert.equal(await evaluate("document.querySelectorAll('.maker-cell[aria-pressed=true]').length"),5);
  await click('#maker-rotate');
  await click('#maker-move');
  await chooseCell(8,8);
  const moved=await savedParts();
  assert.deepEqual(moved.map(p=>[p.x,p.y]),[[8,8],[8,9],[8,10],[8,11],[7,8]]);
  await click('#maker-copy');
  await chooseCell(8,8);
  assert.deepEqual(await savedParts(),moved,'blocked group placement is atomic');
  await chooseCell(14,11);
  await click('#maker-mirror');
  await chooseCell(5,13);
  const complete=await savedParts();
  assert.equal(complete.length,15);
  assert.ok(complete.every(p=>p.bore==='horizontal' && (!p.beam || p.diameter===4.9)));
  assert.equal(new Set(complete.filter(p=>p.beam).map(p=>p.beam)).size,3);
  await poll(()=>evaluate("window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName('technic-assembly').children.filter(m=>m.userData.cell!==undefined).length===15"),'mirrored group geometry');
  // Compare the actual surfaces. A quarter-turn can leave the grid footprint unchanged while rotating the bore.
  const sameReflectedProfile=await evaluate(`(()=>{
    const group=window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName('technic-assembly');
    function vertices(x,y,sign) {
      const points=group.children.find(m=>m.userData.cell===y*21+x).geometry.attributes.position;
      const keys=new Set();
      for(let i=0;i<points.count;i++) keys.add([sign*(points.getX(i)-8*x),points.getY(i)+8*y,points.getZ(i)].map(n=>Math.round(n*1000)).join(','));
      return keys;
    }
    const original=vertices(13,11,-1), mirror=vertices(6,13,1);
    return original.size===mirror.size && [...original].every(key=>mirror.has(key));
  })()`);
  assert.ok(sameReflectedProfile,'horizontal one-rounded part retains its mirrored bore axis and rounded corner');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-save-project').checkVisibility()"));
  await click('#maker-save-project');
  const projectText=await evaluate('window.__projectFile.text()');
  assert.deepEqual(JSON.parse(projectText).pieces,complete);
  await click('#maker-clear');
  const importFile=text=>evaluate(`(()=>{
    const files=new DataTransfer(); files.items.add(new File([${JSON.stringify(text)}],'design.json'));
    const input=document.querySelector('#maker-project-file');input.files=files.files;
    input.dispatchEvent(new Event('change'));
  })()`);
  await importFile(projectText);
  await poll(async()=>(await savedParts()).length===15,'open saved project');
  assert.deepEqual(await savedParts(),complete);
  await importFile('{"format":"technic-studio","version":1,"pieces":[{}]}');
  await poll(()=>evaluate("document.querySelector('#maker-status').textContent.includes('読み込めません')"),'invalid file rejected');
  assert.deepEqual(await savedParts(),complete);
  await click('#maker-undo');
  assert.equal((await savedParts()).length,0);
  await click('[name="maker-shape"][value="one-rounded"]');
  await setField('maker-bore-axis','y','change');
  await chooseCell(2,2);
  await setField('maker-selected-axis','vertical','change');
  assert.equal((await savedParts())[0].bore,'vertical');
  assert.equal(await evaluate("document.querySelector('#maker-bore-axis').value"),'y');
  await setField('maker-selected-axis','y','change');
  await click('#maker-mirror');
  await chooseCell(6,2);
  await chooseCell(2,2);
  await click('#maker-delete');
  await evaluate('window.__lastExport=null');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'mirrored horizontal part STL');
  const mirroredDiameter=await evaluate(`(async()=>{
    const data=new DataView(await window.__lastExport.arrayBuffer());
    let radius=Infinity;
    for(let face=0;face<data.getUint32(80,true);face++) for(let vertex=0;vertex<3;vertex++) {
      const pos=96+face*50+vertex*12;
      radius=Math.min(radius,Math.hypot(data.getFloat32(pos,true)-48,data.getFloat32(pos+8,true)-3.9));
    }
    return Number((radius*2).toFixed(2));
  })()`);
  assert.equal(mirroredDiameter,4.9,'exported mirror has a 4.9 mm bore along Y');
  await click('#maker-clear');
  await click('[name="maker-shape"][value="square"]');
  await setField('maker-bore-axis','vertical','change');
  await chooseCell(4,4);
  await poll(()=>evaluate("document.querySelector('.rotation-tools button').checkVisibility()"),'quarter-turn handles');
  await poll(()=>evaluate("window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName('technic-assembly').children.some(m=>m.userData.cell===88)"),'selected square ready to rotate');
  const pivot=await screenPoint(32,-32,3.9);
  const rollPoint=await evaluate(`(()=>{
    const r=document.querySelector('.rotation-tools [data-axis="x"]').getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  const quarterTurn={x:pivot.x-(rollPoint.y-pivot.y),y:pivot.y+(rollPoint.x-pivot.x)};
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...rollPoint});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...quarterTurn});
  assert.equal(await evaluate("document.querySelector('.rotation-tools canvas').checkVisibility()"),true);
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...quarterTurn});
  assert.equal((await savedParts())[0].bore,'horizontal');
  const sideways=await poll(()=>evaluate(`(()=>{
    const button=document.querySelector('.rotation-tools [data-axis="y"]');
    if(!button.checkVisibility()) return false;
    const r=button.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    return document.elementFromPoint(x,y)===button && {x,y};
  })()`),'sideways rotation arrow after forward rotation');
  await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',buttons:1,clickCount:1,...sideways});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...sideways});
  assert.deepEqual((await savedParts())[0].pose,[-3,1,-2]);
  await click('#maker-range');
  await chooseCell(4,4);
  await chooseCell(4,4);
  const shortcut=key=>evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},ctrlKey:true,bubbles:true,cancelable:true}))`);
  await shortcut('c');
  await setField('maker-level','1','change');
  await shortcut('v');
  await chooseCell(8,8);
  await poll(()=>evaluate("document.querySelector('#maker-status').textContent.includes('接続できる位置')"),'unsupported upper paste rejected');
  assert.equal((await savedParts()).length,1);
  await chooseCell(4,4);
  await poll(async()=>(await savedParts()).length===2,'supported upper paste committed');
  const stacked=await savedParts();
  assert.deepEqual(stacked.map(p=>[p.x,p.y,p.z??0]),[[4,4,0],[4,4,1]]);
  assert.deepEqual(stacked[1].pose,stacked[0].pose);
  await evaluate('window.__lastExport=null');
  await evaluate("document.querySelector('#maker-rotate-forward').click();document.querySelector('#maker-rotate-side').click()");
  await poll(async()=>JSON.stringify((await savedParts()).find(p=>p.z===1)?.pose)===JSON.stringify([2,-3,-1]),'queued forward and sideways turns on an upper layer');
  await click('#maker-undo');
  await click('#maker-undo');
  assert.deepEqual(await savedParts(),stacked,'both queued rotations have independent undo steps');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'supported stack exported without disconnected warning');
  const stackMesh=await exportedMesh();
  assert.deepEqual(stackMesh.dimensions,[7.8,7.8,15.8]);
  assert.equal(stackMesh.closed,true);
  await setField('maker-level','0','change');
  await chooseCell(4,4);
  await click('#maker-delete');
  await poll(()=>evaluate("document.querySelector('#maker-status').textContent.includes('接続できる位置')"),'removing sole support rejected');
  assert.equal((await savedParts()).length,2);
  await shortcut('d');
  await chooseCell(6,4);
  await poll(async()=>(await savedParts()).length===3,'Ctrl+D duplicate');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-save-project').checkVisibility()"));
  await click('#maker-save-project');
  const stackedProject=await evaluate('window.__projectFile.text()');
  await click('#maker-clear');
  await importFile(stackedProject);
  await poll(async()=>(await savedParts()).length===3,'layered project reopened');
  assert.deepEqual(await savedParts(),JSON.parse(stackedProject).pieces);
  await setField('maker-level','0','change');
  await chooseCell(4,4);
  await click('#maker-raise');
  assert.equal(await evaluate("document.querySelector('#maker-status').textContent"),'移動先の段にパーツがあります。');
  await chooseCell(6,4);
  await click('#maker-raise');
  await poll(()=>evaluate("document.querySelector('#maker-status').textContent.includes('接続できる位置')"),'floating layer move rejected');
  await click('#maker-move');
  await chooseCell(5,4);
  await poll(async()=>(await savedParts()).some(p=>p.x===5),'move next to stack');
  const beforeLift=await savedParts();
  await click('#maker-raise');
  await poll(()=>evaluate("document.querySelector('#maker-level').value==='1'"),'raise onto connected layer');
  assert.deepEqual((await savedParts()).find(p=>p.x===5),{...beforeLift.find(p=>p.x===5),z:1});
  await click('#maker-undo');
  assert.deepEqual(await savedParts(),beforeLift);
  await click('#maker-redo');
  await click('#maker-lower');
  await poll(()=>evaluate("document.querySelector('#maker-level').value==='0'"),'lower selection to base');
  assert.deepEqual((await savedParts()).find(p=>p.x===5),beforeLift.find(p=>p.x===5));
  await click('[name="maker-shape"][value="beam"]');
  await setField('beam-direction','0','change');
  await setField('beam-holes','3');
  await setField('beam-thickness','7.8');
  await chooseCell(6,4);
  await poll(async()=>(await savedParts()).filter(p=>p.beam).length===3,'three-hole beam placed');
  await click('#maker-range');
  await chooseCell(5,4);
  await chooseCell(6,4);
  const beforeGroupLift=await savedParts();
  await click('#maker-raise');
  await poll(()=>evaluate("document.querySelector('#maker-level').value==='1'"),'raise range including entire beam');
  const upperGroup=(await savedParts()).filter(p=>p.x>=5);
  assert.deepEqual(upperGroup,beforeGroupLift.filter(p=>p.x>=5).map(p=>({...p,z:1})));
  await click('#maker-undo');
  assert.deepEqual(await savedParts(),beforeGroupLift);
  // Place on a visible top face, identify contact faces, and show a rejected move.
  await click('#maker-pointer');
  await click('#maker-clear');
  await click('#maker-iso');
  await click('#maker-top');
  await click('[name=maker-shape][value=square]');
  await setField('maker-bore-axis','vertical','change');
  await chooseCell(8,8);
  const sceneObject=name=>"window.__tileformScenes.find(s=>s.getObjectByName('technic-assembly')).getObjectByName("+JSON.stringify(name)+")";
  await poll(()=>evaluate(sceneObject('connection-faces')+".children[0]?.geometry.attributes.position.count>0"),'exposed connection faces');
  const layoutBeforeHide=await savedParts();
  await click('#maker-hide-parts');
  assert.equal(await evaluate("document.querySelector('#maker-show-parts').disabled"),false);
  assert.equal(await evaluate(sceneObject('technic-assembly')+".children.filter(m=>m.userData.cell===176).every(m=>!m.visible)"),true);
  assert.ok(await evaluate("document.querySelector('[data-cell=\"176\"]').classList.contains('part-hidden')"));
  assert.deepEqual(await savedParts(),layoutBeforeHide);
  await evaluate('window.__lastExport=null');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'hidden part remains in STL');
  assert.deepEqual((await exportedMesh()).dimensions,[7.8,7.8,7.8]);
  await click('#maker-show-parts');
  assert.equal(await evaluate("document.querySelector('#maker-show-parts').disabled"),true);
  await click('[name=maker-shape][value=square]');
  await poll(()=>evaluate(sceneObject('connection-faces')+".visible"),'shown part accepts placement again');
  await click('.more-tools summary');
  await click('#maker-workplane');
  const workplanePoint=await screenPoint(67,-61,7.8);
  for(const type of ['mousePressed','mouseReleased']) {
    await send('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...workplanePoint});
  }
  assert.equal(await evaluate("document.querySelector('#maker-level').value"),'1');
  await setField('maker-level','0','change');
  await click('[name=maker-shape][value=square]');
  await poll(()=>evaluate(sceneObject('connection-faces')+".visible"),'ready to place after using the workplane picker');
  const rim=await screenPoint(67,-61,7.8);
  const mouse=(type,point)=>send('Input.dispatchMouseEvent',{type,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1,...point});
  await mouse('mousePressed',rim); await mouse('mouseReleased',rim);
  await poll(async()=>(await savedParts()).some(p=>p.z===1),'tap upper face');
  await click('#maker-pointer');
  await click('#maker-lower');
  assert.equal(await evaluate("document.querySelector('#maker-status').textContent"),'移動先の段にパーツがあります。');
  assert.ok(await evaluate(sceneObject('rejected-placement')+".children.length>0"));
  await click('#maker-clear');
  await click('[name=maker-shape][value=beam]');
  await setField('beam-holes','4');
  await setField('beam-thickness','7.8');
  await setField('beam-direction','0','change');
  await chooseCell(8,8);
  await click('.rotation-tools [data-axis="y"]');
  await poll(async()=>(await savedParts()).some(p=>p.z===3),'Y handle stands the complete beam on its far end');
  assert.ok((await savedParts()).every(p=>p.x===11 && p.y===8));
  await click('#maker-undo');
  await click('#maker-stand');
  await poll(async()=>(await savedParts()).filter(p=>p.z).length===3,'beam stood upright');
  assert.ok((await savedParts()).every(p=>p.x===8 && p.y===8 && p.bore==='horizontal'));
  await evaluate('window.__lastExport=null');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate('Boolean(window.__lastExport)'),'one connected upright beam');
  const pillar=await exportedMesh();
  assert.deepEqual(pillar.dimensions,[7.8,7.8,31.8]); assert.ok(pillar.closed);
  await click('#maker-undo');
  await click('#maker-pointer');
  await click('[name=maker-shape][value=square]');
  const fingerCell=await screenPoint(80,-88);
  await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[fingerCell]});
  await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:fingerCell.x+5,y:fingerCell.y+2}]});
  assert.ok(await evaluate("document.querySelector('#touch-loupe').checkVisibility()"));
  await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await click('#maker-pointer');
  await chooseCell(8,8);
  await evaluate("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))");
  assert.equal((await savedParts()).find(p=>p.offset===0).x,9);
  await click('#maker-multi');
  await chooseCell(10,11);
  assert.ok(await evaluate("document.querySelector('#maker-selection-name').textContent.includes('2')"));
  await chooseCell(10,11);
  await click('#maker-pointer');
  await chooseCell(9,8);
  await click('#maker-iso');
  const beforeSelectionFocus=await cameraState();
  await click('#maker-focus');
  assert.ok((await cameraState()).span<beforeSelectionFocus.span,'selection framed closely');
  await setField('maker-level','1','change');
  await click('#maker-isolate');
  assert.ok(await evaluate(sceneObject('technic-assembly')+".children.every(m=>m.material.transparent)"));
  await click('#maker-isolate');
  await setField('maker-level','0','change');
  await chooseCell(9,8);
  assert.ok((await evaluate("document.querySelector('#maker-undo').title")).includes('ビーム'));
  await click('#maker-top');
  const grip=await evaluate("(()=>{const r=document.querySelector('.beam-grips button:last-child').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()");
  const endA=await screenPoint(96,-64,3.9),endB=await screenPoint(104,-64,3.9);
  const longer={x:grip.x+endB.x-endA.x,y:grip.y+endB.y-endA.y};
  await mouse('mousePressed',grip); await mouse('mouseMoved',longer); await mouse('mouseReleased',longer);
  assert.equal((await savedParts()).filter(p=>p.beam).length,5);
  await chooseCell(10,11);
  await setField('maker-align-axis','X','change');
  await click('#maker-align');
  await chooseCell(12,8);
  assert.ok((await savedParts()).some(p=>p.x===12 && p.y===11));
  await click('#maker-axes');
  await poll(()=>evaluate(sceneObject('bore-centerlines')+".geometry.attributes.position.count===2"),'selected pin axis line');
  await click('#maker-axes');
  await setField('maker-repeat-count','2'); await setField('maker-repeat-gap','2');
  await click('#maker-repeat');
  const copies=(await savedParts()).filter(p=>p.y===11).map(p=>p.x).sort((a,b)=>a-b);
  assert.deepEqual(copies,[12,14,16]);
  await setField('maker-template-name','Bracket');
  await click('#maker-template-save');
  await poll(()=>evaluate("document.querySelector('#maker-template-list').selectedOptions[0]?.text==='Bracket'"),'template saved');
  await click('#maker-template-open');
  await chooseCell(7,11);
  assert.ok((await savedParts()).some(p=>p.x===7&&p.y===11));
  await click('#maker-panel');
  assert.equal(await evaluate("document.querySelector('#part-inspector').checkVisibility()"),false);
  await click('#maker-panel');
  const libraryDesign=await savedParts();
  await click('#maker-clear'); await click('#maker-recover');
  assert.deepEqual(await savedParts(),libraryDesign);
  await setField('maker-design-name','Fixture');
  await click('#maker-design-save');
  await poll(()=>evaluate("document.querySelector('#maker-design-list').selectedOptions[0]?.text==='Fixture'"),'design saved');
  await click('#maker-clear');await click('#maker-design-open');
  assert.deepEqual(await savedParts(),libraryDesign);
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-export').checkVisibility()"));
  await click('#maker-export');
  await poll(()=>evaluate("document.querySelector('#export-review').open"),'review separated parts');
  await click('#review-inspect');await click('#maker-next-component');
  assert.ok((await evaluate("document.querySelector('#maker-next-component').textContent")).includes('1 /'));
  await click('#maker-end-inspection');
  await evaluate('window.__lastExport=null');
  await click('#maker-calibration');
  await poll(()=>evaluate("window.__lastFilename?.includes('Technic_Fit_5.0mm_4.9mm_v') && Boolean(window.__lastExport)"),'fit coupon exported');
  const coupon=await exportedMesh();assert.ok(coupon.closed);assert.deepEqual(coupon.dimensions,[15.8,7.8,7.8]);
  const diameters=await evaluate(`(async()=>{
    const data=new DataView(await window.__lastExport.arrayBuffer()), radii=[Infinity,Infinity];
    for(let i=0;i<data.getUint32(80,true);i++) for(let j=0;j<3;j++){
      const offset=96+i*50+j*12,x=data.getFloat32(offset,true),y=data.getFloat32(offset+4,true),z=data.getFloat32(offset+8,true);
      if(x<4) radii[0]=Math.min(radii[0],Math.hypot(x,y));
      else radii[1]=Math.min(radii[1],Math.hypot(x-8,z-3.9));
    }
    return radii.map(r=>Number((r*2).toFixed(2)));
  })()`);
  assert.deepEqual(diameters,[5,4.9]);
  await click('#maker-pointer');
  await click('#maker-iso');
  await click('#maker-note');
  await click('#maker-top');
  const notePoint=await screenPoint(80,-80);
  await mouse('mousePressed',notePoint); await mouse('mouseReleased',notePoint);
  await poll(()=>evaluate("document.querySelector('#note-dialog').open"),'note placement dialog');
  await setField('maker-note-text','穴の位置を確認');
  await click('#note-dialog button[type=submit]');
  assert.equal(await evaluate("document.querySelector('.note-pin').textContent"),'穴の位置を確認');
  await click('.note-pin');
  await setField('maker-note-text','穴の位置を修正');
  await click('#note-dialog button[type=submit]');
  await click('#maker-undo');
  assert.equal(await evaluate("document.querySelector('.note-pin').textContent"),'穴の位置を確認');
  await click('#maker-export-menu');
  assert.ok(await evaluate("document.querySelector('#maker-save-project').checkVisibility()"));
  await click('#maker-save-project');
  const annotatedDesign=await evaluate('window.__projectFile.text()');
  assert.equal(JSON.parse(annotatedDesign).notes[0].text,'穴の位置を確認');
  await click('.note-pin');
  await click('#maker-note-delete');
  assert.equal(await evaluate("document.querySelectorAll('.note-pin').length"),0);
  await importFile(annotatedDesign);
  await poll(()=>evaluate("document.querySelector('.note-pin')?.textContent==='穴の位置を確認'"),'note imported with design');

  await click('#maker-range');
  await chooseCell(12,11);await chooseCell(16,11);
  await click('.more-tools summary');
  await click('#maker-group');
  const grouped=(await savedParts()).filter(p=>p.y===11&&p.x>=12);
  assert.equal(grouped.length,3);
  assert.ok(grouped[0].group && grouped.every(p=>p.group===grouped[0].group));
  await chooseCell(8,8);
  await chooseCell(14,11);
  assert.equal(await evaluate("document.querySelector('#maker-selection-name').textContent"),'3個を選択');
  await click('.more-tools summary');
  await click('#maker-ungroup');
  assert.ok((await savedParts()).filter(p=>p.y===11&&p.x>=12).every(p=>!p.group));
  await click('.more-tools summary');
  await click('#maker-share-project');
  await poll(()=>evaluate("!document.querySelector('#maker-share-copy').disabled"),'share link ready');
  const sharedUrl=await evaluate("document.querySelector('#maker-share-url').value");
  assert.ok(new URL(sharedUrl).hash.startsWith('#design='));
  const sharedParts=await savedParts();
  const sharedNotes=await evaluate("JSON.parse(localStorage.getItem('tileform.beta.assembly.v1')).notes");
  await evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__copiedLink=value;}}})");
  await click('#maker-share-copy');
  await poll(()=>evaluate("Boolean(window.__copiedLink)"),'share link copied');
  assert.equal(await evaluate('window.__copiedLink'),sharedUrl);
  await click('#share-design form button');
  await click('#maker-clear');
  await evaluate(`location.hash=${JSON.stringify(new URL(sharedUrl).hash)}`);
  await poll(()=>evaluate("document.querySelector('#open-shared-design').open"),'incoming shared design');
  assert.equal((await savedParts()).length,0,'shared design is only loaded on confirmation');
  await click('#open-shared-design form button');
  await poll(()=>evaluate("location.hash===''"),'cancel clears the share hash');
  assert.equal((await savedParts()).length,0);
  const recipientPage=new URL(sharedUrl);
  recipientPage.searchParams.set('receiver','1');
  const beforeShareNav=await evaluate('performance.timeOrigin');
  await send('Page.navigate',{url:recipientPage.href});
  await poll(()=>evaluate(`performance.timeOrigin!==${beforeShareNav} && document.querySelector('#open-shared-design')?.open`),'shared design opens on a new page');
  await click('#maker-open-shared');
  await poll(async()=>(await savedParts()).length===sharedParts.length,'shared parts loaded for editing');
  assert.deepEqual(await savedParts(),sharedParts);
  assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('tileform.beta.assembly.v1')).notes"),sharedNotes);
  await click('#maker-undo');
  assert.equal((await savedParts()).length,0,'opening shared design can be undone');
  await click('#maker-redo');
  assert.deepEqual(await savedParts(),sharedParts);
  const libraryTime=await evaluate('performance.timeOrigin');
  await send('Page.reload');await poll(()=>evaluate(`performance.timeOrigin!==${libraryTime} && (${betaReady})`),'reopen saved libraries');
  await poll(()=>evaluate("document.querySelector('#maker-template-list').selectedOptions[0]?.text==='Bracket' && document.querySelector('#maker-design-list').selectedOptions[0]?.text==='Fixture'"),'named assets survive reload');
  assert.deepEqual(await savedParts(),libraryDesign);
  await click('.layout-options summary');
  await click('#maker-reset');
  assert.ok(await evaluate("document.querySelector('#reset-beta').matches(':modal')"));
  await click('#reset-beta button[type=submit]');
  assert.deepEqual(await savedParts(),libraryDesign);
  await click('#maker-reset');
  const beforeReset=await evaluate('performance.timeOrigin');
  await click('#reset-beta-confirm');
  await poll(()=>evaluate(`performance.timeOrigin!==${beforeReset} && (${betaReady})`),'reset beta');
  assert.equal(await evaluate("Object.keys(localStorage).filter(k=>k.startsWith('tileform.beta.')).length"),0);
  assert.equal(await evaluate("document.querySelectorAll('.maker-cell .maker-piece:not([hidden])').length"),4);
  assert.equal(await evaluate("document.querySelector('#maker-level').value==='0' && document.querySelector('#maker-undo').disabled && !document.querySelector('#maker-design-list').length && !document.querySelector('#maker-template-list').length"),true);
  const rtcCandidates=await evaluate(`(async()=>{
    if(!globalThis.RTCPeerConnection) return false;
    const peer=new RTCPeerConnection();
    try {
      peer.createDataChannel('probe');
      await peer.setLocalDescription(await peer.createOffer());
      for(let i=0;i<20 && peer.iceGatheringState!=='complete';i++) await new Promise(r=>setTimeout(r,100));
      return /^a=candidate:/m.test(peer.localDescription.sdp);
    } finally { peer.close(); }
  })()`);
  if(!rtcCandidates) {
    console.log('No native ICE candidates. Testing live editing with an in-memory data channel.');
    await evaluate(`(()=>{
      window.__realRTC=globalThis.RTCPeerConnection;
      const offers=new Map();
      const candidate='a=candidate:fixture';
      function pair() {
        const first={},second={};
        for(const [local,remote] of [[first,second],[second,first]]) {
          local.readyState='connecting';
          local.send=data=>queueMicrotask(()=>remote.onmessage?.({data}));
        }
        return [first,second];
      }
      globalThis.RTCPeerConnection=class {
        iceGatheringState='complete';
        createDataChannel() {
          [this.channel,this.remoteChannel]=pair();
          return this.channel;
        }
        async createOffer() {
          this.key=crypto.randomUUID();
          offers.set(this.key,this);
          return {type:'offer',sdp:candidate+' '+this.key};
        }
        async createAnswer() {return {type:'answer',sdp:candidate+' '+this.key};}
        async setLocalDescription(description) {this.localDescription=description;}
        async setRemoteDescription(description) {
          this.key=description.sdp.split(' ').at(-1);
          const host=offers.get(this.key);
          if(description.type==='offer') {
            host.guest=this;
            this.channel=host.remoteChannel;
            this.ondatachannel?.({channel:this.channel});
          } else {
            for(const channel of [this.channel,this.remoteChannel]) channel.readyState='open';
            queueMicrotask(()=>{
              host.guest.channel.onopen?.();
              host.channel.onopen?.();
            });
          }
        }
        close() {
          for(const channel of [this.channel,this.remoteChannel]) {
            if(channel && channel.readyState!=='closed') {
              channel.readyState='closed';queueMicrotask(()=>channel.onclose?.());
            }
          }
        }
      };
    })()`);
  }
  const storedNotes=()=>evaluate("JSON.parse(localStorage.getItem('tileform.beta.assembly.v1'))?.notes ?? []");
  const notesBeforeLocalEdit=await storedNotes();
  await click('#maker-note');
  await chooseCell(17,14);
  await setField('maker-note-text','同時編集前のメモ');
  await click('#note-dialog button[type=submit]');
  const notesBeforeLive=await storedNotes();
  await click('.more-tools summary');
  await click('#maker-live');
  assert.equal(await evaluate("document.querySelector('#maker-live-output-step').checkVisibility()"),false);
  assert.equal(await evaluate("document.querySelector('#maker-live-join').disabled"),true);
  await click('#maker-live-invite');
  await poll(()=>evaluate("document.querySelector('#maker-live-code').value.length>100"),'live invitation link');
  assert.equal(await evaluate("document.querySelector('#maker-live-role').textContent"),'主催者');
  assert.equal(await evaluate("document.querySelector('#maker-live-connect').disabled"),true);
  assert.equal(await evaluate("document.querySelector('#maker-live-output-step').checkVisibility()"),true);
  const invitationUrl=await evaluate("document.querySelector('#maker-live-code').value");
  const wrongReply=new URL(invitationUrl);
  wrongReply.hash=wrongReply.hash.replace(/live-invite=[^.]*/,'live-reply=ef0097a1-2923-4a28-9bc9-be0b43607c18');
  await evaluate(`location.hash=${JSON.stringify(wrongReply.hash)}`);
  await poll(()=>evaluate("document.querySelector('#maker-live-status').textContent.includes('このタブで作成した招待')"),'unrelated reply reported');
  assert.equal(await evaluate("document.querySelector('#maker-live-code').value"),invitationUrl);
  await click('#live-design form button');
  await click('.more-tools summary');
  await click('#maker-live');
  assert.equal(await evaluate("document.querySelector('#maker-live-code').value"),invitationUrl,'closing unrelated reply preserves pending invitation');
  const replyUrl=await evaluate(`(async()=>{
    const {liveDesign,invitationLink,readInvitationLink}=await import('./beta/live-design.js?v=2');
    const link=readInvitationLink(${JSON.stringify(invitationUrl)},location.href);
    window.__guestBoard={cells:new Map(),notes:[]};
    window.__liveGuest=liveDesign({
      read:()=>window.__guestBoard,
      apply:state=>{window.__guestBoard=state;},
      validate:async()=>true,
      onState:state=>{window.__guestPeerState=state;},
      onNotice:message=>{window.__guestNotice=message;}
    });
    const code=await window.__liveGuest.join(link.code);
    return invitationLink(location.href,'reply',{id:link.id,code});
  })()`);
  await click('#live-design form button');
  await evaluate(`(async()=>{
    const {readInvitationLink}=await import('./beta/live-design.js?v=2');
    const channel=new BroadcastChannel('technic-studio-live-links');
    channel.postMessage({type:'reply',link:readInvitationLink(${JSON.stringify(replyUrl)},location.href)});
    channel.close();
  })()`);
  await poll(()=>evaluate(`document.querySelector('#live-design').open &&
    document.querySelector('#maker-live-input').value===${JSON.stringify(replyUrl)}`),'reply forwarded to the waiting host tab');
  assert.equal(await evaluate("document.querySelector('#maker-live-connect').disabled"),false);
  await click('#maker-live-connect');
  await poll(()=>evaluate("window.__guestPeerState?.connected===1 && window.__guestBoard.cells.size>0"),'guest received host design');
  assert.equal(await evaluate("document.querySelector('#maker-live-input-step').checkVisibility()"),false);
  await click('#live-design form button');
  await click('#maker-pointer');
  await click('#maker-note');
  await chooseCell(17,15);
  await setField('maker-note-text','ライブ共有');
  await click('#note-dialog button[type=submit]');
  await poll(()=>evaluate("window.__guestBoard.notes.some(n=>n.text==='ライブ共有')"),'host note synced to guest');
  await evaluate(`(()=>{
    const b=window.__guestBoard;
    const cells=new Map(b.cells).set(16*21+5,{x:5,y:16,shape:'square',turn:0});
    window.__guestBoard={cells,notes:[...b.notes,{id:crypto.randomUUID(),x:5,y:16,z:0,text:'ゲストの変更'}]};
    window.__liveGuest.publish(window.__guestBoard);
  })()`);
  await poll(()=>evaluate("JSON.parse(localStorage.getItem('tileform.beta.assembly.v1')).notes.some(n=>n.text==='ゲストの変更')"),'guest note synced to host');
  assert.ok((await savedParts()).some(p=>p.x===5 && p.y===16));
  await click('.more-tools summary');
  await click('#maker-live');
  await click('#maker-live-stop');
  await click('#live-design form button');
  const notesAfterLive=await storedNotes();
  await click('#maker-undo');
  assert.deepEqual(await storedNotes(),notesBeforeLive,'one undo removes the whole live edit session');
  await click('#maker-undo');
  assert.deepEqual(await storedNotes(),notesBeforeLocalEdit,'the next undo removes the prior local edit');
  await click('#maker-redo');
  await click('#maker-redo');
  assert.deepEqual(await storedNotes(),notesAfterLive,'redo restores the whole live edit session');
  await evaluate(`location.hash=${JSON.stringify(new URL(invitationUrl).hash)}`);
  await poll(()=>evaluate(`document.querySelector('#live-design').open &&
    document.querySelector('#maker-live-input').value===${JSON.stringify(invitationUrl)}`),'invite link prefills the join dialog');
  assert.equal(await evaluate("document.querySelector('#maker-live-join').disabled"),false);
  await send('Emulation.setDeviceMetricsOverride',{width:320,height:568,deviceScaleFactor:1,mobile:true});
  assert.equal(await evaluate(`(async()=>{
    await new Promise(requestAnimationFrame);
    const dialog=document.querySelector('#live-design');
    const rect=dialog.getBoundingClientRect();
    return rect.left>=0 && rect.right<=innerWidth && dialog.scrollWidth<=dialog.clientWidth+1;
  })()`),true,'live invite dialog fits a narrow phone');
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:844,deviceScaleFactor:1,mobile:false});
  assert.equal(await evaluate('location.hash'),'');
  await click('#live-design form button');
  if(!rtcCandidates) await evaluate('globalThis.RTCPeerConnection=window.__realRTC');
  await click('#normal-link');
  await poll(()=>evaluate("Boolean(document.querySelector('#beta-link')) && !document.querySelector('#export')?.disabled"),'standard app from beta');
  await poll(async()=>(await counts()).length>0,'standard split list restored after navigation');
  assert.deepEqual(await standardSettings(),standardBeforeBeta);
  assert.deepEqual(await counts(),[['3,4',1],['2,4',1],['5,4',3]]);
  console.log('Beta browser checks passed: Technic-only workspace, navigation, isolated settings, custom and preset Technic STLs, assembly editing and automatic inside fillets');

  await evaluate("localStorage.setItem('tileform.settings.v1','broken JSON')");
  await reloadReady('corrupt settings fallback');
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"),'Tile_2×4');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:"Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Storage disabled','SecurityError');}});"});
  await reloadReady('disabled storage fallback');
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"),'Tile_2×4');
  assert.equal(await evaluate("document.querySelector('.settings-storage #settings-note')===null && document.querySelector('#help #settings-note')!==null"),true);
  await evaluate("document.querySelector('#help-open').click()");
  assert.equal(await evaluate("document.querySelector('#help').lastElementChild.querySelector('a').getAttribute('href')"),'./changelog.html');
  for(const width of [320,390,1280]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:width<760});
    await verifyReadableText();
    assert.equal(await evaluate("document.querySelector('#help').scrollWidth<=document.querySelector('#help').clientWidth+1"),true,'help text must fit');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#help .keep-text')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.textContent)"),[],'semantic phrases must fit');
  }
  const beforeHistory=await evaluate("({url:location.href,name:document.querySelector('#project-name').textContent,scroll:document.querySelector('#help').scrollTop})");
  await evaluate("document.querySelector('.help-history a').click()");
  await poll(()=>evaluate("document.querySelector('#history-dialog').open && document.querySelectorAll('#history-dialog .release').length===36"),'history popup');
  assert.equal(await evaluate("document.querySelector('#help').open"),false);
  assert.equal(await evaluate("location.href"),beforeHistory.url);
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"),beforeHistory.name);
  for(const width of [320,390,1280]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:width<760});
    await verifyReadableText();
    assert.equal(await evaluate("document.querySelector('#history-dialog').scrollWidth<=document.querySelector('#history-dialog').clientWidth+1"),true);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#history-dialog time')].filter(el=>el.getClientRects().length!==1||el.scrollWidth>el.clientWidth+1).map(el=>el.textContent)"),[],'dates must stay together');
  }
  await evaluate("document.querySelector('#history-close').click()");
  await poll(()=>evaluate("document.querySelector('#help').open && !document.querySelector('#history-dialog').open"),'return to help');
  assert.equal(await evaluate("document.activeElement===document.querySelector('.help-history a')"),true);
  await evaluate("document.querySelector('.help-history a').click()");
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await poll(()=>evaluate("document.querySelector('#help').open && !document.querySelector('#history-dialog').open"),'escape returns to help');
  await send('Page.navigate',{url:origin+'/changelog.html'});
  await poll(()=>evaluate("document.querySelectorAll('.release').length===36"),'release history');
  assert.equal(await evaluate("document.querySelector('.release-version').textContent"),'v'+version);
  assert.equal(await evaluate("[...document.querySelectorAll('time')].every(t=>!Number.isNaN(Date.parse(t.dateTime))&&/\\d{4}\\/\\d{2}\\/\\d{2} \\d{2}:\\d{2}/.test(t.textContent))"),true);
  for(const width of [320,390,1280]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:width<760});
    await verifyReadableText();
  }
  assert.equal(await evaluate("document.querySelectorAll('#upcoming li').length"),6);
  assert.equal(await evaluate("document.querySelector('.back-link').getAttribute('href')"),'./');
  const sitemapResponse = await fetch(origin+'/sitemap.xml');
  assert.ok(sitemapResponse.ok);
  const sitemap = await sitemapResponse.text();
  const publicRoot = 'https://ecleaire.github.io/tileform-studio/';
  assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match=>match[1]),
    ['', 'guide.html', 'en.html', 'changelog.html'].map(page=>publicRoot+page));
  for(const [page,lang] of [['guide.html','ja'],['en.html','en']]){
    await send('Page.navigate',{url:origin+'/'+page});
    await poll(()=>evaluate("Boolean(document.querySelector('main .launch'))"),page);
    assert.equal(await evaluate("document.documentElement.lang"),lang);
    assert.equal(await evaluate("document.querySelector('[rel=canonical]').href"),publicRoot+page);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[rel=alternate][hreflang]')].map(link=>[link.hreflang,link.href])"),
      [['ja',publicRoot+'guide.html'],['en',publicRoot+'en.html']]);
    assert.equal(await evaluate("document.querySelector('main .launch').getAttribute('href')"),'./?lang='+lang);
  }
  await evaluate("document.querySelector('main .launch').click()");
  await poll(()=>evaluate("document.documentElement.lang==='en' && document.querySelector('#model-status')?.textContent.includes('Assembled') && !document.querySelector('#export')?.disabled"),'English app from guide');
  console.log('Browser smoke checks passed (desktop and mobile): asset version consistency, preview orientation, startup, presets, maximum size, persisted custom selection, full reset, visible mobile labels, unavailable storage, progress, cancellation and restart, binary STL export');
}catch(error){
  console.error('Browser test failed:',error?.stack||error);
  if(inspectPage){
    try{
      const status=await inspectPage("({url:location.href,ready:document.readyState,loading:document.querySelector('#loading')?.textContent,modelStatus:document.querySelector('#model-status')?.textContent,exportDisabled:document.querySelector('#export')?.disabled})");
      console.error('Page state:',JSON.stringify(status));
    }catch(e){console.error('Unable to inspect page:',e.message);}
  }
  console.error('Chrome diagnostics:',chromeErrors.slice(-3000));
  throw error;
}finally{
  ws?.close();browser.kill('SIGKILL');server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  try{rmSync(dir,{recursive:true,force:true,maxRetries:12,retryDelay:300});}
  catch(e){console.warn('Browser temp cleanup deferred:',e.message);}
}
