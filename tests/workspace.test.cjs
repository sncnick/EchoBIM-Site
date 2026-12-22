'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const workspace=import('../public/workspace.js');
const a={id:'a',bounds:[-4,0,-2,4,8,2],anchor:{east:837500,north:821000,height:4,rotation:0}};
const b={id:'b',bounds:[-4,0,-2,4,8,2],anchor:{east:837520,north:821014,height:9,rotation:90}};

test('draft levels preview in the same survey frame only with independent matching evidence',async()=>{
  const {resolvePlacements,placementOffset,coverage,packWorkspace}=await workspace;
  const survey={project:'Example A',levels:[['0mPD',0],['GF',9.1],['7/F',52.35]]};
  const ref={...a,survey,original:{...a.anchor,method:'HK1980 coordinates'}};
  const draft={id:'draft',bounds:a.bounds,anchor:null,survey,
    suggestedAnchor:{east:837503,north:821001,height:0.15,rotation:0,sourceCrs:'EPSG:6326'}};
  const me={...draft};
  for(const other of [null,{...ref,anchor:{...ref.anchor,height:2}},
    {...ref,survey:{...survey,project:'B'}},{...ref,survey:{...survey,levels:survey.levels.slice(1)}},
    {...ref,original:null}]) {
    resolvePlacements(other?[me,other]:[me]);
    assert.equal(me.anchor,null);
  }
  const distant={...draft,suggestedAnchor:{...draft.suggestedAnchor,east:837530}};
  const confirmed={...draft,anchor:b.anchor};
  const models=[me,ref,distant,confirmed];
  resolvePlacements(models);
  assert.equal(distant.anchor,null);
  assert.equal(confirmed.anchor,b.anchor);
  assert.equal(me.provisional,ref.id);
  assert.deepEqual(placementOffset(me.anchor,ref.anchor),[3,-3.85,-1]);
  assert.equal(JSON.parse(packWorkspace({models})).models[0].anchor,undefined);
  const prev=coverage(models,2);
  resolvePlacements(models);
  assert.deepEqual(coverage(models,2),prev);
  resolvePlacements([me,distant]);
  assert.equal(me.anchor,null);
});

test('map adjustment is workspace-local and never changes survey coverage',async()=>{
  const {restoreWorkspace,packWorkspace,coverage}=await workspace;
  const initial={models:[a,b],mapOffset:{east:1,north:-2,height:-.21}};
  const saved=restoreWorkspace([a,b],JSON.parse(packWorkspace(initial)));
  assert.deepEqual(saved.mapOffset,initial.mapOffset);
  assert.deepEqual(coverage(saved.models,1),coverage([a,b],1));
  assert.deepEqual(restoreWorkspace([a],{models:[a],mapOffset:{east:NaN,north:101,height:'3'}}).mapOffset,
    {east:0,north:0,height:0});
});

test('one HK frame preserves north, height and rotation regardless of layer ordering',async()=>{
  const {coverage,placementOffset}=await workspace;
  assert.deepEqual(placementOffset(b.anchor,a.anchor),[20,5,-14]);
  const first=coverage([a,b],2);
  assert.deepEqual(first.clip,[-8,-22,24,4]);
  assert.deepEqual(first.envelope,[837492,820996,837524,821022]);
  assert.deepEqual(first.envelope,coverage([b,a],2).envelope);
  assert.deepEqual(first,coverage([{id:'unplaced',bounds:[-100,0,-100,100,2,100]},a,b],2));
});

test('group visibility and opacity cannot overwrite member values, even after restart',async()=>{
  const {restoreWorkspace,packWorkspace,effectiveStyle,updateLayers}=await workspace;
  const state=restoreWorkspace([a,b],{models:[{id:'a'},{id:'b',visible:false}],activeId:'b',factor:4});
  updateLayers(state,'createGroup',{name:'Structural'});
  const g=state.groups[0];
  for(const m of state.models)updateLayers(state,'updateModel',{id:m.id,groupId:g.id,opacity:.42});
  updateLayers(state,'updateGroup',{id:g.id,visible:false,opacity:.5,collapsed:true});
  assert.deepEqual(effectiveStyle(state.models[0],g),{visible:false,opacity:.21});
  const saved=JSON.parse(packWorkspace(state));
  assert.equal(saved.models[0].anchor,undefined);
  const restored=restoreWorkspace([b,a],saved);
  assert.deepEqual(restored,state);
  updateLayers(restored,'updateGroup',{id:g.id,visible:true});
  assert.deepEqual(effectiveStyle(restored.models[0],restored.groups[0]),{visible:true,opacity:.21});
  assert.equal(effectiveStyle(restored.models[1],restored.groups[0]).visible,false);
  updateLayers(restored,'removeGroup',{id:g.id});
  assert.equal(restored.groups.length,0);
  assert.equal(restored.models[1].groupId,'');
  assert.deepEqual(effectiveStyle(restored.models[0]),{visible:true,opacity:.42});
  updateLayers(restored,'remove',{id:'b'});
  assert.equal(restored.activeId,'a');
  assert.equal(restored.models.length,1);
  assert.equal(restoreWorkspace([a],saved).activeId,'a');
});

test('overlapping disc tiles are requested once, including inactive models',async()=>{
  const {prepareTiles,siteQueue,modelSpot}=await import('../public/tile-stream.js');
  const {Matrix4,Box3}=await import('three');
  const discs=[0,8].map(x=>modelSpot(new Box3().setFromArray(a.bounds),new Matrix4().makeTranslation(x,0,0)));
  const tiles=[-8,0,4,10,15].map(x=>({bounds:[x,0,-1,x+1,10,1],overview:[0,3],x}));
  const entries=prepareTiles(tiles,null,new Box3());
  assert.deepEqual(siteQueue(entries,discs,true).map(t=>t.tile.x).sort((x,y)=>x-y),[0,4,10]);
  assert.deepEqual(siteQueue(entries,discs,true),siteQueue(entries,discs.reverse(),true));
});

test('focus mode is per layer and does not alter survey coverage or placement',async()=>{
  const {packWorkspace,restoreWorkspace,coverage}=await workspace;
  const state=restoreWorkspace([a,b],{models:[{id:a.id},{id:b.id}]});
  assert.deepEqual(state.models.map(m=>m.wholeSpot),[false,false]);
  assert.deepEqual(state.models.map(m=>m.spotSize),[100,100]);
  state.models[0].spotSize=175;
  state.models[1].spotSize=55;
  state.models[1].wholeSpot=true;
  const restored=restoreWorkspace([b,a],JSON.parse(packWorkspace(state)));
  assert.deepEqual(restored.models.map(m=>m.wholeSpot),[false,true]);
  assert.deepEqual(restored.models.map(m=>m.spotSize),[175,55]);
  assert.deepEqual(coverage(restored.models,2),coverage([a,b],2));
});

test('invalid size preferences cannot hide a model or expand the map',async()=>{
  const {spotPercent}=await workspace;
  assert.deepEqual([undefined,NaN,Infinity,null,{},'999'].map(spotPercent),Array(6).fill(100));
  assert.deepEqual([-23,25,100,300,301].map(spotPercent),[25,25,100,300,300]);
});
