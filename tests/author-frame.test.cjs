'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const FRAGS=require('@thatopen/fragments');
const {createImporter,processIfc}=require('../lib/bridge/ifc-importer.cjs');
const {readAuthorFrame,captureAuthorFrame}=require('../lib/bridge/author-frame.cjs');
const {step}=require('./block.cjs');

const site=[
  '#40=IFCDIRECTION((0.5,0.866025403784439));',
  '#41=IFCCARTESIANPOINT((12000.,13000.,14000.));',
  '#42=IFCDIRECTION((0.,1.,0.));',
  '#43=IFCAXIS2PLACEMENT3D(#41,#11,#42);',
  '#44=IFCLOCALPLACEMENT($,#43);',
  "#45=IFCSITE('0000000000000000000003',$,'Site',$,$,#44,$,$,.ELEMENT.,$,$,30000.,$,$);",
  "#46=IFCRELAGGREGATES('0000000000000000000004',$,$,$,#6,(#45));"
];
const building=[
  '#52=IFCCARTESIANPOINT((2000.,0.,-500.));',
  '#53=IFCAXIS2PLACEMENT3D(#52,#11,$);',
  '#55=IFCLOCALPLACEMENT(#44,#53);',
  "#56=IFCBUILDING('0000000000000000000005',$,'Building',$,$,#55,$,$,.ELEMENT.,$,$,$);",
  "#57=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#45,(#56));"
];
const point=[
  '#60=IFCCARTESIANPOINT((0.,2000.,1000.));',
  '#61=IFCDIRECTION((1.,-1.,0.));',
  '#62=IFCAXIS2PLACEMENT3D(#60,#11,#61);',
  '#63=IFCLOCALPLACEMENT(#55,#62);',
  "#64=IFCANNOTATION('0000000000000000000007',$,'Project Base Point',$,$,#63,$);"
];
const fixture=(...rows)=>step({mapped:true}).replace(',#2,$);',',#2,#40);')
  .replace('#9=IFCLOCALPLACEMENT($,#8);','#9=IFCLOCALPLACEMENT(#55,#8);')
  .replace('#15=IFC',[...site,...building,...rows,'#15=IFC'].join('\n'));
const read=source=>readAuthorFrame(Buffer.from(source));

test('a new import observes the IFC placement chain in metres before map rotation, just like cache reimport',async()=>{
  const bytes=Buffer.from(fixture());
  const original=FRAGS.FragmentsIfcUtils.getUnitsFactor;
  // No fallback bytes. This exercises the live parse even if the cache API works.
  const {raw,frame}=await captureAuthorFrame(FRAGS,
    ()=>processIfc(FRAGS,createImporter(FRAGS),{bytes,raw:true}));
  assert.equal(FRAGS.FragmentsIfcUtils.getUnitsFactor,original);
  assert.equal(frame.kind,'building');
  assert.deepEqual(frame.origin,[12,15,13.5]);
  assert.equal(frame.angle,90);
  assert.ok(Math.abs(frame.trueNorth-30)<1e-8);
  assert.deepEqual(frame,await readAuthorFrame(bytes));
  const model=new FRAGS.SingleThreadedFragmentsModel('author-frame',raw,true);
  try {
    await model.ready;
    assert.equal(model.getMetadata().crs.mapConversion.xAxisOrdinate,1);
    assert.equal(model.getItemsWithGeometry().length,1);
  } finally {model.dispose()}
});

test('only an explicitly identified unique project base point takes precedence',async()=>{
  const source=fixture(...point);
  const base=await read(source);
  assert.equal(base.kind,'base');
  assert.deepEqual(base.origin,[10,15,14.5]);
  assert.ok(Math.abs(base.angle-45)<1e-8);
  assert.deepEqual(await read(source.replace('Project Base Point','專案基準點')),base);
  assert.equal((await read(source.replace('Project Base Point','Survey Point'))).kind,'building');
  const duplicate=point.at(-1).replace('#64=','#65=').replace("007'","008'");
  assert.equal((await read(fixture(...point,duplicate))).kind,'building');
});

test('several buildings fall back to their unique site and RefElevation is not added',async()=>{
  const duplicate=building[3].replace('#56=','#58=').replace("005'","008'");
  const frame=await read(fixture(duplicate).replace('#2,#40);','#2,$);'));
  assert.deepEqual(frame,{kind:'site',origin:[12,13,14],angle:90});
});

test('unresolved, tilted and cyclic frames are not advertised as Revit origins',async()=>{
  assert.equal(await read(step({mapped:true})),null);
  assert.equal(await read(fixture().replace('#44=IFCLOCALPLACEMENT($','#44=IFCLOCALPLACEMENT(#55')),null);
  assert.equal(await read(fixture().replace('#41,#11,#42','#41,#42,#11')),null);
  assert.equal(await read(fixture().replace('#3),#5);','#3),$);')),null);
});

test('a failed conversion restores shared methods, and other versions use standalone IFC reading',async()=>{
  const original=FRAGS.FragmentsIfcUtils.getUnitsFactor;
  await assert.rejects(captureAuthorFrame(FRAGS,async()=>{throw Error('test failure')}),/test failure/);
  assert.equal(FRAGS.FragmentsIfcUtils.getUnitsFactor,original);
  const bytes=Buffer.from(fixture());
  const {raw,frame}=await captureAuthorFrame({},async()=>42,bytes);
  assert.equal(raw,42);
  assert.equal(frame.kind,'building');
});

test('new exports keep complete relation, property and ID vectors while adding only author coordinates',async()=>{
  const bytes=Buffer.from(fixture(...point));
  const write=importer=>processIfc(FRAGS,importer,{bytes,raw:true,id:'fixture'});
  const normal=await write(createImporter(FRAGS));
  const importer=createImporter(FRAGS);
  const {raw,frame}=await captureAuthorFrame(FRAGS,()=>write(importer),bytes,importer);
  const read=bytes=>FRAGS.EditUtils.getModelFromBuffer(bytes,true);
  const before=read(normal),after=read(raw);
  const {echoBim,...other}=JSON.parse(after.metadata());
  assert.deepEqual(echoBim,{version:1,frame});
  assert.deepEqual(other,JSON.parse(before.metadata()));
  assert.ok(before.relationsLength()>0);
  for(const prop of ['attributes','relations']) {
    const entries=m=>Array.from({length:m[prop+'Length']()},(_,i)=>{
      const e=m[prop](i);
      return Array.from({length:e.dataLength()},(_,j)=>e.data(j));
    });
    assert.deepEqual(entries(after),entries(before));
  }
  for(const prop of ['relationsItemsArray','localIdsArray','guidsItemsArray'])
    assert.deepEqual(after[prop](),before[prop]());
  assert.equal(after.meshes().samplesLength(),before.meshes().samplesLength());
});
