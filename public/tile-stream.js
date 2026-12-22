import {Box3, Color, Vector3, Vector4, Mesh, MeshLambertMaterial, DoubleSide,
  BufferAttribute, BufferGeometry, DynamicDrawUsage, DataTexture, FloatType, RGBAFormat} from 'three';

const CONTEXT_COLOR=new Color(0xc2d0db);

// Draw the complete low-detail context in one call. A byte per vertex lets
// us swap one coarse tile for its detailed counterpart in the same frame,
// without re-uploading geometry or relying on a depth offset to hide it.
export function buildOverview(bytes,tiles,planes) {
  if (!bytes.byteLength || bytes.byteLength%36) throw Error('Invalid overview geometry.');
  const positions=new Float32Array(bytes);
  const n=positions.length/3;
  for (const tile of tiles) {
    const [start,count]=tile.overview||[];
    if (!Number.isInteger(start) || !Number.isInteger(count) || start<0 || count<0 ||
        start%3 || count%3 || start+count>n) throw Error('Invalid overview tile range.');
  }
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new BufferAttribute(positions,3));
  const masks=new BufferAttribute(new Uint8Array(n),1).setUsage(DynamicDrawUsage);
  geometry.setAttribute('detailLoaded',masks);
  const material=new MeshLambertMaterial({
    color:CONTEXT_COLOR,side:DoubleSide,flatShading:true,clippingPlanes:planes,
    polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:2
  });
  material.forceSinglePass=true;
  material.onBeforeCompile=shader=>{
    shader.vertexShader='attribute float detailLoaded;\n'+shader.vertexShader.replace(
      '#include <project_vertex>',
      '#include <project_vertex>\nif (detailLoaded > 0.5) gl_Position=vec4(2.0,2.0,2.0,1.0);'
    );
  };
  function setDetail(tile,shown) {
    const [start,count]=tile.overview;
    if (!count) return;
    masks.array.fill(shown?1:0,start,start+count);
    masks.addUpdateRange(start,count);
    masks.needsUpdate=true;
  }
  return {mesh:new Mesh(geometry,material),setDetail};
}

export function prepareTiles(list,clip,bounds) {
  return list.map(tile=>{
    const valid=tile.bounds?.length===6 && tile.bounds.every(Number.isFinite);
    const box=valid ? new Box3().setFromArray(tile.bounds) : null;
    if (box && clip) {
      box.min.x=Math.max(box.min.x,clip[0]);
      box.min.z=Math.max(box.min.z,clip[1]);
      box.max.x=Math.min(box.max.x,clip[2]);
      box.max.z=Math.min(box.max.z,clip[3]);
    }
    if (box && !box.isEmpty()) bounds.union(box);
    return {tile,box};
  });
}

// The model box is in metres, before north rotation. Rotate only its centre.
// Rotating an AABB first would inflate the radius near 45 degrees.
export function modelSpot(box,matrix,scale=1) {
  const center=box.getCenter(new Vector3()).applyMatrix4(matrix);
  const size=box.getSize(new Vector3());
  const inner=Math.max(0.1,Math.hypot(size.x,size.z)/2);
  const outer=inner+Math.max(0.5,inner*0.10);
  return new Vector4(center.x,center.z,inner*scale,outer*scale);
}

// Only the XZ footprint matters. An entire tower, including its roof, must
// receive the same treatment at every elevation and from every viewpoint.
export function siteQueue(entries,spot,hasOverview) {
  const queue=[];
  const discs=Array.isArray(spot)?spot:[spot];
  for (const {tile,box} of entries) {
    if (box?.isEmpty()) continue;
    // One detailed mesh per tile, even where several models overlap.
    let d=Infinity, overlaps=!box;
    for (const disc of discs) {
      const distance=box?Math.hypot(Math.max(box.min.x-disc.x,0,disc.x-box.max.x),
                                    Math.max(box.min.z-disc.y,0,disc.y-box.max.z)):0;
      d=Math.min(d,distance);
      if (distance<disc.w) overlaps=true;
    }
    if (!overlaps && hasOverview && tile.overview?.[1]) continue;
    queue.push({tile,d});
  }
  queue.sort((a,b)=>a.d-b.d);
  return queue;
}

// One RGBA texel holds the world X, Z and two radii in metres. A shared table
// avoids per-material uniform array limits and recompiles as layers change.
const DISC_ROW=64;
function discTexture(rows) {
  const data=new Float32Array(DISC_ROW*rows*4);
  const texture=new DataTexture(data,DISC_ROW,rows,RGBAFormat,FloatType);
  texture.needsUpdate=true;
  return texture;
}

export function createSpotMask() {
  const discs={value:discTexture(1)},count={value:0};
  function update(visible) {
    const rows=discs.value.image.height;
    if (visible.length>DISC_ROW*rows) {
      discs.value.dispose();
      discs.value=discTexture(Math.max(rows*2,Math.ceil(visible.length/DISC_ROW)));
    }
    const {data}=discs.value.image;
    for (let i=0;i<visible.length;i++) visible[i].toArray(data,4*i);
    count.value=visible.length;
    if (count.value) discs.value.needsUpdate=true;
  }
  return {discs,count,update,dispose:()=>discs.value.dispose()};
}

// Take the strongest colour contribution at each pixel. Overlapping soft
// edges do not add brightness, and an empty mask leaves all tiles grey.
export function bindSpot(material,mask) {
  material.onBeforeCompile=shader=>{
    shader.uniforms.siteDiscs=mask.discs;
    shader.uniforms.siteDiscCount=mask.count;
    shader.uniforms.siteContext={value:CONTEXT_COLOR};
    shader.vertexShader='varying vec2 siteXZ;\n'+shader.vertexShader.replace(
      '#include <project_vertex>',`
      #include <project_vertex>
      vec4 sitePosition = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        sitePosition = instanceMatrix * sitePosition;
      #endif
      siteXZ = (modelMatrix * sitePosition).xz;`);
    shader.fragmentShader=`
      varying vec2 siteXZ;
      uniform highp sampler2D siteDiscs;
      uniform int siteDiscCount;
      uniform vec3 siteContext;
    `+shader.fragmentShader.replace('#include <lights_lambert_fragment>',`
      float siteGrey = 1.0;
      for (int i=0; i<siteDiscCount; i++) {
        ivec2 cell = ivec2(i % ${DISC_ROW}, i / ${DISC_ROW});
        vec4 disc = texelFetch(siteDiscs, cell, 0);
        vec2 delta = siteXZ - disc.xy;
        float d2 = dot(delta, delta);
        if (d2 >= disc.w * disc.w) continue;
        if (d2 <= disc.z * disc.z) {
          siteGrey = 0.0;
          break;
        }
        siteGrey = min(siteGrey, smoothstep(disc.z, disc.w, sqrt(d2)));
      }
      diffuseColor.rgb = mix(diffuseColor.rgb, siteContext, siteGrey);
      totalEmissiveRadiance *= 1.0 - siteGrey;
      #include <lights_lambert_fragment>`);
  };
}
