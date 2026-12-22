'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Writable}=require('node:stream');
const {randomBytes}=require('node:crypto');
const {crc32}=require('node:zlib');
const {directoryLocation,directory,unpack}=require('../lib/csdi-batch.cjs');
const {sendFragZip,zipLayout}=require('../lib/frag-zip.cjs');

function workspace(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'echo-zip-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function response(write) {
  const res=new Writable({write,highWaterMark:1024});
  res.writeHead=(code,headers)=>{res.status=code;res.headers=headers};
  return res;
}

test('multi-Frag download streams the original bytes and carries a valid ZIP directory, CRC and length',async t=>{
  const dir=workspace(t);
  const chunks=[], contents=[randomBytes(600001),randomBytes(71),randomBytes(37)];
  const entries=['地圖.ifc','Main.IFC','main.frag'].map((name,i)=>{
    const file=path.join(dir,i+'.frag');
    fs.writeFileSync(file,contents[i]);
    return {name,file};
  });
  const res=response((chunk,encoding,done)=>{
    assert.ok(chunk.length<=256*1024);
    chunks.push(chunk);
    setImmediate(done);
  });
  await sendFragZip(res,entries);
  assert.equal(res.status,200);
  assert.equal(res.headers['Content-Type'],'application/zip');
  assert.match(res.headers['Content-Disposition'],/^attachment; filename="EchoBIM-Fragments\.zip"$/);
  assert.equal(res.headers['Cache-Control'],'no-store');
  const zip=Buffer.concat(chunks);
  assert.equal(zip.length,res.headers['Content-Length']);
  const {start,size,count,end}=await directoryLocation({size:zip.length},zip);
  assert.equal(start+size,end);
  const rows=directory(zip.subarray(start,end),count,start);
  assert.deepEqual([...rows.keys()],['地圖.frag','Main.frag','main (2).frag']);
  for(const [i,row] of [...rows.values()].entries()) {
    assert.equal(row.flags,0x800);
    assert.equal(row.method,0);
    assert.equal(zip.readUInt32LE(row.start+14),crc32(contents[i]));
    assert.equal(zip.readUInt32LE(row.start+18),contents[i].length);
    assert.deepEqual(unpack(zip,row,0),contents[i]);
  }
  assert.equal(fs.readdirSync(dir).length,3);
});

test('archive entries are flat and preserve collisions safely on macOS and Windows',()=>{
  const names=['../.ifc','..\\sub\\file?.ifc','a\0:b|c*<>".frag','x\u202ey.ifc',
    'cOn.ifc','LPT1.backup.frag','Café.ifc','Cafe\u0301.frag','café (2).ifc',
    '大'.repeat(255)+'.ifc','大'.repeat(255)+'.frag','樓'.repeat(240)+'😃.ifc'];
  const {rows}=zipLayout(names.map(name=>({name,size:10,mtime:new Date()})));
  const result=rows.map(row=>row.name.toString());
  assert.deepEqual(result.slice(0,9),[
    'Model.frag','file_.frag','a__b_c____.frag','x_y.frag','_cOn.frag','_LPT1.backup.frag',
    'Café.frag','Café (2).frag','café (2) (2).frag'
  ]);
  for (const name of result) {
    assert.ok(Buffer.byteLength(name.normalize('NFD'))<=255);
    assert.ok(name.endsWith('.frag'));
    assert.doesNotMatch(name,/[\\/:\u0000-\u001f\ufffd]/);
  }
  assert.equal(new Set(result.map(name=>name.toUpperCase().normalize('NFD'))).size,names.length);
});

test('unavailable files fail before the response starts, including later selections',async t=>{
  const dir=workspace(t), file=path.join(dir,'source.frag');
  fs.writeFileSync(file,'ok');
  const empty=path.join(dir,'empty'),link=path.join(dir,'link');
  fs.writeFileSync(empty,'');
  fs.symlinkSync(file,link);
  const good={name:'valid.ifc',file};
  const res=response(()=>assert.fail('No archive bytes expected'));
  await assert.rejects(sendFragZip(res,[]));
  for(const bad of [dir,empty,link,path.join(dir,'missing')]) {
    await assert.rejects(sendFragZip(res,[good,{name:'bad.ifc',file:bad}]));
    assert.equal(res.status,undefined);
  }
});

test('disconnect and source changes abort instead of completing a corrupt download',async t=>{
  const dir=workspace(t), file=path.join(dir,'first.frag'), next=path.join(dir,'second.frag');
  fs.writeFileSync(file,randomBytes(1024*1024));
  fs.writeFileSync(next,'second');
  const entries=[{name:'first.frag',file},{name:'second.frag',file:next}];
  let n=0;
  const failing=response((chunk,encoding,done)=>{
    if(++n===2)return done(Error('Client gone.'));
    done();
  });
  await assert.rejects(sendFragZip(failing,entries),/Client gone/);
  assert.equal(n,2);
  assert.ok(failing.destroyed);
  const unstable=response((chunk,encoding,done)=>{
    if(chunk.equals(Buffer.from('second')))assert.fail('Changed file must not be sent');
    if(n++===2)fs.writeFileSync(next,'replace');
    done();
  });
  await assert.rejects(sendFragZip(unstable,entries),/changed/);
  assert.ok(unstable.destroyed);
});

test('ZIP64 promotes the directory and offsets at 4 GiB without allocating the payload',async()=>{
  const limit=0xffffffff;
  for(const sizes of [[limit-37],[limit-36,10],[limit,20],[limit+1,limit+1]]) {
    const {rows,footer,length}=zipLayout(sizes.map((size,i)=>({name:String(i)+'.ifc',size,mtime:new Date()})));
    const central=Buffer.concat(rows.map(r=>r.central));
    const {count,start,size,end}=await directoryLocation({size:length},footer);
    assert.equal(start+size,end);
    assert.equal(size,central.length);
    assert.equal(count,rows.length);
    assert.equal(footer.length, start>=limit?98:22);
    const index=directory(central,count,start);
    let offset=0;
    for(const row of rows) {
      const decoded=index.get(row.name.toString());
      assert.equal(decoded.start,offset);
      assert.equal(decoded.size,row.size);
      assert.equal(decoded.packed,row.size);
      assert.equal(row.local.readUInt32LE(18),Math.min(limit,row.size));
      if(row.size>=limit)assert.equal(row.local.readBigUInt64LE(30+row.name.length+4),BigInt(row.size));
      offset+=row.local.length+row.size;
    }
    assert.equal(offset,start);
  }
});
