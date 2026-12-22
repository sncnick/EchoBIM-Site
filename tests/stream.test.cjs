'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');

test('spot covers all footprint corners, independent of height, rotation and padding',async()=>{
  const {Box3,Matrix4}=await import('three');
  const {modelSpot}=await import('../public/tile-stream.js');
  const box=new Box3().setFromArray([2,-200,2,8,1000,10]);
  const spot=modelSpot(box,new Matrix4());
  assert.deepEqual(spot.toArray(),[5,6,5,5.5]);
  const rotated=modelSpot(box,new Matrix4().makeRotationY(Math.PI/2));
  assert.ok(Math.abs(rotated.x-6)<1e-9 && Math.abs(rotated.y+5)<1e-9);
  const diagonal=modelSpot(box,new Matrix4().makeRotationY(Math.PI/4));
  assert.equal(diagonal.w,spot.w);
  assert.equal(diagonal.z,spot.z);
});

test('resizing changes both radii without moving the placed centre or resizing other models',async()=>{
  const {Box3,Matrix4}=await import('three');
  const {modelSpot,prepareTiles,siteQueue}=await import('../public/tile-stream.js');
  const box=new Box3().setFromArray([2,-10,2,8,20,10]);
  const north=new Matrix4().makeRotationY(Math.PI/4).setPosition(25,4,-21);
  const full=modelSpot(box,north);
  const half=modelSpot(box,north,.5);
  assert.deepEqual(half.toArray(),[full.x,full.y,full.z/2,full.w/2]);
  const other=modelSpot(box,new Matrix4());
  const tile=(spot,x)=>({bounds:[spot.x+x,0,spot.y,spot.x+x+1,1,spot.y+1],overview:[0,3]});
  const tiles=[tile(full,4),tile(other,4)];
  const entries=prepareTiles(tiles,null,new Box3());
  assert.equal(siteQueue(entries,[full,other],true).length,2);
  assert.deepEqual(siteQueue(entries,[half,other],true).map(e=>e.tile),[tiles[1]]);
});

test('static selection covers the full circle beyond old 192 tile / 64 MiB limits',async()=>{
  const {Box3,Matrix4}=await import('three');
  const {prepareTiles,modelSpot,siteQueue}=await import('../public/tile-stream.js');
  const model=new Box3().setFromArray([-120,0,-160,120,10,160]);
  const spot=modelSpot(model,new Matrix4());
  const list=Array.from({length:1000},(_,i)=>({
    bounds:[i-500,900,i%2-1,i-499,901,1],bytes:524288,overview:[0,3],name:i
  }));
  const bounds=new Box3();
  const entries=prepareTiles(list,[-440,-4,440,4],bounds);
  assert.equal(bounds.max.x,440);
  const chosen=siteQueue(entries,spot,true);
  assert.equal(chosen.length,440);
  assert.ok(chosen.every(({tile})=>tile.name>=280 && tile.name<720));
  assert.deepEqual(siteQueue(entries,spot,true),chosen);
  assert.ok(siteQueue(entries,spot,false).length>chosen.length);
});

test('edge tiles are selected by nearest point and fallback tiles are retained',async()=>{
  const {Box3,Vector4}=await import('three');
  const {prepareTiles,siteQueue}=await import('../public/tile-stream.js');
  const tiles=[
    {name:'corner',bounds:[9,0,9,11,1,11],overview:[0,3]},
    {name:'overlap',bounds:[10,100,0,100,101,1],overview:[3,3]},
    {name:'clipped',bounds:[201,0,0,202,1,1]},
    {name:'no preview',bounds:[100,0,0,101,1,1],overview:[0,0]},
    {name:'no bounds'}
  ];
  const entries=prepareTiles(tiles,[-200,-200,200,200],new Box3());
  const names=siteQueue(entries,new Vector4(0,0,10,11),true).map(e=>e.tile.name);
  assert.deepEqual(names,['no bounds','overlap','no preview']);
});

