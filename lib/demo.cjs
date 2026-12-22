'use strict';

// An original, entirely synthetic waterfront district. All distances are metres.
// Nothing here is derived from site data. Both layers share the same local origin.
const fs = require('node:fs/promises');
const path = require('node:path');
const T = require('three');
const cube = new T.BoxGeometry(), crown = new T.DodecahedronGeometry(1);
const white = 0xfffdf6, silver = 0xc7e1e3;
const palette = [0x568469,0x7fa477,0x9abc82,0x6c966b,0x719868,0x84af81];

function context(seed) {
  const pieces = [];
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const pick = list => list[Math.floor(random()*list.length)];
  function box(x,y,z,w,h,d,color,shape=cube) {
    pieces.push({x,y,z,w,h,d,color,shape});
  }
  function tree(x,y,z,r=1.6) {
    box(x,y+0.88*r,z,0.16*r,1.76*r,0.16*r,0x91877e);
    box(x,y+1.85*r,z,r,1.25*r,r,pick(palette),crown);
  }
  return {pieces,box,tree,random,pick};
}

// Rounded floor plates with vertical walls, flat caps and crisp normals.
function plate(w,d,r) {
  const profile=new T.Shape();
  const a=w/2,b=d/2;
  profile.moveTo(-a+r,-b);
  profile.lineTo(a-r,-b);
  profile.quadraticCurveTo(a,-b,a,-b+r);
  profile.lineTo(a,b-r);
  profile.quadraticCurveTo(a,b,a-r,b);
  profile.lineTo(-a+r,b);
  profile.quadraticCurveTo(-a,b,-a,b-r);
  profile.lineTo(-a,-b+r);
  profile.quadraticCurveTo(-a,-b,-a+r,-b);
  return new T.ExtrudeGeometry(profile,{depth:1,curveSegments:5,bevelEnabled:false})
    .rotateX(-Math.PI/2).translate(0,-0.5,0);
}

function landmark() {
  const c=context(473), {box,tree,random,pick}=c;
  const greens=[0x63a270,0x93ba76,0x659254];
  // Alternating curtain glass and uninterrupted bands of projecting limestone.
  function wing(x,y,z,w,d,floors,height,style) {
    const radius=3;
    const glass=plate(w,d,radius), slab=plate(w+2,d+2,radius+1);
    const glassColors=[0x1e7686,0x238397,0x328fa0,0x399aac,0x439dad,0x4faec0];
    for(let level=0;level<floors;level++) {
      const at=y+level*height;
      const band=level===floors-1?0.95:0.52;
      const tint=glassColors[Math.min(5,Math.floor((at+10)/19))];
      box(x,at+height/2,z,1,height,1,tint,glass);
      box(x,at+height-band-0.16,z,1,0.34,1,0x285365,glass);
      box(x,at+height-band/2,z,1,band,1,white,slab);
      for (const side of [-1,1]) {
        // Different glass reflectance along each frontage, plus a narrower
        // shadow reveal beneath each slab. Vertical fins tie floors together.
        for (const front of [true,false]) {
          const size=(front?w:d)-radius*2;
          const n=Math.max(2,Math.round(size/2.15));
          const gap=size/n;
          for(let i=0;i<n;i++) {
            const pos=gap*(i+0.5)-size/2;
            const color=pick([0x1e697e,0x327d8d,tint,tint,0x67bbcb,0x156579]);
            if(random()<0.5) box(x+(front?pos:side*w/2),at+height*0.47,z+(front?side*d/2:pos),
              front?gap-0.11:0.035,height-1.17,front?0.035:gap-0.11,color);
          }
        }
      }
    }
    const H=floors*height;
    for(const side of [-1,1]) for(const front of [true,false]) {
      const size=(front?w:d)-radius*2;
      const n=Math.max(2,Math.round(size/2.15));
      for(let i=0;i<=n;i++) {
        const pos=i*size/n-size/2;
        const deep=(style && (i===1 || i===n-1));
        const fin=deep?1.16:0.32, width=deep?0.57:0.13;
        box(x+(front?pos:side*(w/2+fin/2)),y+H/2,z+(front?side*(d/2+fin/2):pos),
          front?width:fin,H,front?fin:width,deep?white:silver);
      }
    }
    return y+H;
  }
  function planter(x,y,z,w,n) {
    box(x,y+0.28,z,w,0.56,2.1,white);
    box(x,y+0.58,z,w-0.26,0.26,1.88,pick(greens));
    for(let i=0;i<n;i++) tree(x+((i+0.5)/n-0.5)*w,y+0.65,z,1.02+random()*0.64);
  }
  function roof(x,y,z,w,d) {
    box(x,y+0.065,z,w-1,0.13,d-1,0xc9d2ce);
    box(x,y+0.16,z+d/2-4,w-4,0.18,5.4,0x8ab078);
    planter(x,y+0.2,z+d/2-2.5,w-4,6);
    box(x-1,y+1.45,z-2,w*0.5,2.9,d*0.42,0xd5e0df);
    box(x-1,y+2.95,z-2,w*0.5+0.9,0.27,d*0.42+0.9,white);
    for(let i=0;i<6;i++) box(x-1+(i-2.5)*2.06,y+3.13,z-2,1.9,0.2,5.7,0x628398);
    for(let i=0;i<3;i++) {
      const m=x+w/2-3.5, n=z-6+i*3.25;
      box(m,y+0.86,n,2.8,1.8,2.8,0x9db2b6);
      box(m,y+1.78,n,2.1,0.12,2.1,0x627d84);
    }
    box(x-6,y+4.6,z-4,0.17,3.3,0.17,white);
  }
  // The retail plinth, entrance canopy and planted skycourt.
  box(0,0.3,0,1,0.6,1,0xe8e4d5,plate(96,60,6));
  const deck=wing(0,0.6,0,89,48,3,4.4,false);
  box(4,5.1,26.6,22,0.52,6.4,white);
  for (const x of [-5,13]) box(x,2.7,28.4,0.35,4.8,0.35,silver);
  for(const x of [-37,-20,24,37]) tree(x,0.6,26.7,1.98);
  for(const x of [-35,-22,-8,6,20,34]) planter(x,deck,22,12,3);
  for(let i=0;i<6;i++) tree(42,deck,-19+i*6.8,1.72);
  box(4,deck+0.14,12,10,0.27,12,0x53bcc0);
  // A pair of staggered towers with south-facing, stepped garden terraces.
  function tower(x,z,tall) {
    let y=deck;
    const levels=tall?[7,7,6]:[5,5,4];
    for(let i=0;i<3;i++) {
      const w=36-i*3, d=33-i*5;
      const ax=x+(tall?1:-1)*i, az=z-i*2.5;
      y=wing(ax,y,az,w,d,levels[i],3.72,true);
      if(i<2) {
        box(ax,y+0.12,az+d/2-1.5,w-1,0.24,4.2,0xa9c695);
        planter(ax,y+0.24,az+d/2-1.6,w-3,7);
        box(ax,y+0.62,az+d/2+0.75,w-3,1.24,0.12,0x7bb1b4);
      } else roof(ax,y,az,w,d);
    }
  }
  tower(-22,2,false);
  tower(19,-5,true);
  const sky=wing(-1,deck+7*3.72,-3,14,11,1,3.72,false);
  planter(0,sky,-2,8,2);
  return c.pieces;
}

