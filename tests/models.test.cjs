'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {convert} = require('../lib/models.cjs');

const {step}=require('./block.cjs');

function workspace(t,opts) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'echo-model-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'project.ifc'), cacheDir=path.join(root,'cache');
  fs.writeFileSync(source,step(opts));
  return {source,cacheDir};
}
function near(actual,expected,eps=.0001) {
  assert.ok(Math.abs(actual-expected)<eps,actual+' was not near '+expected);
}

test('millimetre IFC map conversion with a 90 degree rotation, then local Frag round trip',async t=>{
  const input=workspace(t,{mapped:true});
  const progress=[];
  const output=await convert({...input,onProgress:e=>progress.push(e.progress)});
  assert.equal(progress.at(-1),1);
  assert.ok(progress.every((n,i)=>n>=0 && n<=1 && (!i || n>=progress[i-1])));
  assert.equal(output.count,1);
  assert.equal(output.triangles,12);
  assert.equal(output.cached,false);
  assert.equal(output.anchor.method,'IFC map conversion');
  near(output.anchor.east,837500.25-22);
  near(output.anchor.north,821345.5+10);
  near(output.anchor.height,24.75);
  near(output.anchor.rotation,90);
  [-2,0,-1,2,3,1].forEach((v,i)=>near(output.bounds[i],v));
  const file=path.join(output.dir,'source.frag');
  const roundTrip=await convert({source:file,cacheDir:input.cacheDir});
  assert.deepEqual(roundTrip.anchor,output.anchor);
  assert.deepEqual(roundTrip.bounds,output.bounds);
  assert.equal(roundTrip.triangles,output.triangles);
  assert.ok(fs.readFileSync(file).equals(fs.readFileSync(path.join(roundTrip.dir,'source.frag'))));
  const manifest=JSON.parse(fs.readFileSync(path.join(output.dir,'model.json')));
  const element=manifest.elements[0];
  assert.equal(element.kind,'IFCWALL');
  assert.equal(element.name,'Block');
  assert.equal(element.parts[0].indices,36);
  assert.equal(element.parts[0].transform.length,12);
  assert.equal(output.geometryBytes,fs.statSync(path.join(output.dir,'geometry.bin')).size);
  assert.equal(fs.readdirSync(output.dir).some(name=>name.endsWith('.ifc')),false);
});

test('HK grid world placement, no IfcMapConversion',async t=>{
  const input=workspace(t,{x:837400.123,y:821234.456,z:8.25});
  const result=await convert(input);
  assert.equal(result.anchor.method,'HK1980 coordinates');
  near(result.anchor.east,837400.123);
  near(result.anchor.north,821234.456);
  near(result.anchor.height,8.25);
  near(result.anchor.rotation,0);
});

