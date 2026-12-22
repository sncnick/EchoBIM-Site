'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {overview}=require('../lib/overview.cjs');

function fixture(t,n=1) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'echobim-overview-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'simple.glb');
  const positions=[],indices=[];
  for(let z=0;z<=n;z++) for(let x=0;x<=n;x++) {
    positions.push(x,0,z);
    if(z<n && x<n) {
      const a=z*(n+1)+x,b=a+1,c=a+n+1,d=c+1;
      indices.push(a,c,b,b,c,d);
    }
  }
  const pos=Buffer.from(new Float32Array(positions).buffer);
  const idx=Buffer.from(new Uint16Array(indices).buffer);
  const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0},indices:1}]}],
    buffers:[{byteLength:pos.length+idx.length}],
    bufferViews:[{buffer:0,byteLength:pos.length},{buffer:0,byteOffset:pos.length,byteLength:idx.length}],
    accessors:[{bufferView:0,count:positions.length/3,type:'VEC3',componentType:5126},
      {bufferView:1,count:indices.length,type:'SCALAR',componentType:5123}]};
  const text=Buffer.from(JSON.stringify(doc));
  const json=Buffer.alloc((text.length+3)&~3,32);
  text.copy(json);
  const header=Buffer.alloc(20),bin=Buffer.alloc(8);
  const bytes=28+json.length+pos.length+idx.length;
  header.write('glTF');
  header.writeUInt32LE(2,4);
  header.writeUInt32LE(bytes,8);
  header.writeUInt32LE(json.length,12);
  header.write('JSON',16);
  bin.writeUInt32LE(pos.length+idx.length);
  bin.write('BIN\0',4);
  fs.writeFileSync(file,Buffer.concat([header,json,bin,pos,idx]));
  const tile={file,bytes,matrix:[1,0,0,0,0,1,0,0,0,0,1,0,-5,13,2,1]};
  return {dir,tile};
}
test('Overview positions, contiguous ranges, cache reuse and changed placement',async t=>{
  const {dir,tile}=fixture(t);
  const moved={...tile,matrix:tile.matrix.slice()};
  moved.matrix[12]=55;
  const tiles=[tile,moved], progress=[];
  const file=await overview(tiles,dir,e=>progress.push(e.progress));
  const bytes=fs.readFileSync(file);
  assert.equal(bytes.length,4*9*4);
  assert.equal(bytes.readFloatLE(0),-5);
  assert.equal(bytes.readFloatLE(4),13);
  assert.equal(bytes.readFloatLE(8),2);
  assert.equal(bytes.readFloatLE(72),55);
  assert.deepEqual(tile.overview,[0,6]);
  assert.deepEqual(moved.overview,[6,6]);
  assert.equal(progress.at(-1),1);
  const read=fs.readFileSync;
  let reads=0;
  t.mock.method(fs,'readFileSync',(f,...args)=>{if(f===tile.file) reads++; return read(f,...args);});
  delete moved.overview;
  assert.equal(await overview(tiles,dir),file);
  assert.deepEqual(moved.overview,[6,6]);
  assert.equal(reads,0);
  moved.matrix[13]=90;
  assert.notEqual(await overview(tiles,dir),file);
});
test('Large survey mesh is simplified, unsupported inputs leave empty ranges',async t=>{
  const {dir,tile}=fixture(t,50);
  const missing={...tile,file:path.join(dir,'absent.glb')};
  assert.equal(await overview([missing],dir),null);
  const file=await overview([tile,missing],dir);
  const triangles=fs.statSync(file).size/36;
  assert.ok(triangles>40&&triangles<200);
  assert.deepEqual(tile.overview,[0,triangles*3]);
  assert.deepEqual(missing.overview,[triangles*3,0]);
  const b=fs.readFileSync(file);
  for(let i=0;i<b.length;i+=12) {
    assert.ok(b.readFloatLE(i)>=-5 && b.readFloatLE(i)<=45);
    assert.equal(b.readFloatLE(i+4),13);
    assert.ok(b.readFloatLE(i+8)>=2 && b.readFloatLE(i+8)<=52);
  }
});