function meshData(geometry) {
  const positions=geometry.attributes.position.array;
  const normals=geometry.attributes.normal.array;
  const indices=geometry.index?Uint32Array.from(geometry.index.array):
    Uint32Array.from({length:positions.length/3},(_,i)=>i);
  return {positions,normals,indices};
}

async function writeModel(dir,pieces) {
  const pool=new Map(), chunks=[], elements=[], bounds=new T.Box3();
  let offset=0, triangles=0;
  const corners=new T.Box3();
  for(const {x,y,z,w,h,d,shape,color} of pieces) {
    if(!pool.has(shape)) {
      const {positions,normals,indices}=meshData(shape);
      shape.computeBoundingBox();
      pool.set(shape,{offset,vertices:positions.length/3,indices:indices.length});
      for(const a of [positions,normals,indices]) {
        chunks.push(Buffer.from(a.buffer,a.byteOffset,a.byteLength));
        offset+=a.byteLength;
      }
    }
    corners.copy(shape.boundingBox).applyMatrix4(new T.Matrix4().makeScale(w,h,d).setPosition(x,y,z));
    bounds.union(corners);
    const part={...pool.get(shape),transform:[w,0,0,0,h,0,0,0,d,x,y,z],
      color:[(color>>16)/255,(color>>8&255)/255,(color&255)/255,1]};
    elements.push({local_id:elements.length+1,parts:[part]});
    triangles+=part.indices/3;
  }
  const summary={bounds:[...bounds.min.toArray(),...bounds.max.toArray()],count:elements.length,triangles};
  await fs.writeFile(path.join(dir,'geometry.bin'),Buffer.concat(chunks));
  await fs.writeFile(path.join(dir,'model.json'),JSON.stringify({schema:1,...summary,elements}));
  return summary;
}

