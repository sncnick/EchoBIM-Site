'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {gridFrame}=require('../lib/grid.cjs');
const {loadTiles}=require('../lib/tiles.cjs');

function workspace(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'echobim-tiles-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const localDir=path.join(dir,'local'),cacheDir=path.join(dir,'cache');
  fs.mkdirSync(localDir);
  const anchor={east:836694.05,north:819069.8,height:12};
  const {east:e,north:n}=anchor;
  return {localDir,cacheDir,anchor,envelope:[e-5,n-5,e+5,n+5]};
}
function payload(doc={asset:{version:'2.0'}}) {
  const text=Buffer.from(JSON.stringify(doc));
  const glb=Buffer.alloc(20+Math.ceil(text.length/4)*4,32);
  glb.write('glTF');
  glb.writeUInt32LE(2,4);
  glb.writeUInt32LE(glb.length,8);
  glb.writeUInt32LE(glb.length-20,12);
  glb.write('JSON',16);
  text.copy(glb,20);
  return glb;
}
function manifest(opts,uri='test.glb',echo=false) {
  const {origin}=gridFrame(opts.anchor,echo);
  const root={transform:[1,0,0,0,0,1,0,0,0,0,1,0,...origin,1],boundingVolume:{sphere:[0,0,0,200]},children:[
    {boundingVolume:{box:[0,0,0,1,0,0,0,1,0,0,0,1]},content:{uri}},
    {boundingVolume:{sphere:[100,0,0,2]},content:{uri:'out-of-range.glb'}}
  ]};
  const doc={asset:{version:'1.1',extras:{echoBIM:echo}},root};
  fs.writeFileSync(path.join(opts.localDir,'tileset.json'),JSON.stringify(doc));
}
test('Offline by default, spatial selection, export altitude, local cache and progress',async t=>{
  const opts=workspace(t);
  assert.equal((await loadTiles(opts)).tiles.length,0);
  manifest(opts,'test.glb',true);
  fs.writeFileSync(path.join(opts.localDir,'test.glb'),payload());
  const progress=[];
  const r=await loadTiles({...opts,onProgress:e=>progress.push(e.progress)});
  assert.equal(r.tiles.length,1);
  assert.deepEqual(r.origins,['local']);
  assert.equal(r.partial,false);
  assert.equal(r.tiles[0].matrix.length,16);
  assert.deepEqual(r.tiles[0].matrix.slice(12),[0,0,0,1]);
  assert.deepEqual(fs.readFileSync(r.tiles[0].file),payload());
  assert.equal(progress.at(-1),1);
  assert.ok((await loadTiles(opts)).cached);
});
test('B3DM RTC_CENTER is applied exactly once and local GLB stripped from container',async t=>{
  const opts=workspace(t);
  manifest(opts,'test.b3dm');
  const ft=Buffer.from(JSON.stringify({RTC_CENTER:[1,2,3]}));
  const header=Buffer.alloc(28);
  header.write('b3dm');
  header.writeUInt32LE(1,4);
  header.writeUInt32LE(28+ft.length+payload().length,8);
  header.writeUInt32LE(ft.length,12);
  fs.writeFileSync(path.join(opts.localDir,'test.b3dm'),Buffer.concat([header,ft,payload()]));
  const r=await loadTiles(opts);
  assert.deepEqual(fs.readFileSync(r.tiles[0].file),payload());
  const {frame}=gridFrame(opts.anchor);
  for(let i=0;i<3;i++) assert.equal(r.tiles[0].matrix[12+i],frame[i]+2*frame[i+3]+3*frame[i+6]);
});
test('External paths, linked local files, and external GLB textures are not allowed',async t=>{
  const opts=workspace(t);
  manifest(opts,'https://invalid.example/test.glb');
  await assert.rejects(loadTiles(opts));
  manifest(opts,'../test.glb');
  await assert.rejects(loadTiles(opts));
  manifest(opts);
  const file=path.join(opts.localDir,'test.glb');
  fs.writeFileSync(file,payload({images:[{uri:'https://invalid.example/image.png'}]}));
  await assert.rejects(loadTiles(opts),/External/);
  fs.symlinkSync('test.glb',path.join(opts.localDir,'link.glb'));
  manifest(opts,'link.glb');
  await assert.rejects(loadTiles(opts),/linked/);
});
function zip(entries) {
  const local=[],central=[];
  let start=0;
  for(const [name,body] of Object.entries(entries)) {
    const header=Buffer.alloc(30), row=Buffer.alloc(46), fn=Buffer.from(name);
    const deflated=require('node:zlib').deflateRawSync(body);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(8,8);
    header.writeUInt32LE(require('node:zlib').crc32(body),14);
    header.writeUInt32LE(deflated.length,18);
    header.writeUInt32LE(body.length,22);
    header.writeUInt16LE(fn.length,26);
    row.writeUInt32LE(0x02014b50);
    header.copy(row,6,4,30);
    row.writeUInt32LE(start,42);
    local.push(header,fn,deflated);
    central.push(row,fn);
    start+=header.length+fn.length+deflated.length;
  }
  const footer=Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50);
  footer.writeUInt16LE(central.length/2,8);
  footer.writeUInt16LE(central.length/2,10);
  footer.writeUInt32LE(Buffer.concat(central).length,12);
  footer.writeUInt32LE(start,16);
  return Buffer.concat([...local,...central,footer]);
}
test('ZIP, mocked CSDI range download, offline replay, refresh and no model metadata in requests',async t=>{
  const opts=workspace(t);
  manifest(opts);
  const json=path.join(opts.localDir,'tileset.json');
  const archive=zip({'tileset.json':fs.readFileSync(json),'test.glb':payload()});
  fs.unlinkSync(json);
  const file=path.join(opts.localDir,'sheet.zip');
  fs.writeFileSync(file,archive);
  const calls=[];
  const {Readable}=require('node:stream');
  t.mock.method(require('node:https'),'get',(url,{headers},reply)=>{
    const u=new URL(url);
    calls.push(u.origin);
    let data, response;
    if(u.origin==='https://portal.csdi.gov.hk') {
      assert.equal(u.searchParams.get('geometry'),opts.envelope.join(','));
      assert.equal(u.searchParams.has('height'),false);
      data=Buffer.from(JSON.stringify({features:[{attributes:{SHEETNO:'TEST',REVISIONDATE:1,
        Format_3D_Tiles:'https://download.map.gov.hk/api/3d-zip/CESIUM/TEST.zip'}}]}));
      response={statusCode:200,headers:{}};
    } else {
      assert.equal(u.origin,'https://download.map.gov.hk');
      const [a,b]=headers.Range.slice(6).split('-');
      const start=Number(a), end=a?Number(b):archive.length-1;
      data=archive.subarray(start,end+1);
      response={statusCode:206,headers:{etag:'"one"','content-range':'bytes '+start+'-'+end+'/'+archive.length}};
    }
    const stream=Object.assign(Readable.from([data]),response);
    process.nextTick(reply,stream);
    return {on(){},setTimeout(){}};
  });
  const local=await loadTiles(opts);
  assert.equal(local.tiles.length,1);
  assert.equal(calls.length,0);
  const zipReused=await loadTiles({...opts,cacheDir:opts.cacheDir+'-zip',mode:'download'});
  assert.equal(zipReused.tiles.length,1);
  assert.equal(calls.length,3); // Catalogue and archive metadata, no tile body
  calls.length=0;
  fs.unlinkSync(file);
  const events=[];
  const online=await loadTiles({...opts,mode:'download',onProgress:event=>events.push(event)});
  assert.equal(online.tiles.length,1);
  assert.deepEqual(online.origins,['csdi']);
  assert.ok(events.some(event=>event.name==='TEST/test.glb' && event.activeTiles?.includes('TEST/test.glb')));
  assert.deepEqual(online.tiles[0].bounds,local.tiles[0].bounds);
  const count=calls.length;
  assert.ok(count>2);
  const replay=await loadTiles(opts);
  assert.deepEqual(replay.tiles,online.tiles);
  assert.deepEqual(replay.origins,['cache']);
  assert.equal(calls.length,count);
  await loadTiles({...opts,mode:'download',refresh:true});
  assert.ok(calls.length>count+2);
  const nativeCacheDir=path.join(opts.cacheDir,'sheets');
  const sig=()=>fs.readdirSync(nativeCacheDir,{recursive:true}).map(name=>
    [name,fs.statSync(path.join(nativeCacheDir,name)).mtimeMs]);
  const snapshot=sig();
  const opts2={...opts,cacheDir:opts.cacheDir+'-web',nativeCacheDir};
  const before=calls.length;
  const offlineNative=await loadTiles(opts2);
  assert.deepEqual(offlineNative.origins,['desktop']);
  assert.equal(calls.length,before);
  const reused=await loadTiles({...opts2,mode:'download'});
  assert.equal(calls.length-before,3); // catalogue + ZIP footer + directory, no tile bodies
  assert.equal(reused.tiles.length,1);
  assert.deepEqual(sig(),snapshot);
  const replay2=await loadTiles(opts2);
  assert.equal(replay2.tiles.length,1);
  assert.equal(replay2.partial,false);
  assert.deepEqual(sig(),snapshot);
  assert.equal(calls.length-before,3);
});
test('Missing intersecting tiles mark only that offline area as partial',async t=>{
  const opts=workspace(t);
  manifest(opts);
  const result=await loadTiles(opts);
  assert.equal(result.tiles.length,0);
  assert.equal(result.missing,1);
  assert.equal(result.partial,true);
  const outside=await loadTiles({...opts,envelope:[835000,819000,835100,819100]});
  assert.equal(outside.missing,0);
  assert.equal(outside.partial,false);
});

