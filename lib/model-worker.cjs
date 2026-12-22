'use strict';

// Local converter for EchoBIM Site. Adapted from EchoBIM 0.2.31 on 2026-12-21.
// Convert IFC once and retain a standard, compressed That Open .frag file.
// A shared mesh stream lets a browser reopen the site without another IFC/WASM
// parse, with one binary geometry block per unique representation.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const zlib = require('node:zlib');
const deflate = require('node:util').promisify(zlib.deflate);
const THREE = require('three');
const FRAGS = require('@thatopen/fragments');
const {createImporter, processIfc} = require('./bridge/ifc-importer.cjs');
const geometryPool = require('./bridge/shared-geometry.cjs');
const {placement} = require('./bridge/placement.cjs');
const {surveyLevels} = require('./bridge/levels.cjs');
const {readAuthorFrame,captureAuthorFrame}=require('./bridge/author-frame.cjs');

class ModelError extends Error {}
let prior = -1, lastAt = 0;
function report(stage,progress) {
  const now=performance.now();
  if (!Number.isFinite(progress) || progress<prior || (now-lastAt<100 && progress-prior<0.04)) return;
  lastAt=now;
  prior=progress;
  process.send({stage,progress});
}

// Viewer offsets and user-entered references are local to this workspace.
function importedFrame(model) {
  const data=model.getMetadata()?.echoBim;
  const f=data?.frame;
  if(data?.version!==1 || !['base','building','site'].includes(f?.kind) ||
    !Array.isArray(f.origin) || f.origin.length!==3 || !f.origin.every(Number.isFinite) ||
    !Number.isFinite(f.angle))return null;
  const frame={kind:f.kind,origin:f.origin,angle:f.angle};
  if(Number.isFinite(f.trueNorth))frame.trueNorth=f.trueNorth;
  return frame;
}

function extract(model,dir,frame) {
  const ids=model.getItemsWithGeometry();
  if (ids.length>100000) throw new ModelError('Model exceeds 100,000 geometry elements. Split it into smaller files.');
  if (!ids.length) throw new ModelError('No renderable geometry found in this file.');
  const {transform,sourceAt,anchorAt,suggestionAt}=placement(model);
  const materials=model.getMaterials();
  const samples=model.getSamples();
  const data=new Map(model.getItemsData(ids,{
    attributes:['Name'], attributesDefault:false, relationsDefault:{attributes:false,relations:false}
  }).map(item=>[item._localId.value,item]));
  const all=new THREE.Box3();
  const point=new THREE.Vector3();
  const elements=[];
  let triangles=0;
  const fd=fs.openSync(path.join(dir,'geometry.bin'),'wx+');
  const pool=geometryPool(fd);
  try {
    for (let i=0;i<ids.length;i++) {
      const id=ids[i], parts=[], item=data.get(id);
      const meshes=model.getItemsGeometry([id], FRAGS.CurrentLod.GEOMETRY)[0];
      for (const mesh of meshes) {
        if (!mesh.positions?.length || !mesh.indices?.length) continue;
        const matrix=transform.clone().multiply(mesh.transform);
        const m=matrix.elements;
        if (!m.every(Number.isFinite)) throw new ModelError('Invalid element placement.');
        triangles+=mesh.indices.length/3;
        if (triangles>5000000) throw new ModelError('Model exceeds 5 million triangles. Split it into smaller files.');
        const block=pool.intern(mesh,matrix.determinant()<0);
        const mat=materials.get(samples.get(mesh.sampleId)?.material);
        const color=mat ? [mat.r/255,mat.g/255,mat.b/255,mat.a/255] : [0.72,0.77,0.8,1];
        // Only rendered vertices determine the survey pivot. The corners of
        // a rotated part's local AABB can lie metres outside its actual mesh.
        if (color[3]>0) {
          for (const index of mesh.indices)
            all.expandByPoint(point.fromArray(mesh.positions,index*3).applyMatrix4(matrix));
        }
        parts.push({
          offset:block.offset,vertices:block.vertices,indices:block.indices,color,
          transform:[m[0],m[1],m[2],m[4],m[5],m[6],m[8],m[9],m[10],m[12],m[13],m[14]]
        });
      }
      if (!parts.length) continue;
      elements.push({
        local_id:id,kind:item?._category?.value || 'IFCELEMENT',name:item?.Name?.value || 'Element '+id,
        guid:item?._guid?.value || '', parts
      });
      if (!(i%20)) report('Preparing browser geometry',0.56+0.40*(i+1)/ids.length);
    }
  } finally { fs.closeSync(fd); }
  if (!elements.length || all.isEmpty()) throw new ModelError('No supported meshes were found.');
  const center=all.getCenter(new THREE.Vector3());
  center.y=all.min.y;
  for (const element of elements) {
    for (const part of element.parts) {
      part.transform[9]-=center.x;
      part.transform[10]-=center.y;
      part.transform[11]-=center.z;
    }
  }
  const anchor=anchorAt(center);
  const bounds=[...all.min.sub(center).toArray(), ...all.max.sub(center).toArray()];
  const summary={anchor,suggestedAnchor:suggestionAt(center),bounds,survey:surveyLevels(model),
    coordinates:{...sourceAt(center),frame},
    count:elements.length,triangles,geometryBytes:pool.byteLength};
  fs.writeFileSync(path.join(dir,'model.json'),JSON.stringify({
    schema:1, ...summary, elements, geometry:'geometry.bin', frag:'source.frag',
    uniqueGeometryCount:pool.size
  }));
  return summary;
}