// A 20 × 10 m right triangle has no vertex at (20, 10). Rotating its
// enclosing rectangle by 45° would introduce a false north or bottom extent.
for (const vertical of [false,true]) {
  test(`rotated ${vertical?'vertical':'horizontal'} triangle anchors match indexed IFC and Frag geometry`,async t=>{
    const {modelFootprints}=await import('../public/footprint.js');
    const origin={x:837500,y:821345,z:21.75};
    const input=workspace(t,origin);
    const profile=[
      '#10=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#42);',
      '#42=IFCPOLYLINE((#43,#44,#45,#43));',
      '#43=IFCCARTESIANPOINT((0.,0.));',
      '#44=IFCCARTESIANPOINT((20000.,0.));',
      '#45=IFCCARTESIANPOINT((0.,10000.));',
      vertical?'#46=IFCDIRECTION((0.,1.,0.));':'#46=IFCDIRECTION((0.,0.,1.));',
      vertical?'#47=IFCDIRECTION((1.,0.,-1.));':'#47=IFCDIRECTION((1.,1.,0.));'
    ].join('\n');
    fs.writeFileSync(input.source,step(origin)
      .replace('#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4000.,2000.);',profile)
      .replace('#7,$,$','#7,#46,#47'));
    const ifc=await convert(input);
    const frag=await convert({source:path.join(ifc.dir,'source.frag'),cacheDir:input.cacheDir});
    for (const {anchor,bounds,dir} of [ifc,frag]) {
      near(anchor.east,origin.x+2.5*Math.SQRT2,.001);
      near(anchor.north,origin.y+(vertical?1.5:5*Math.SQRT2),.001);
      near(anchor.height,origin.z-(vertical?10*Math.SQRT2:0),.001);
      const manifest=JSON.parse(fs.readFileSync(path.join(dir,'model.json')));
      const bytes=fs.readFileSync(path.join(dir,'geometry.bin'));
      const {whole}=modelFootprints(manifest,bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
      near(whole.min.y,0);
      near(whole.min.x+whole.max.x,0);
      near(whole.min.z+whole.max.z,0);
      [...whole.min.toArray(),...whole.max.toArray()].forEach((v,i)=>near(bounds[i],v));
    }
  });
}

test('non-unity survey scale applies to world offset and model size',async t=>{
  const result=await convert(workspace(t,{mapped:true,scale:.0009996}));
  near(result.anchor.east,837500.25-22*.9996);
  near(result.anchor.north,821345.5+10*.9996);
  near(result.anchor.height,21.75+3*.9996);
  near(result.bounds[3],2*.9996);
});

test('local and other-CRS files require manual alignment',async t=>{
  for (const opts of [{},{mapped:true,crs:'EPSG:32650'},{mapped:true,crs:'WGS84'}]) {
    const result=await convert(workspace(t,opts));
    assert.equal(result.anchor,null);
    assert.equal(result.suggestedAnchor,null);
  }
});

test('draft WGS84 map plus HK-like placement suggests a position but never applies it',async t=>{
  const opts={mapped:true,crs:'EPSG:6326',scale:304.8,conversion:'0.,0.,0.,1.,6.12E-17',
    x:836175.125,y:820021.375,z:-2.5};
  const input=workspace(t,opts);
  const result=await convert(input);
  assert.equal(result.anchor,null);
  assert.equal(result.suggestedAnchor.sourceCrs,opts.crs);
  near(result.suggestedAnchor.east,opts.x);
  near(result.suggestedAnchor.north,opts.y);
  near(result.suggestedAnchor.height,opts.z);
  near(result.suggestedAnchor.rotation,0);
  near(result.bounds[3],2);
  const again=await convert({source:path.join(result.dir,'source.frag'),cacheDir:input.cacheDir});
  assert.equal(again.anchor,null);
  assert.deepEqual(again.suggestedAnchor,result.suggestedAnchor);
  for(const change of [{x:7,y:12},{crs:'EPSG:32650'},{conversion:'1.,0.,0.,1.,0.'},
    {conversion:'0.,0.,0.,0.,1.'}]) {
    const other=await convert(workspace(t,{...opts,...change}));
    assert.equal(other.anchor,null);
    assert.equal(other.suggestedAnchor,null);
  }
});

test('coalesces identical jobs, reuses content across renames and repairs broken cache',async t=>{
  const input=workspace(t);
  const [a,b]=await Promise.all([convert(input),convert(input)]);
  assert.equal(a.dir,b.dir);
  const source=path.join(path.dirname(input.source),'renamed.ifc');
  fs.copyFileSync(input.source,source);
  const hit=await convert({...input,source});
  assert.equal(hit.cached,true);
  assert.equal(hit.dir,a.dir);
  fs.truncateSync(path.join(a.dir,'geometry.bin'),0);
  const repaired=await convert(input);
  assert.equal(repaired.cached,false);
  assert.ok(fs.statSync(path.join(a.dir,'geometry.bin')).size>0);
});

test('invalid files fail without publishing partial output',async t=>{
  const input=workspace(t);
  fs.writeFileSync(input.source,'invalid data');
  await assert.rejects(convert(input),/STEP header/);
  const source=input.source.replace('.ifc','.frag');
  fs.renameSync(input.source,source);
  await assert.rejects(convert({...input,source}),/Fragments 3/);
  assert.deepEqual(fs.readdirSync(input.cacheDir),[]);
});

test('legacy cache recentres exactly once and preserves manual world positions and immutable files',async t=>{
  const {withSurvey}=require('../lib/models.cjs');
  const input=workspace(t,{x:837400,y:821000,z:8});
  const {dir,anchor}=await convert(input);
  const file=path.join(dir,'model.json');
  const old=JSON.parse(fs.readFileSync(file));
  const tr=old.elements[0].parts[0].transform;
  tr[9]+=3;tr[10]+=2;tr[11]-=6;
  delete old.survey;
  fs.writeFileSync(file,JSON.stringify(old));
  const manual={...anchor,rotation:90,height:11,method:'Manual placement'};
  const record={original:anchor,anchor:manual};
  const [a,b]=await Promise.all([withSurvey(record,dir),withSurvey(record,dir)]);
  assert.deepEqual(a,b);
  near(a.anchor.east,anchor.east-6);
  near(a.anchor.north,anchor.north+3);
  near(a.anchor.height,13);
  near(a.original.east,anchor.east+3);
  near(a.original.north,anchor.north+6);
  near(a.original.height,10);
  assert.deepEqual(await withSurvey(a,dir),a);
  assert.deepEqual(await withSurvey(record,dir),a);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),old);
});