// Three by three street cells per tile. The west edge of the central block
// faces a tree-lined quay. Roads on neighbouring cells meet at their borders.
function district(col,row) {
  const {pieces,box,tree,pick,random}=context(873+col+row*13);
  const stone=[0xe0dbcf,0xebe9dc,0xeee8da,0xd3dddb,0xe9e9e4,0xede8e0];
  function car(x,z,across) {
    const color=pick([0xc66959,white,white,0x9da6a7,0xa8b8bf,0xb7d2c1,0x668394]);
    box(x,0.41,z,across?4.25:1.82,0.82,across?1.82:4.25,color);
    box(x,1.07,z,across?2.88:1.7,0.52,across?1.7:2.88,0x72858d);
    box(x,1.36,z,across?2.12:1.7,0.16,across?1.7:2.12,color);
  }
  function building(x,z,w,d,h) {
    const cladding=pick(stone);
    const glass=pick([0xbdc7c8,0xc4cecb,0xb7c4ca,0xc2cacf,0xb4c7c9]);
    box(x,h/2,z,w,h,d,cladding);
    const floors=Math.floor(h/3.6);
    // Recessed strips, corner piers, roof parapet, cores, condensers.
    for(let i=1;i<floors;i++) {
      box(x,3.6*i+1.2,z,w+0.14,1.56,d+0.14,glass);
    }
    for(const side of [-1,1]) for(const sign of [-1,1])
      box(x+side*(w/2-0.62),h/2,z+sign*(d/2-0.64),1.5,h,1.5,cladding);
    box(x,h+0.24,z,w+0.7,0.5,d+0.7,0xf6f4eb);
    box(x,h+0.52,z,w-1.8,0.08,d-1.8,0xd8dcd6);
    box(x-w/5,h+1.88,z,w*0.33,2.8,d*0.53,cladding);
    box(x-w/5,h+3.31,z,w*0.33+0.4,0.27,d*0.53+0.4,white);
    for(let i=0;i<3;i++) {
      box(x+w*0.26,h+1.04,z-3+i*3,3,1.12,2.4,0xaebfc0);
      box(x+w*0.26,h+1.6,z-3+i*3,2,0.15,1.7,0xd8dcdb);
    }
  }
  for(let dx=-1;dx<=1;dx++) for(let dz=-1;dz<=1;dz++) {
    const a=3*col+dx,b=3*row+dz;
    const x=a*120,z=b*80;
    if(a<0) {
      const edge=a===-1?-82:x+60;
      const w=edge-x+60;
      box(edge-w/2,-5.3,z,w,0.6,80,0x92cfda);
      for(let i=0;i<18;i++)
        box(edge-4-random()*(w-8),-4.98,z+random()*80-40,random()*6+1,0.08,0.4,pick([0xa5dce1,0x86c4ce]));
      if(a===-1 && b%2===0) {
        box(-94,-3,z,26,4,5,0xd9d8c6);
        for(const sign of [-1,1]) {
          const cx=-96+sign*5,cz=z+sign*7;
          box(cx,-4.4,cz,11,1.6,4.3,white);
          box(cx+1,-3.3,cz,5,0.95,3.4,0x597d88);
          box(cx+1,-2.68,cz,6,0.35,3.6,white);
        }
      }
      continue;
    }
    if(!a) {
      box(-71,-2.93,z,22,6,80,0xe1dccc);
      box(-80,-0.04,z,1.2,1.1,80,white);
      box(-72,0.16,z,4,0.3,80,0xa5c69c);
      for(let i=0;i<8;i++) tree(-72,0.32,z+i*10-35,2.7);
    }
    box(x,-0.61,z,120,1.2,80,0xb5bfc5);
    box(x,-0.01,z,106,0.26,66,0xe4e2d8);
    for(const s of [-1,1]) {
      // Road markings along the inside edge of each block.
      box(x,0.005,z+s*33.7,106,0.02,0.16,white);
      box(x+s*53.7,0.005,z,0.16,0.02,66,white);
      for(let i=-5;i<=5;i++)
        box(x+i*9,0.01,z+s*39.87,4.8,0.04,0.12,white);
      for(let i=-3;i<=3;i++)
        box(x+s*59.87,0.01,z+i*8,0.12,0.04,4,white);
      for(let i=0;i<5;i++) for(const t of [-1,1]) {
        box(x+s*49,0.012,z+t*(34.3+i*1.16),3,0.03,0.61,white);
        box(x+s*(54.3+i*1.16),0.012,z+t*29,0.61,0.03,3,white);
      }
      for(let i=0;i<3;i++) car(x-39+i*31+random()*16,z+s*36.8,true);
      for(let i=0;i<2;i++) car(x+s*56.9,z-24+i*26+random()*15,false);
      for(let i=-4;i<=4;i++) tree(x+i*10,0.13,z+s*31.1,1.74+random());
      for(let i=-2;i<=2;i++) tree(x+s*50.9,0.13,z+i*10,1.98+random());
    }
    if(!a && !b) continue;
    const close=b>0 && a<=1;
    const park=b===1 && a===0;
    const count=pick([3,4,4]);
    const spacing=94/count;
    for(let i=0;i<count;i++) for(let j=0;j<2;j++) {
      const u=x+spacing*(i-(count-1)/2), v=z+j*27-13.5;
      if((park && i<3) || random()<0.11) {
        box(u,0.2,v,spacing-1,0.18,24,0xb8cfa5);
        for(let k=0;k<7;k++) tree(u+(random()-0.5)*(spacing-3),0.27,v+(random()-0.5)*21,1.6+random()*1.4);
      } else {
        const h=(close?2+Math.floor(random()*4):4+Math.floor(random()*10))*3.6;
        building(u,v,spacing-2.5-random()*3.5,17+random()*7,h);
      }
    }
  }
  return pieces;
}