async function convert({source,dir,hash,ext,maxRaw,maxFile}) {
  if (fs.statSync(source).size>maxFile) throw new ModelError('File exceeds 512 MiB.');
  let bytes=fs.readFileSync(source);
  if (createHash('sha256').update(bytes).digest('hex')!==hash) throw new ModelError('The source changed. Please retry.');
  let raw, compressed,frame=null;
  if (ext==='.ifc') {
    if (!bytes.subarray(0,4096).toString().includes('ISO-10303-21'))
      throw new ModelError('Invalid IFC STEP header.');
    report('Converting IFC to Frag',0.03);
    const importer=createImporter(FRAGS);
    ({raw,frame}=await captureAuthorFrame(FRAGS,()=>processIfc(FRAGS,importer,{
      bytes,raw:true,progressCallback:p=>report('Converting IFC to Frag',0.03+0.49*Math.min(1,p))
    }),bytes,importer));
    bytes=null;
    if (raw.byteLength>maxRaw) throw new ModelError('Decompressed geometry exceeds 1.5 GiB.');
    compressed=deflate(raw,{level:4,chunkSize:1024*1024});
    compressed.catch(()=>{}); // Re-throw below after extracting render data.
  } else {
    report('Reading local Frag',0.08);
    try { raw=zlib.inflateSync(bytes,{maxOutputLength:maxRaw}); }
    catch { throw new ModelError('Expected a compressed That Open Fragments 3.x file up to 1.5 GiB decompressed.'); }
  }
  report('Decoding Fragments',0.53);
  const model=new FRAGS.SingleThreadedFragmentsModel(hash,raw,true);
  try {
    await model.ready;
    const summary=extract(model,dir,frame||importedFrame(model));
    report('Caching local Frag',0.97);
    const frag=compressed ? await compressed : bytes;
    fs.writeFileSync(path.join(dir,'source.frag'),frag);
    return {...summary,fragBytes:frag.length};
  } finally {model.dispose();}
}

// Old immutable manifests are already centred. Compute their true pivot
// once, without rewriting the mesh, converter receipt or original Frag.
async function inspect({dir,hash,maxRaw}) {
  const {modelFootprints}=await import('../public/footprint.js');
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'model.json'),'utf8'));
  const bytes=fs.readFileSync(path.join(dir,'geometry.bin'));
  const buffer=bytes.byteOffset===0 && bytes.byteLength===bytes.buffer.byteLength ?
    bytes.buffer : bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  const {whole}=modelFootprints(manifest,buffer);
  if(whole.isEmpty())throw new ModelError('No visible geometry.');
  const pivot=whole.getCenter(new THREE.Vector3());
  pivot.y=whole.min.y;
  const bounds=[...whole.min.sub(pivot).toArray(),...whole.max.sub(pivot).toArray()];
  const raw=zlib.inflateSync(fs.readFileSync(path.join(dir,'source.frag')),{maxOutputLength:maxRaw});
  const model=new FRAGS.SingleThreadedFragmentsModel(hash,raw,true);
  try {
    await model.ready;
    return {pivot:pivot.toArray(),bounds,survey:surveyLevels(model)};
  } finally { model.dispose(); }
}

// Recover an existing immutable cache's centring translation from a single
// mesh. No new tessellation or rewrite of the Frag/geometry is required.
async function coordinates({dir,hash,maxRaw,pivot,source}) {
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'model.json'),'utf8'));
  const frame=source ? await readAuthorFrame(fs.readFileSync(source)) : null;
  const raw=zlib.inflateSync(fs.readFileSync(path.join(dir,'source.frag')),{maxOutputLength:maxRaw});
  const model=new FRAGS.SingleThreadedFragmentsModel(hash,raw,true);
  try {
    await model.ready;
    const {transform,sourceAt}=placement(model);
    for(const element of manifest.elements) {
      const meshes=model.getItemsGeometry([element.local_id],FRAGS.CurrentLod.GEOMETRY)[0];
      const mesh=meshes.find(m=>m.positions?.length && m.indices?.length);
      const t=element.parts[0]?.transform;
      if(!mesh || !t)continue;
      const full=transform.clone().multiply(mesh.transform);
      const center=new THREE.Vector3().setFromMatrixPosition(full)
        .sub(new THREE.Vector3().fromArray(t,9));
      if(pivot)center.add(new THREE.Vector3().fromArray(pivot));
      return {...sourceAt(center),frame:frame||importedFrame(model)};
    }
    throw new ModelError('Source coordinates unavailable.');
  } finally {model.dispose()}
}

function finish(message,code) {
  process.send(message,()=>process.exit(code));
}
process.once('message',data=>(data.coordinates?coordinates(data):data.inspect?inspect(data):convert(data)).then(summary=>finish({summary},0)).catch(err=>{
  const error=err instanceof ModelError ? err.message :
    err.code==='ENOSPC' ? 'Not enough local storage to convert this file.' :
    'Unable to convert this file. Check that it contains valid IFC or Frag 3.x geometry.';
  finish({error},1);
}));