test('shader blends the union of world-space discs into both diffuse and emissive colour',async()=>{
  const {ShaderLib,MeshLambertMaterial,Vector4}=await import('three');
  const {bindSpot,createSpotMask}=await import('../public/tile-stream.js');
  const mat=new MeshLambertMaterial();
  const mask=createSpotMask();
  bindSpot(mat,mask);
  const shader={...ShaderLib.lambert,uniforms:{}};
  mat.onBeforeCompile(shader);
  assert.equal(shader.uniforms.siteDiscCount.value,0);
  const a=new Vector4(4,6,10,11),b=new Vector4(12,3,8,9);
  mask.update([a,b]);
  assert.equal(shader.uniforms.siteDiscCount.value,2);
  assert.deepEqual([...shader.uniforms.siteDiscs.value.image.data.slice(0,8)],[...a,...b]);
  assert.match(shader.vertexShader,/siteXZ = \(modelMatrix \* sitePosition\).xz/);
  assert.match(shader.fragmentShader,/float siteGrey = 1.0/);
  assert.match(shader.fragmentShader,/i<siteDiscCount/);
  assert.match(shader.fragmentShader,/siteGrey = min\(siteGrey, smoothstep\(disc.z, disc.w, sqrt\(d2\)\)\)/);
  assert.match(shader.fragmentShader,/totalEmissiveRadiance \*= 1.0 - siteGrey/);
  assert.match(shader.fragmentShader,/mix\(diffuseColor.rgb, siteContext, siteGrey\)/);
  mask.update([b]);
  assert.equal(shader.uniforms.siteDiscCount.value,1);
  assert.deepEqual([...shader.uniforms.siteDiscs.value.image.data.slice(0,4)],[...b]);
  mask.update([]);
  assert.equal(shader.uniforms.siteDiscCount.value,0);
  mask.dispose();
  mat.dispose();
});

test('already bound tiles share a growing disc table and release replaced textures',async()=>{
  const {ShaderLib,MeshLambertMaterial,Vector4}=await import('three');
  const {bindSpot,createSpotMask}=await import('../public/tile-stream.js');
  const mask=createSpotMask(),mat=new MeshLambertMaterial();
  bindSpot(mat,mask);
  const first={...ShaderLib.lambert,uniforms:{}},second={...ShaderLib.lambert,uniforms:{}};
  mat.onBeforeCompile(first);
  let disposed=0;
  const texture=first.uniforms.siteDiscs.value;
  texture.addEventListener('dispose',()=>disposed++);
  const values=Array.from({length:513},(_,i)=>new Vector4(i*3,-i,20,22));
  mask.update(values);
  mat.onBeforeCompile(second);
  assert.equal(disposed,1);
  assert.equal(first.uniforms.siteDiscs,second.uniforms.siteDiscs);
  assert.equal(first.uniforms.siteDiscCount.value,values.length);
  const next=first.uniforms.siteDiscs.value;
  assert.deepEqual([...next.image.data.slice(512*4,513*4)],[...values[512]]);
  next.addEventListener('dispose',()=>disposed++);
  mask.update([values[0]]);
  assert.equal(first.uniforms.siteDiscs.value,next);
  assert.equal(second.uniforms.siteDiscCount.value,1);
  mask.dispose();
  assert.equal(disposed,2);
  mat.dispose();
});

test('overview replacement applies to the requested tile only',async()=>{
  const {buildOverview}=await import('../public/tile-stream.js');
  const tiles=[{overview:[0,3]},{overview:[3,3]}];
  const {mesh,setDetail}=buildOverview(new Float32Array(18).buffer,tiles,[]);
  setDetail(tiles[1],true);
  assert.deepEqual([...mesh.geometry.attributes.detailLoaded.array],[0,0,0,1,1,1]);
  setDetail(tiles[1],false);
  assert.deepEqual([...mesh.geometry.attributes.detailLoaded.array],[0,0,0,0,0,0]);
  mesh.geometry.dispose();
  mesh.material.dispose();
});
