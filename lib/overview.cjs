'use strict';

// Opaque low-resolution fallback for survey tiles while full textures stream.
// Topology and placement come solely from local GLBs. The per-tile vertex
// ranges allow the renderer to retire each patch as its real mesh arrives.
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {setImmediate:yieldTurn}=require('node:timers/promises');
const MAX_VERTICES=250000, MAX_INDICES=1500000;
const MAX_PRIMITIVES=16, MAX_TRIANGLES=400, MAX_TILE_BYTES=33*1024*1024;

function accessor(doc,bin,index,type) {
  const a=doc.accessors?.[index],v=doc.bufferViews?.[a?.bufferView];
  if(!a||a.type!==type||a.normalized||a.sparse||v?.buffer!==0||v.extensions) return;
  const vector=type==='VEC3';
  const ArrayType=vector ? a.componentType===5126 && Float32Array :
    {5121:Uint8Array,5123:Uint16Array,5125:Uint32Array}[a.componentType];
  if(!ArrayType||!Number.isInteger(a.count)||a.count<=0||a.count>(vector?MAX_VERTICES:MAX_INDICES)) return;
  const n=vector?3:1, bytes=ArrayType.BYTES_PER_ELEMENT;
  const first=v.byteOffset??0, offset=a.byteOffset??0, stride=v.byteStride??(n*bytes);
  if(![first,offset,stride,v.byteLength].every(x=>Number.isSafeInteger(x)&&x>=0)||
     stride<n*bytes||stride%bytes||first+v.byteLength>bin.length||
     offset+stride*(a.count-1)+n*bytes>v.byteLength) return;
  const start=bin.byteOffset+first+offset;
  if(start%bytes!==0) return;
  return new ArrayType(bin.buffer,start,(a.count-1)*stride/bytes+n);
}

function geometry(buf) {
  if(buf.length<28||buf.readUInt32LE(0)!==0x46546c67||buf.readUInt32LE(4)!==2||
     buf.readUInt32LE(8)!==buf.length||buf.readUInt32LE(16)!==0x4e4f534a) return;
  const end=20+buf.readUInt32LE(12);
  if(end+8>buf.length||buf.readUInt32LE(end+4)!==0x004e4942||end+8+buf.readUInt32LE(end)>buf.length) return;
  const doc=JSON.parse(buf.toString('utf8',20,end));
  // Decline complex scenes rather than positioning transformed objects twice.
  const node=doc.nodes?.[0],mesh=doc.meshes?.[node?.mesh];
  if(doc.nodes?.length!==1||!mesh||node.matrix||node.translation||node.scale||node.rotation||
     node.skin!==undefined||node.extensions||!Array.isArray(mesh.primitives)||mesh.primitives.length>MAX_PRIMITIVES) return;
  const bin=buf.subarray(end+8,end+8+buf.readUInt32LE(end));
  return mesh.primitives.map(p=>primitive(doc,bin,p)).filter(Boolean);
}
function primitive(doc,bin,p) {
  if((p.mode??4)!==4||p.targets||p.extensions) return;
  const idx=accessor(doc,bin,p.indices,'SCALAR');
  const points=accessor(doc,bin,p.attributes?.POSITION,'VEC3');
  if(!idx||!points||idx.length%3) return;
  const a=doc.accessors[p.attributes.POSITION];
  const stride=(doc.bufferViews[a.bufferView].byteStride??12)/4;
  if(idx.length!==doc.accessors[p.indices].count) return;
  return {points,idx,stride,count:a.count};
}