// Single indexed, vertex-coloured primitive per tile. Byte normals and linear
// RGBA keep the nine embedded GLBs small and require no decoder or textures.
function tileBuffer(pieces) {
  const cache = new Map([[cube,meshData(cube)],[crown,meshData(crown)]]);
  let n=0, count=0;
  for(const {shape} of pieces) {
    const m=cache.get(shape);
    n+=m.positions.length/3;
    count+=m.indices.length;
  }
  const positions=new Float32Array(n*3), normals=new Float32Array(n*3);
  const colors=new Uint8Array(n*4), indices=new Uint32Array(count);
  const bounds=new T.Box3(), point=new T.Vector3(), rgb=new T.Color();
  let v=0, i=0;
  for(const {x,y,z,w,h,d,color,shape} of pieces) {
    const src=cache.get(shape);
    rgb.setHex(color);
    for(const index of src.indices) indices[i++]=v+index;
    for(let p=0;p<src.positions.length;p+=3,v++) {
      point.fromArray(src.positions,p);
      point.set(point.x*w+x,point.y*h+y,point.z*d+z).toArray(positions,v*3);
      bounds.expandByPoint(point);
      point.fromArray(src.normals,p);
      point.set(point.x/w,point.y/h,point.z/d).normalize().toArray(normals,v*3);
      colors[v*4]=Math.round(rgb.r*255);
      colors[v*4+1]=Math.round(rgb.g*255);
      colors[v*4+2]=Math.round(rgb.b*255);
      colors[v*4+3]=255;
    }
  }
  let length=0;
  const arrays=[positions,normals,colors,indices];
  const bufferViews=arrays.map((array,index)=>{
    const byteOffset=length;
    length+=array.byteLength;
    return {buffer:0,byteOffset,byteLength:array.byteLength,target:index===3?34963:34962};
  });
  const json=JSON.stringify({
    asset:{version:'2.0',generator:'EchoBIM Site example'},scene:0,
    scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1,COLOR_0:2},indices:3,material:0}]}],
    materials:[{pbrMetallicRoughness:{metallicFactor:0,roughnessFactor:1},doubleSided:true}],
    buffers:[{byteLength:length}],bufferViews,accessors:[
      {bufferView:0,componentType:5126,count:n,type:'VEC3',min:bounds.min.toArray(),max:bounds.max.toArray()},
      {bufferView:1,componentType:5126,count:n,type:'VEC3'},
      {bufferView:2,componentType:5121,count:n,type:'VEC4',normalized:true},
      {bufferView:3,componentType:5125,count,type:'SCALAR'}
    ]
  });
  const metadata=Buffer.from(json.padEnd(Math.ceil(json.length/4)*4,' '));
  const u32=(...words)=>Buffer.from(new Uint32Array(words).buffer);
  return Buffer.concat([u32(0x46546c67,2,28+metadata.length+length,metadata.length,0x4e4f534a),
    metadata,u32(length,0x004e4942),...arrays.map(a=>Buffer.from(a.buffer))]);
}

async function generateDemo(dir) {
  await fs.mkdir(dir,{recursive:true});
  const model=await writeModel(dir,landmark());
  const tiles=[];
  for(const x of [0,-1,1]) for(const z of [0,-1,1]) {
    const name='Example '+(x+2)+'-'+(z+2);
    const file=path.resolve(dir,'example-'+(x+2)+'-'+(z+2)+'.glb');
    await fs.writeFile(file,tileBuffer(district(x,z)));
    tiles.push({file,name,matrix:new T.Matrix4().toArray()});
  }
  return {...model,tiles,anchor:{east:836500,north:819100,height:5,rotation:0,method:'Example site'}};
}
module.exports={generateDemo};
