'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {step}=require('./block.cjs');
const {convert,sourceCoordinates}=require('../lib/models.cjs');
const values=import('../public/coordinate-values.js');
const near=(a,b)=>assert.ok(Math.abs(a-b)<.0001,a+' should be near '+b);
function fixture(t,body) {
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'echo-bases-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const source=path.join(folder,'model.ifc');
  fs.writeFileSync(source,body);
  return {source,cacheDir:path.join(folder,'cache')};
}

test('local project axes, exported XYZ and HK grid share the same pivot, including non-unity scale',async t=>{
  const body=step({mapped:true,scale:.0009996}).replace('#9=IFCLOCALPLACEMENT($,#8);',[
    '#31=IFCCARTESIANPOINT((12000.,15000.,13500.));',
    '#32=IFCDIRECTION((0.,1.,0.));',
    '#33=IFCAXIS2PLACEMENT3D(#31,#11,#32);',
    '#34=IFCLOCALPLACEMENT($,#33);',
    "#35=IFCANNOTATION('0000000000000000000007',$,'Project Base Point',$,$,#34,$);",
    '#9=IFCLOCALPLACEMENT(#34,#8);'
  ].join('\n'));
  const input=fixture(t,body);
  const record=await convert(input);
  const {coordinateValues}=await values;
  const view=coordinateValues(record);
  assert.equal(view.kind,'base');
  assert.equal(record.coordinates.frame.angle,90);
  assert.equal(view.orientation,180);
  assert.equal(view.delta,0);
  [-10,25,16.5].forEach((v,i)=>near(record.coordinates.xyz[i],v));
  [10,22,3].forEach((v,i)=>near(view.xyz[i],v));
  near(view.grid.east,837500.25-25*.9996);
  near(view.grid.north,821345.5-10*.9996);
  near(view.grid.height,21.75+16.5*.9996);
  const old=await sourceCoordinates(record.dir,{},input.source);
  assert.deepEqual(old.frame,record.coordinates.frame);
  old.xyz.forEach((v,i)=>near(v,record.coordinates.xyz[i]));
  const again=await convert({source:path.join(record.dir,'source.frag'),cacheDir:input.cacheDir});
  assert.deepEqual(again.anchor,record.anchor);
  assert.deepEqual(again.coordinates.frame,record.coordinates.frame);
});
test('legacy pivots, drafts and locally edited layers cannot change source values',async t=>{
  const input=fixture(t,step({mapped:true}));
  const record=await convert(input);
  const file=path.join(record.dir,'model.json');
  const manifest=JSON.parse(fs.readFileSync(file));
  const offset=[4,5,-9];
  const tr=manifest.elements[0].parts[0].transform;
  offset.forEach((v,i)=>tr[9+i]+=v);
  fs.writeFileSync(file,JSON.stringify(manifest));
  const [a,b]=await Promise.all([1,2].map(()=>sourceCoordinates(record.dir,{pivot:offset})));
  assert.deepEqual(a,b);
  [10,22,3].forEach((v,i)=>near(a.xyz[i],v));
  const {coordinateValues}=await values;
  const anchor={east:833333,north:811111,height:16,rotation:105};
  const layer={anchor,coordinates:a,original:record.anchor,provisional:'site'};
  const result=coordinateValues(layer);
  assert.deepEqual(result.xyz,a.xyz);
  assert.equal(result.preview,true);
  assert.equal(result.orientation,105);
  assert.equal(result.delta,15);
  const local=coordinateValues(layer,{xyz:[7,1,-2],angle:-95});
  assert.deepEqual(local.xyz,[7,1,-2]);
  assert.equal(local.orientation,10);
  assert.equal(local.delta,15);
  assert.equal(local.grid,anchor);
  const unplaced=coordinateValues({anchor:null,suggestedAnchor:anchor});
  assert.equal(unplaced.orientation,null);
  assert.equal(unplaced.grid,null);
});
test('a negative or wrapped grid angle is measured from the file, never the camera',async()=>{
  const {coordinateValues}=await values;
  assert.equal(coordinateValues({original:{rotation:179},anchor:{rotation:-179}}).delta,2);
  assert.equal(coordinateValues({original:{rotation:-179},anchor:{rotation:179}}).delta,-2);
});
