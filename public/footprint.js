import {Box3,Vector3} from 'three';

// Use the same indexed triangles and local transforms as model-mesh.js.
// Never count unused positions, sampled mesh corners or hidden placements.
// Cache the local volume and indexed bounds once per shared geometry.
function measure(part,positions,indices) {
  const base=part.offset/4, start=base+6*part.vertices;
  const box=new Box3(), point=new Vector3();
  function read(i,out) {
    if (i>=part.vertices) throw Error('Invalid mesh index.');
    out.fromArray(positions,base+3*i);
    box.expandByPoint(out);
  }
  if (!part.indices) {
    for (let i=0;i<part.vertices;i++) read(i,point);
    return {box,volume:0};
  }
  const origin=new Vector3(),a=new Vector3(),b=new Vector3(),c=new Vector3();
  read(indices[start],origin);
  let volume=0;
  // Subtract a nearby vertex for stability with large map coordinates.
  for (let j=start;j<start+part.indices;j+=3) {
    read(indices[j],a);
    read(indices[j+1],b);
    read(indices[j+2],c);
    volume+=a.sub(origin).dot(b.sub(origin).cross(c.sub(origin)));
  }
  return {box,volume:Math.min(Math.abs(volume)/6,boxVolume(box))};
}

function boxVolume({min,max}) {
  return (max.x-min.x)*(max.y-min.y)*(max.z-min.z);
}

function includePart(box,part,geometry,positions,indices,point) {
  const t=part.transform;
  const first=part.offset/4, start=first+6*part.vertices;
  // An axis-aligned placement can reuse its indexed extrema. For rotations
  // transform the actual vertices, not corners of empty bounding space.
  if (!t[1]&&!t[2]&&!t[3]&&!t[5]&&!t[6]&&!t[7]) {
    for (const v of [geometry.box.min,geometry.box.max])
      box.expandByPoint(point.set(t[0]*v.x+t[9],t[4]*v.y+t[10],t[8]*v.z+t[11]));
  } else {
    for (let i=0;i<(part.indices||part.vertices);i++) {
      const j=first+3*(part.indices?indices[start+i]:i);
      const x=positions[j],y=positions[j+1],z=positions[j+2];
      box.expandByPoint(point.set(
        t[0]*x+t[3]*y+t[6]*z+t[9],
        t[1]*x+t[4]*y+t[7]*z+t[10],
        t[2]*x+t[5]*y+t[8]*z+t[11]
      ));
    }
  }
  const det=t[0]*(t[4]*t[8]-t[7]*t[5])-t[3]*(t[1]*t[8]-t[2]*t[7])+t[6]*(t[1]*t[5]-t[2]*t[4]);
  return geometry.volume*Math.abs(det);
}

function median(sorted) {
  const n=sorted.length;
  return (sorted[(n-1)>>1]+sorted[n>>1])/2;
}

// One vote per element, not per triangle or submesh. A single ornate railing
// may have thousands of parts, while the adjoining wall has just one.
function mainBounds(boxes) {
  const full=new Box3();
  for (const box of boxes) full.union(box);
  if (boxes.length<3) return full;
  const samples=new Float64Array(boxes.length);
  const limits=new Box3();
  for (const axis of ['x','y','z']) {
    boxes.forEach((box,i)=>samples[i]=(box.min[axis]+box.max[axis])/2);
    const center=median(samples.sort());
    boxes.forEach((box,i)=>samples[i]=Math.max(center-box.min[axis],box.max[axis]-center));
    samples.sort();
    // A regular run extends twice its median reach. Allow a 25% margin
    // horizontally and 50% vertically for sparse roofs or foundations.
    // Use the third quartile as a floor for coincident placements.
    const scale=axis==='y'?3:2.5;
    const extent=Math.max(0.01,scale*median(samples),samples[Math.floor((samples.length-1)*0.75)]);
    limits.min[axis]=center-extent;
    limits.max[axis]=center+extent;
  }
  const core=new Box3(), remaining=[];
  for (const box of boxes) {
    if (limits.containsBox(box)) core.union(box);
    else remaining.push(box);
  }
  if (remaining.length>=boxes.length/2) return full;
  // A large adjoining slab or wing must survive a high count of small
  // elements. Grow from the cluster, keeping isolated survey objects out.
  for (let pass=0;pass<16 && remaining.length;pass++) {
    const n=remaining.length;
    for (let i=n-1;i>=0;i--) {
      const b=remaining[i];
      if (!core.intersectsBox(b)) continue;
      core.union(b);
      remaining[i]=remaining[remaining.length-1];
      remaining.pop();
    }
    if (n===remaining.length) break;
  }
  return core;
}

// Site files may represent a complete building as ONE solid and the
// surroundings as hundreds of separate elements. A dominant building mass
// takes precedence over the statistical cluster. Neither modifies placement.
const buildingKinds=new Set(['IFCBUILDINGELEMENTPROXY','IFCBUILDING','IFCBUILTELEMENT','IFCFACILITY']);
export function modelFootprints(manifest,bytes) {
  const positions=new Float32Array(bytes),indices=new Uint32Array(bytes);
  const point=new Vector3(),boxes=[],whole=new Box3(),cache=new Map();
  let total=0,largest=0,body;
  for (const element of manifest.elements) {
    const box=new Box3();
    let volume=0;
    for (const part of element.parts) {
      if (part.color[3]<=0) continue;
      let geometry=cache.get(part.offset);
      if (!geometry) {
        geometry=measure(part,positions,indices);
        cache.set(part.offset,geometry);
      }
      volume+=includePart(box,part,geometry,positions,indices,point);
    }
    if (box.isEmpty()) continue;
    boxes.push(box);
    whole.union(box);
    total+=volume;
    if (buildingKinds.has(element.kind) && volume>largest && volume>=boxVolume(box)*.25) {
      largest=volume;
      body=box;
    }
  }
  const main=body && largest>total*.5 ? body : mainBounds(boxes);
  return {main,whole};
}

export function modelFootprint(manifest,bytes) {
  return modelFootprints(manifest,bytes).main;
}