test('Streaming bounds use tile space before RTC and glTF-axis transforms',async t=>{
  const opts=workspace(t);
  manifest(opts,'test.glb');
  fs.writeFileSync(path.join(opts.localDir,'test.glb'),payload());
  const file=path.join(opts.localDir,'tileset.json');
  const json=JSON.parse(fs.readFileSync(file,'utf8'));
  // Convert scene-local test axes back into ECEF via the transpose of the
  // orthonormal camera frame, so the expected bounds are hand-checkable.
  const {frame,origin}=gridFrame(opts.anchor);
  json.root.transform=[frame[0],frame[3],frame[6],0,frame[1],frame[4],frame[7],0,frame[2],frame[5],frame[8],0,...origin,1];
  const leaf=json.root.children[0];
  leaf.transform=[2,0,0,0,0,3,0,0,0,0,4,0,1,10,-3,1];
  const verify=async(volume,expected)=>{
    leaf.boundingVolume=volume;
    fs.writeFileSync(file,JSON.stringify(json));
    const {tiles}=await loadTiles(opts);
    assert.equal(tiles.length,1);
    assert.equal(tiles[0].bounds.length,6);
    for(const [i,n] of expected.entries()) assert.ok(Math.abs(tiles[0].bounds[i]-n)<1e-6);
  };
  await verify({sphere:[0,0,0,2]},[-3,4,-11,5,16,5]);
  await verify({box:[0,0,0,1,1,0,-1,1,0,0,0,3]},[-3,4,-15,5,16,9]);
});