function scratch() {
  return {
    coords:new Float32Array(0),edges:new Int32Array(0),cells:new Uint16Array(0),
    means:new Float64Array(4096*3),weights:new Int32Array(4096),
    triangles:new Float32Array(MAX_TRIANGLES*9),seen:new Set()
  };
}
function simplify({points,idx,stride,count},m,s,resolution=60) {
  if(s.cells.length<count) {
    const capacity=Math.min(MAX_VERTICES,Math.max(4096,count*2));
    s.coords=new Float32Array(capacity*3);
    s.cells=new Uint16Array(capacity);
    s.edges=new Int32Array(capacity);
  }
  const {coords,edges,cells,means,weights,triangles,seen}=s;
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
  for(let i=0,j=0;i<count*3;i+=3,j+=stride) {
    const u=points[j],v=points[j+1],w=points[j+2];
    const x=coords[i]=Math.fround(m[0]*u+m[4]*v+m[8]*w+m[12]);
    const y=coords[i+1]=Math.fround(m[1]*u+m[5]*v+m[9]*w+m[13]);
    const z=coords[i+2]=Math.fround(m[2]*u+m[6]*v+m[10]*w+m[14]);
    x0=Math.min(x0,x); y0=Math.min(y0,y); z0=Math.min(z0,z);
    x1=Math.max(x1,x); y1=Math.max(y1,y); z1=Math.max(z1,z);
  }
  const dx=x1-x0,dy=y1-y0,dz=z1-z0;
  const area=dx*dy+dx*dz+dy*dz;
  if(!(area>0&&Number.isFinite(area))) return;
  edges.fill(0,0,count);
  for(let i=0;i<idx.length;i+=3) {
    const a=idx[i],b=idx[i+1],c=idx[i+2];
    if(a>=count||b>=count||c>=count) return;
    // Interior edge contributions cancel in an oriented triangle fan. A
    // nonzero remainder identifies a boundary vertex without an edge table.
    edges[a]+=b-c; edges[b]+=c-a; edges[c]+=a-b;
  }
  // Thin pieces and seams already below the target budget can be
  // retained verbatim, avoiding cracks caused by over-simplification.
  if(idx.length<=300) {
    let n=0;
    for(let i=0;i<idx.length;i++) {
      const k=idx[i]*3;
      triangles[n++]=coords[k]; triangles[n++]=coords[k+1]; triangles[n++]=coords[k+2];
    }
    return Buffer.from(triangles.buffer,0,n*4);
  }
  const step=Math.sqrt(area/resolution);
  const scale=d=>d===0?0:Math.min(15,Math.max(1,Math.round(d/step)))/d;
  const sx=scale(dx),sy=scale(dy),sz=scale(dz);
  weights.fill(0);
  for(let i=0,j=0;i<count;i++,j+=3) {
    const x=coords[j],y=coords[j+1],z=coords[j+2];
    const cell=Math.round((x-x0)*sx)+16*Math.round((y-y0)*sy)+256*Math.round((z-z0)*sz);
    cells[i]=cell;
    const k=cell*3, weight=weights[cell], boundary=edges[i]!==0;
    // Keep patch edges on their contours. Corners shared across sheets
    // should not be pulled toward the centres of their neighbouring cells.
    if(weight<0&&!boundary) continue;
    if(weight===0||(boundary&&weight>0)) {
      means[k]=x; means[k+1]=y; means[k+2]=z;
      weights[cell]=boundary?-1:1;
    } else {
      means[k]+=x; means[k+1]+=y; means[k+2]+=z;
      weights[cell]+=boundary?-1:1;
    }
  }
  for(let i=0;i<weights.length;i++) {
    const w=Math.abs(weights[i]);
    if(w>1) {means[3*i]/=w;means[3*i+1]/=w;means[3*i+2]/=w;}
  }
  seen.clear();
  let n=0;
  for(let i=0;i<idx.length;i+=3) {
    const a=cells[idx[i]],b=cells[idx[i+1]],c=cells[idx[i+2]];
    if(a===b||a===c||b===c) continue;
    const lo=Math.min(a,b,c),hi=Math.max(a,b,c);
    const key=(lo*4096+(a+b+c-lo-hi))*4096+hi;
    if(seen.has(key)) continue;
    seen.add(key);
    for(const cell of [a,b,c]) {
      const k=cell*3;
      triangles[n++]=means[k]; triangles[n++]=means[k+1]; triangles[n++]=means[k+2];
    }
    if(n===triangles.length) {
      // Reduce cell density for complex tiles instead of dropping an
      // arbitrary suffix of faces, which would leave large visible holes.
      if(resolution>5) return simplify({points,idx,stride,count},m,s,resolution>60?52:resolution/2);
      break;
    }
  }
  if(!n && resolution===60) return simplify({points,idx,stride,count},m,s,240);
  return Buffer.from(triangles.buffer,0,n*4);
}

function regular(file) {
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  return stat?.isFile()?stat.size:0;
}
function restore(tiles,file,sidecar) {
  if(regular(sidecar)!==tiles.length*4) return false;
  const sizes=fs.readFileSync(sidecar);
  let start=0;
  for(let i=0;i<tiles.length;i++) {
    const count=sizes.readUInt32LE(i*4);
    if(count%3||count>MAX_TRIANGLES*MAX_PRIMITIVES*3) return false;
    tiles[i].overview=[start,count];
    start+=count;
  }
  return start>0&&regular(file)===start*12;
}

async function overview(tiles,dest,onProgress=()=>{}) {
  if(!tiles.length) return null;
  const dir=path.resolve(dest);
  fs.mkdirSync(dir,{recursive:true});
  if(!fs.lstatSync(dir).isDirectory()) return null;
  const key=createHash('sha256').update('echobim-voxel-3');
  for(const tile of tiles) {
    // The map importer names each GLB by its source digest.
    key.update(JSON.stringify([path.basename(tile.file),tile.bytes,tile.matrix]));
  }
  const id=key.digest('hex');
  const file=path.join(dir,id+'.bin'), sidecar=path.join(dir,id+'.ranges');
  const report=done=>onProgress({stage:'Preparing map overview',progress:done/tiles.length,done,total:tiles.length});
  if(restore(tiles,file,sidecar)) {report(tiles.length);return file;}
  const tmp=file+'.'+randomUUID()+'.tmp';
  const s=scratch(), sizes=Buffer.alloc(tiles.length*4);
  let start=0, fd=fs.openSync(tmp,'wx',0o600);
  try {
    report(0);
    for(let i=0;i<tiles.length;i++) {
      const tile=tiles[i];
      let data;
      try {
        const size=regular(tile.file);
        if(size && size<=MAX_TILE_BYTES) {
          const meshes=geometry(fs.readFileSync(tile.file));
          if(meshes?.length===1) data=simplify(meshes[0],tile.matrix,s);
          else if(meshes?.length) {
            const parts=[];
            for(const mesh of meshes) {
              const segment=simplify(mesh,tile.matrix,s);
              // The scratch buffer is shared. Retain a private copy until
              // this tile's material primitives have all been processed.
              if(segment?.length) parts.push(Buffer.from(segment));
            }
            data=Buffer.concat(parts);
          }
        }
      } catch(error) {
        if(error.code && error.code!=='ENOENT') throw error;
      }
      const count=data?.length/12||0;
      if(count) fs.writeFileSync(fd,data);
      sizes.writeUInt32LE(count,i*4);
      tile.overview=[start,count];
      start+=count;
      if(i%32===31) {report(i+1);await yieldTurn();}
    }
    fs.closeSync(fd); fd=undefined;
    report(tiles.length);
    if(!start) return null;
    fs.renameSync(tmp,file);
    fs.writeFileSync(tmp,sizes,{flag:'wx',mode:0o600});
    fs.renameSync(tmp,sidecar);
    return file;
  } finally {
    if(fd!==undefined) fs.closeSync(fd);
    fs.rmSync(tmp,{force:true});
  }
}
module.exports={overview};
