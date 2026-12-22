'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');

test('resizing a single spot reuses other tiles and respects the shared texture budget',async()=>{
  const {detailPlan}=await import('../public/texture-budget.js');
  const all=Array.from({length:500},(_,tile)=>({tile}));
  const resident=new Map();
  function apply(wanted) {
    const {release,queue,maxSide}=detailPlan(wanted,resident);
    for(const tile of release)resident.delete(tile);
    for(const {tile} of queue)resident.set(tile,{maxSide});
    assert.equal(resident.size,wanted.length);
    assert.ok([...resident.values()].reduce((sum,e)=>sum+e.maxSide**2,0)<=64*1024**2);
    return queue.length;
  }
  assert.equal(apply(all.slice(0,200)),200);
  assert.equal(apply(all.slice(0,201)),1);
  assert.equal(apply(all.slice(0,201).reverse()),0);
  assert.equal(apply(all.slice(0,200)),0);
  assert.ok(apply(all)>=300);
  assert.equal(apply(all),0);
  apply([]);
});

test('survey texture sizing preserves aspect, handles JPEG metadata and falls back safely',async t=>{
  const {textureBudgetPlugin}=await import('../public/texture-budget.js');
  const image={bufferView:4,mimeType:'image/jpeg'};
  let bytes;
  const parser={
    json:{textures:[{source:0}],images:[image]},
    textureLoader:{isImageBitmapLoader:true,load:(url,ok)=>ok('original')},
    getDependency:(key,i)=>key==='bufferView' && i===4 ? bytes : null,
    loadTextureImage:(index,source,loader)=>new Promise((ok,fail)=>loader.load('blob:local',ok,null,fail))
  };
  const original=globalThis.createImageBitmap;
  t.after(()=>{
    if(original===undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap=original;
  });
  globalThis.createImageBitmap=async (blob,params)=>[blob.type,params.resizeWidth,params.resizeHeight];
  const load=(limit=128)=>textureBudgetPlugin(parser,limit).loadTexture(0);
  // APP0, padding and progressive SOF with a 600 × 300 frame.
  bytes=Uint8Array.of(255,216,255,224,0,4,7,8,255,255,194,0,8,8,1,44,2,88,1).buffer;
  assert.deepEqual(await load(),['image/jpeg',128,64]);
  assert.equal(await load(601),'original');
  assert.equal(await load(0),null);
  bytes=bytes.slice(0,13);
  assert.equal(await load(),'original');
  image.mimeType='image/png';
  bytes=Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,1,0,0,0,4,0).buffer;
  assert.deepEqual(await load(),['image/png',32,128]);
  globalThis.createImageBitmap=async ()=>{throw Error('Resize unavailable');};
  assert.equal(await load(),'original');
  image.mimeType='image/ktx2';
  assert.equal(await load(),null);
  image.mimeType='image/png';
  delete image.bufferView;
  image.uri='https://example.invalid/image.png';
  assert.equal(await load(),null);
});
