'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const FRAGS=require('@thatopen/fragments');
const {createImporter,processIfc}=require('../lib/bridge/ifc-importer.cjs');
const {surveyLevels}=require('../lib/bridge/levels.cjs');
const {step}=require('./block.cjs');

test('IFC storey placement is converted from mm once and rounded to the nearest mm',async()=>{
  const src=step({z:3.4578}).replace('Local project','  Site A  ').replace('#15=IFC',[
    "#16=IFCBUILDINGSTOREY('0000000000000000000003',$,'  Upper  ',$,$,#9,$,$,.ELEMENT.,999.);",
    '#17=IFCCARTESIANPOINT((0.,0.,-5500.));',
    '#18=IFCAXIS2PLACEMENT3D(#17,$,$);',
    '#19=IFCLOCALPLACEMENT(#9,#18);',
    "#20=IFCBUILDINGSTOREY('0000000000000000000004',$,'Lower',$,$,#19,$,$,.ELEMENT.,0.);",
    '#15=IFC'
  ].join('\n'));
  const bytes=await processIfc(FRAGS,createImporter(FRAGS),{bytes:Buffer.from(src),raw:true});
  const model=new FRAGS.SingleThreadedFragmentsModel('storeys',bytes,true);
  try {
    await model.ready;
    assert.deepEqual(surveyLevels(model),{project:'Site A',levels:[['Lower',-2.042],['Upper',3.458]]});
  } finally {model.dispose();}
});

test('optional spatial data tolerates missing or malformed rows and preserves zero',()=>{
  const empty={project:'',levels:[]};
  assert.deepEqual(surveyLevels(null),empty);
  assert.deepEqual(surveyLevels({getItemsOfCategories:()=>({})}),empty);
  const items=[['Z',0],['A',-.0001],['Bad',NaN],['Missing',null],['Wrong units',36000],
    ['  ',4],[null,5],['String','1'],['x'.repeat(300),10]];
  const model={
    getItemsOfCategories:()=>({IFCPROJECT:[99],IFCBUILDINGSTOREY:items.map((_,i)=>i)}),
    getItemsData(ids) {
      if (ids[0]===99) throw Error('Project unavailable');
      return ids.map(i=>({Name:{value:items[i][0]},Elevation:{value:items[i][1]}}));
    }
  };
  assert.deepEqual(surveyLevels(model),{project:'',levels:[['A',0],['Z',0]]});
});

test('large storey lists are bounded before reading attributes',()=>{
  const model={
    getItemsOfCategories:()=>({IFCBUILDINGSTOREY:Array.from({length:5000},(_,i)=>i)}),
    getItemsData:ids=>ids.map(i=>({Name:{value:'Level '+i},Elevation:{value:i}}))
  };
  assert.equal(surveyLevels(model).levels.length,512);
});
