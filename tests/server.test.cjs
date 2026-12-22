'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {step}=require('./block.cjs');
const {area}=require('../lib/area.cjs');
const site={east:837400.125,north:821234.5,height:15,rotation:0};

test('coverage rotates with model, scales around the site and refuses unsafe extents',()=>{
  const bounds=[-10,0,-20,10,15,20];
  const {east:e,north:n}=site;
  assert.deepEqual(area(bounds,site,2).envelope,[e-20,n-40,e+20,n+40]);
  const rotated=area(bounds,{...site,rotation:90},2);
  assert.deepEqual(rotated.envelope,[e-40,n-20,e+40,n+20]);
  assert.throws(()=>area(bounds,site,5));
  assert.throws(()=>area([0,0,0,10000,10,11000],site,2));
  for(const v of [{east:1},{height:NaN},{rotation:700},{north:'837500'}])
    assert.throws(()=>area(bounds,{...site,...v},2));
});

test('localhost HTTP import, export, cache, placement, offline map and access restrictions',async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'echo-site-http-'));
  process.env.DATA_DIR=tmp;
  process.env.TILE_DIR=path.join(tmp,'empty');
  process.env.NATIVE_CACHE='';
  process.env.OFFLINE_ONLY='1';
  process.env.IN_CONTAINER='0';
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const s=await require('../server.cjs').start(0);
  t.after(()=>s.close());
  const root='http://127.0.0.1:'+s.address().port;
  const headers={'X-EchoBIM':'1',Origin:root};
  const call=(url,body,h=headers)=>fetch(root+url,{method:'POST',headers:h,body});
  async function job(url,body){
    const r=await call(url,body);
    assert.equal(r.status,200);
    const values=(await r.text()).trim().split('\n').map(line=>JSON.parse(line));
    assert.ok(values[0].progress);
    assert.ok(!JSON.stringify(values).includes(tmp));
    assert.ok(values.at(-1).result,values.at(-1).error);
    return values.at(-1).result;
  }
  const url='/api/import?name=site.ifc';
  const bytes=step({x:site.east,y:site.north,z:site.height});
  // A no-referrer page in WebKit can send a literal null Origin for the
  // viewer's mode: same-origin POST. Do not relax the access check for it.
  const page=await fetch(root+'/');
  assert.equal(page.headers.get('referrer-policy'),'same-origin');
  const html=await page.text();
  assert.match(html,/class="brand"><img src="\/echo-128\.png"/);
  assert.match(html,/rel="apple-touch-icon" href="\/echo-256\.png"/);
  assert.match(html,/rel="icon" href="\/echo-32\.png"/);
  const manifest=await fetch(root+'/site.webmanifest');
  assert.equal(manifest.headers.get('content-type'),'application/manifest+json');
  const icons=(await manifest.json()).icons;
  for(const {src,sizes} of [...icons,{src:'/echo-32.png',sizes:'32x32'}]){
    const response=await fetch(root+src);
    assert.equal(response.headers.get('content-type'),'image/png');
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.toString('ascii',1,4),'PNG');
    assert.equal(bytes.readUInt32BE(16)+'x'+bytes.readUInt32BE(20),sizes);
  }
  assert.equal((await fetch(root+'/favicon.ico')).headers.get('content-type'),'image/x-icon');
  const local={...headers,'Sec-Fetch-Mode':'same-origin','Sec-Fetch-Site':'same-origin'};
  for (const invalid of [{Origin:'null'}, {Origin:'http://127.0.0.1:1'},
                          {'Sec-Fetch-Site':'cross-site'}, {'Sec-Fetch-Site':'same-site'}]) {
    const response=await call(url,bytes,{...local,...invalid});
    assert.equal(response.status,403);
    assert.equal((await response.json()).code,'LOCAL_ACCESS');
  }
  assert.deepEqual(await (await fetch(root+'/api/models')).json(),[]);
  assert.equal((await call(url,bytes,{})).status,403);
  assert.equal((await call(url,bytes,{...headers,Origin:'https://unrelated.example'})).status,403);
  assert.equal((await call('/api/import?name=..%2Fsite.ifc',bytes)).status,400);
  assert.equal((await fetch(root+'/.env')).status,404);
  const demo=await (await fetch(root+'/api/demo')).json();
  assert.equal(demo.tiles.length,9);
  for(const item of demo.tiles)assert.equal((await fetch(root+item.url,{method:'HEAD'})).status,200);
  for(const file of ['/','/app.js','/vendor/three/three.module.js','/vendor/addons/controls/OrbitControls.js','/vendor/basis/basis_transcoder.wasm']){
    const r=await fetch(root+file,{method:'HEAD'});
    assert.equal(r.status,200);
    assert.ok(r.headers.get('content-security-policy').includes("connect-src 'self'"));
  }
  const model=await job(url,bytes);
  assert.equal(model.cached,false);
  assert.equal(model.anchor.east,site.east);
  assert.equal(model.anchor.north,site.north);
  assert.ok(!fs.readdirSync(tmp).some(f=>f.endsWith('.ifc')));
  const base='/api/models/'+model.id+'/';
  assert.deepEqual(await (await fetch(root+base+'coordinates')).json(),model.coordinates);
  const frag=Buffer.from(await (await fetch(root+base+'source.frag')).arrayBuffer());
  assert.equal(frag.length,model.fragBytes);
  assert.equal((await fetch(root+base+'complete.json')).status,404);
  const again=await job('/api/import?name=export.frag',frag);
  assert.deepEqual(again.anchor,model.anchor);
  const data={id:model.id,anchor:{...site,height:20,rotation:90},factor:3};
  for(const [mode,expected] of [['download',403],['invalid',400]]){
    const res=await call('/api/tiles',JSON.stringify({...data,mode}));
    assert.equal(res.status,expected);
    assert.notEqual((await res.json()).code,'LOCAL_ACCESS');
  }
  const result=await job('/api/tiles',JSON.stringify({...data,mode:'offline'}));
  assert.deepEqual(result.tiles,[]);
  assert.deepEqual(result.envelope,[site.east-3,site.north-6,site.east+3,site.north+6]);
  const hit=await job(url,bytes);
  assert.equal(hit.cached,true);
  assert.equal(hit.anchor.height,20);
  assert.equal(hit.anchor.rotation,90);
  assert.equal(hit.factor,3);
  const list=await (await fetch(root+'/api/models')).json();
  assert.equal(list.length,2);
  const ids=[model.id,again.id];
  const other={east:site.east+24,north:site.north+12,height:3,rotation:0};
  const combined=await job('/api/tiles',JSON.stringify({id:again.id,models:ids,anchor:other,factor:2,mode:'offline'}));
  assert.deepEqual(combined.clip.map(v=>Math.round(v)),[-2,-14,28,4]);
  assert.deepEqual(combined.envelope,[site.east-2,site.north-4,site.east+28,site.north+14]);
  const after=await (await fetch(root+'/api/models')).json();
  assert.equal(after.find(m=>m.id===model.id).anchor.height,20);
  for(const models of [[],[model.id,model.id],[model.id,'demo'],[model.id,'../']]){
    const res=await call('/api/tiles',JSON.stringify({...data,models,mode:'offline'}));
    assert.equal(res.status,400);
  }

  // Two storey exports, one draft and one in native HK metres. Even if
  // the draft is active first, the server and renderer need the same origin.
  const floor=(x,z,draft=false)=>step({x,y:site.north,z,mapped:draft,scale:304.8,
    crs:'EPSG:6326',conversion:'0.,0.,0.,1.,0.'}).replace('#15=IFC',[
      "#31=IFCBUILDINGSTOREY('0000000000000000000003',$,'0mPD',$,$,#34,$,$,.ELEMENT.,0.);",
      "#32=IFCBUILDINGSTOREY('0000000000000000000004',$,'GF',$,$,#37,$,$,.ELEMENT.,9100.);",
      "#33=IFCBUILDINGSTOREY('0000000000000000000005',$,'7/F',$,$,#40,$,$,.ELEMENT.,52350.);",
      '#34=IFCLOCALPLACEMENT($,#2);',
      '#35=IFCCARTESIANPOINT((0.,0.,9100.));','#36=IFCAXIS2PLACEMENT3D(#35,$,$);','#37=IFCLOCALPLACEMENT($,#36);',
      '#38=IFCCARTESIANPOINT((0.,0.,52350.));','#39=IFCAXIS2PLACEMENT3D(#38,$,$);','#40=IFCLOCALPLACEMENT($,#39);',
      '#15=IFC'
    ].join('\n'));
  const lower=await job(url,floor(site.east,.15,true));
  const upper=await job(url,floor(site.east+1,52.35));
  assert.equal(lower.anchor,null);
  const request={id:lower.id,anchor:lower.suggestedAnchor,models:[lower.id,upper.id],mode:'offline',factor:1,preview:true};
  const merged=await job('/api/tiles',JSON.stringify(request));
  assert.deepEqual(merged.clip.map(v=>Math.round(v)),[-2,-1,3,1]);
  const savedLower=async()=>(await (await fetch(root+'/api/models')).json()).find(m=>m.id===lower.id);
  assert.equal((await savedLower()).anchor,null);
  for(const change of [{models:[lower.id]},{anchor:{...lower.suggestedAnchor,height:0}}]) {
    assert.equal((await call('/api/tiles',JSON.stringify({...request,...change}))).status,400);
  }
  await job('/api/tiles',JSON.stringify({...request,preview:false}));
  assert.equal((await savedLower()).anchor.method,'Manual placement');
});
