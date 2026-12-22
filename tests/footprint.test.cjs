'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');

// Reuse one mesh at every placement. Each corner matters, including Y
// positions transformed into the horizontal plane by a local rotation.
const corners=[];
for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) corners.push(x,y,z);
const bytes=new Float32Array(corners).buffer;
function part(x,y,z,w=1,h=1,d=1,alpha=1) {
  return {offset:0,vertices:8,transform:[w,0,0,0,h,0,0,0,d,x,y,z],color:[1,1,1,alpha]};
}
const element=(...parts)=>({parts});
async function footprint(elements) {
  const {modelFootprint}=await import('../public/footprint.js');
  const manifest={elements,bounds:[-9999,-9999,-9999,9999,9999,9999]};
  const before=JSON.stringify(manifest);
  const box=modelFootprint(manifest,bytes);
  assert.equal(JSON.stringify(manifest),before);
  return [...box.min.toArray(),...box.max.toArray()];
}
test('single transformed block uses its own centre and ignores invisible placements',async()=>{
  const block=part(12,4,-5);
  block.transform=[0,0,2,3,0,0,0,4,0,12,4,-5];
  assert.deepEqual(await footprint([element(block,part(500,40,800,1,1,1,0))]),[9,0,-7,15,8,-3]);
});
test('balanced separated buildings retain both extents',async()=>{
  const a=element(part(-80,5,-30)),b=element(part(80,5,30));
  assert.deepEqual(await footprint([a,b]),[-81,4,-31,81,6,31]);
  assert.deepEqual(await footprint([a,b,a,b]),[-81,4,-31,81,6,31]);
});
test('long evenly spaced routes keep their end points even with a remote survey proxy',async()=>{
  const route=Array.from({length:101},(_,i)=>element(part(10*i-100,4,15,5,1,1)));
  const bounds=[-105,3,14,905,5,16];
  assert.deepEqual(await footprint(route),bounds);
  route.push(element(part(5000,4,15)));
  assert.deepEqual(await footprint(route),bounds);
});
test('a dense remote element and stray placements do not move the main model focus',async()=>{
  const main=[];
  for (const x of [-34,-32,-30]) for (const z of [50,53,56,59,62]) main.push(element(part(x,16,z)));
  const remote=element(...Array.from({length:1000},(_,i)=>part(34+i/1000,16,-109)));
  const set=[...main,remote,element(part(-32,16,110)),element(part(-32,-3000,56))];
  const bounds=[-35,15,49,-29,17,63];
  assert.deepEqual(await footprint(set),bounds);
  assert.deepEqual(await footprint(set.reverse()),bounds);
});
test('a solitary outlier on one axis is excluded even from three visible elements',async()=>{
  const set=[element(part(0,2,0)),element(part(2,2,0)),element(part(500,2,0))];
  assert.deepEqual(await footprint(set),[-1,1,-1,3,3,1]);
});

test('one solid building wins over hundreds of landscape objects, with a separate whole-site focus',async()=>{
  const {BoxGeometry,Matrix4,Vector3}=await import('three');
  const {modelFootprints}=await import('../public/footprint.js');
  const {modelSpot}=await import('../public/tile-stream.js');
  const cuboid=new BoxGeometry(2,2,2);
  const vertices=cuboid.attributes.position.count+1;
  const data=new ArrayBuffer(24*vertices+4*cuboid.index.count);
  const xyz=new Float32Array(data);
  xyz.set(cuboid.attributes.position.array);
  xyz.set([888,777,666],3*(vertices-1)); // unused vertex
  new Uint32Array(data,24*vertices).set(cuboid.index.array);
  const cube=(...args)=>({...part(...args),vertices,indices:cuboid.index.count});
  const proxy=(...args)=>({kind:'IFCBUILDINGELEMENTPROXY',parts:[cube(...args)]});
  const landscape=Array.from({length:600},(_,i)=>proxy(60+i%30,6,Math.floor(i/30)));
  const elements=[...landscape,proxy(50,4,0,140,1.5,60),proxy(-142,25,3,-57,15,30),
    proxy(500,50,2,200,150,100,0)];
  const {main,whole}=modelFootprints({elements},data);
  assert.deepEqual(main.getCenter(new Vector3()).toArray(),[-142,25,3]);
  assert.deepEqual(whole.min.toArray(),[-199,2.5,-60]);
  assert.deepEqual(whole.max.toArray(),[190,40,60]);
  const placement=new Matrix4().makeRotationY(Math.PI/2).setPosition(20,0,-14);
  const spot=modelSpot(main,placement);
  assert.ok(Math.abs(spot.x-23)<1e-10 && Math.abs(spot.y-128)<1e-10);
  assert.ok(Math.abs(spot.z-Math.hypot(57,30))<1e-10);
  assert.ok(modelSpot(whole,placement).w>spot.w);
});

test('a connected building wing remains in the focus despite many small elements',async()=>{
  const cluster=Array.from({length:80},(_,i)=>element(part(i%5,6,Math.floor(i/5))));
  const wing=element(part(-10,6,3,10,3,4));
  assert.deepEqual(await footprint([...cluster,wing,element(part(450,3,40))]),[-20,3,-1,5,9,16]);
});
