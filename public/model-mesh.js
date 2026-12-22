// EchoBIM shared-local geometry. One instanced draw for each heavily reused
// mesh, plus compact vertex-coloured batches for the other placements.
import * as THREE from 'three';

const MAX_BATCH_VERTICES = 96_000;
const tempColor = new THREE.Color();

function place(t) {
  return new THREE.Matrix4().set(
    t[0], t[3], t[6], t[9],
    t[1], t[4], t[7], t[10],
    t[2], t[5], t[8], t[11],
    0, 0, 0, 1
  );
}

function tint([r,g,b]) {
  return tempColor.setRGB(r, g, b, THREE.SRGBColorSpace);
}

function read(bytes, part) {
  const {offset, vertices, indices} = part;
  const n = vertices * 3;
  return {
    xyz: new Float32Array(bytes, offset, n),
    normals: new Float32Array(bytes, offset + 4*n, n),
    ids: new Uint32Array(bytes, offset + 8*n, indices)
  };
}

function geometry(xyz, normals, ids) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  g.setIndex(new THREE.BufferAttribute(ids, 1));
  return g;
}

function instance(bytes, parts, material) {
  const {xyz, normals, ids} = read(bytes, parts[0]);
  const mesh = new THREE.InstancedMesh(geometry(xyz, normals, ids), material, parts.length);
  parts.forEach((part, i) => {
    mesh.setMatrixAt(i, place(part.transform));
    mesh.setColorAt(i, tint(part.color));
  });
  return mesh;
}

function batch(bytes, parts, material) {
  const size = parts.reduce((n,p) => n + p.vertices, 0);
  const xyz = new Float32Array(size*3);
  const normals = new Float32Array(size*3);
  const colors = new Uint8Array(size*3);
  const ids = new Uint32Array(parts.reduce((n,p) => n + p.indices, 0));
  const g = geometry(xyz, normals, ids);
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
  let vertex=0, index=0;
  const point = new THREE.Vector3(), normalMatrix = new THREE.Matrix3();
  for (const part of parts) {
    const data = read(bytes, part);
    const matrix = place(part.transform);
    const color = tint(part.color);
    const red = Math.round(color.r*255), green = Math.round(color.g*255), blue = Math.round(color.b*255);
    normalMatrix.getNormalMatrix(matrix);
    for (let j=0; j<data.xyz.length; j+=3) {
      const p = vertex*3+j;
      point.fromArray(data.xyz,j).applyMatrix4(matrix).toArray(xyz,p);
      point.fromArray(data.normals,j).applyNormalMatrix(normalMatrix).toArray(normals,p);
      colors[p]=red;
      colors[p+1]=green;
      colors[p+2]=blue;
    }
    for (let j=0; j<data.ids.length; j++) ids[index++]=vertex+data.ids[j];
    vertex+=part.vertices;
  }
  return new THREE.Mesh(g, material);
}

export async function buildModel(root, manifest, bytes, signal, progress) {
  let total=0, built=0;
  const groups=new Map(), materials=new Map();
  for (const element of manifest.elements) {
    for (const p of element.parts) {
      if (![p.offset, p.vertices, p.indices].every(Number.isSafeInteger) ||
          p.offset<0 || p.offset%4 || p.vertices<1 || p.indices<3 || p.indices%3 ||
          p.offset+p.vertices*24+p.indices*4>bytes.byteLength ||
          p.transform?.length!==12 || !p.transform.every(Number.isFinite) ||
          p.color?.length!==4 || !p.color.every(Number.isFinite)) {
        throw Error('Invalid model geometry. Reconvert the source file.');
      }
      const alpha=THREE.MathUtils.clamp(p.color[3],0,1);
      if (alpha===0) continue;
      if (!groups.has(alpha)) groups.set(alpha,new Map());
      const group=groups.get(alpha);
      if (!group.has(p.offset)) group.set(p.offset,[]);
      group.get(p.offset).push(p);
      total++;
    }
  }
  if (!total) throw Error('The model contains no visible geometry.');
  function getMaterial(alpha, vertexColors) {
    const key=alpha+':'+vertexColors;
    if (!materials.has(key)) {
      const mat = new THREE.MeshLambertMaterial({
        vertexColors, side:THREE.DoubleSide, opacity:alpha,
        transparent:alpha<1, depthWrite:alpha===1
      });
      mat.forceSinglePass=true;
      materials.set(key,mat);
    }
    return materials.get(key);
  }
  let last=performance.now();
  for (const [alpha,group] of groups) {
    let pending=[], count=0;
    function add(mesh, parts) {
      mesh.castShadow=alpha>=0.8;
      mesh.receiveShadow=true;
      root.add(mesh);
      built+=parts.length;
    }
    function flush() {
      if (!count) return;
      add(batch(bytes,pending,getMaterial(alpha,true)),pending);
      pending=[];
      count=0;
    }
    for (const parts of group.values()) {
      if ((parts.length>=6 || (parts.length>1 && parts[0].vertices>=500)) &&
          parts.every(p => place(p.transform).determinant()>0)) {
        add(instance(bytes,parts,getMaterial(alpha,false)),parts);
      } else {
        for (const p of parts) {
          if (count+p.vertices>MAX_BATCH_VERTICES) flush();
          pending.push(p);
          count+=p.vertices;
        }
      }
      if (performance.now()-last>14) {
        progress(built/total);
        await new Promise(resolve => setTimeout(resolve,0));
        signal.throwIfAborted();
        last=performance.now();
      }
    }
    flush();
  }
}