test('Warm body reuse keeps placement fresh and detects changed source or cached GLB',async t=>{
  const opts=workspace(t);
  manifest(opts);
  const source=path.join(opts.localDir,'test.glb');
  const first=payload({asset:{version:'2.0',generator:'A'}});
  const second=payload({asset:{version:'2.0',generator:'B'}});
  fs.writeFileSync(source,first);
  const a=await loadTiles(opts);
  const file=a.tiles[0].file;
  // Give the fixture a stable timestamp, then verify it once before measuring.
  await new Promise(resolve=>setTimeout(resolve,50));
  await loadTiles(opts);
  let reads=0;
  const read=fs.readFileSync;
  t.mock.method(fs,'readFileSync',(name,...args)=>{
    if(name===source||name===file) reads++;
    return read(name,...args);
  });
  const b=await loadTiles({...opts,anchor:{...opts.anchor,height:opts.anchor.height+1}});
  assert.equal(reads,0);
  assert.equal(b.cached,true);
  assert.ok(Math.abs(b.tiles[0].matrix[13]+1)<1e-6);
  assert.ok(Math.abs(b.tiles[0].bounds[1]-a.tiles[0].bounds[1]+1)<1e-6);
  fs.writeFileSync(file,second);
  const repaired=await loadTiles(opts);
  assert.equal(repaired.cached,false);
  assert.deepEqual(read(file),first);
  fs.writeFileSync(source,second);
  const c=await loadTiles(opts);
  assert.notEqual(c.tiles[0].file,file);
  assert.deepEqual(read(c.tiles[0].file),second);
});

test('same-tick tile writes cannot publish a stale cache entry',async t=>{
  const opts=workspace(t);
  manifest(opts);
  const file=path.join(opts.localDir,'test.glb');
  const a=payload({asset:{version:'2.0',generator:'A'}});
  const b=payload({asset:{version:'2.0',generator:'B'}});
  fs.writeFileSync(file,a);
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const first=await loadTiles(opts);
  fs.writeFileSync(first.tiles[0].file,b);
  const repaired=await loadTiles(opts);
  assert.equal(repaired.cached,false);
  assert.deepEqual(fs.readFileSync(first.tiles[0].file),a);
  fs.writeFileSync(file,b);
  assert.notEqual((await loadTiles(opts)).tiles[0].file,first.tiles[0].file);
});
