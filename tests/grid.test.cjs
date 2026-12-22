'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {hkGrid,unproject,valid,gridFrame}=require('../lib/grid.cjs');

test('native grid control point and raw versus corrected elevation channels',()=>{
  const [east,north]=hkGrid(114.158,22.2819);
  assert.ok(Math.abs(east-834322.868777)<.001);
  assert.ok(Math.abs(north-815891.568920)<.001);
  const base={east,north,height:9.1};
  const raw=gridFrame(base),echo=gridFrame(base,true);
  const up=origin=>origin.reduce((h,x,i)=>h+(x-raw.origin[i])*raw.frame[i*3+1],0);
  assert.ok(Math.abs(up(gridFrame({...base,height:52.35}).origin)-43.25)<1e-6);
  assert.ok(Math.abs(up(echo.origin)+2.69777)<.001);
});

test('HK1980 to WGS84 and back, east/up/south and mPD near and away from central meridian',()=>{
  for(const [east,north] of [[836694.05,819069.8],[815000,835000],[855000,825000]]) {
    assert.ok(valid(east,north));
    const projected=hkGrid(...unproject(east,north));
    assert.ok(Math.hypot(projected[0]-east,projected[1]-north)<1e-5);
    const {origin,frame}=gridFrame({east,north,height:7});
    const target=gridFrame({east:east+100,north:north+50,height:10});
    for(const [index,want] of [100,3,-50].entries()){
      const offset=target.origin.reduce((sum,x,i)=>sum+(x-origin[i])*frame[i*3+index],0);
      assert.ok(Math.abs(offset-want)<0.01);
    }
  }
  assert.equal(valid(0,0),false);
  assert.throws(()=>gridFrame({east:Infinity,north:0}),/anchor/);
});
