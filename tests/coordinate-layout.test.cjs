const {test}=require('node:test');
const assert=require('node:assert/strict');
const layout=import('../public/coordinate-layout.js');

test('stacked labels with mixed text heights leave a gap and reserve toolbar space',async()=>{
  const {coordinateSlots}=await layout;
  const heights=[175,95,107,185,205,155];
  for(const [width,bottom] of [[880,736],[612,1240]]) {
    const top=120;
    const positions=coordinateSlots(width,top,bottom,238,heights);
    assert.equal(positions.length,heights.length);
    positions.forEach(({x,y},i)=>{
      assert.ok(x>=10 && x+238<=width-74);
      assert.ok(y>=top && y+heights[i]<=bottom);
      for(let j=0;j<i;j++) {
        const b=positions[j];
        assert.ok(Math.abs(x-b.x)>=248 || y-b.y>=heights[j]+10);
      }
    });
  }
});
test('narrow, short and crowded views switch to scrolling without dropping labels',async()=>{
  const {coordinateSlots}=await layout;
  assert.equal(coordinateSlots(390,70,610,238,[125,175]),null);
  assert.equal(coordinateSlots(760,120,299,238,[180,175]),null);
  assert.equal(coordinateSlots(1100,70,760,238,Array(23).fill(144)),null);
});
