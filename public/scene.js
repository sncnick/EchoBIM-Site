import {modelFootprints} from './footprint.js';
import {placementOffset,sceneOrigin,sceneStyle,spotPercent} from './workspace.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { textureBudgetPlugin } from './texture-budget.js';
import { buildModel } from './model-mesh.js';
import {buildOverview, prepareTiles, modelSpot, siteQueue, bindSpot, createSpotMask} from './tile-stream.js';
import {detailPlan} from './texture-budget.js';

const {clamp,degToRad,radToDeg} = THREE.MathUtils;
const vec=(...args) => new THREE.Vector3(...args);
const iso=vec(0.75,0.86,1.04).normalize();
const FOV=37;
const tan=Math.tan(degToRad(FOV/2));

async function localFile(path, signal) {
  const url=new URL(path,location.href);
  if (url.origin!==location.origin) throw Error('Only local files are supported.');
  const response=await fetch(url,{mode:'same-origin',redirect:'error',signal});
  if (!response.ok) throw Error('Could not read a local scene file ('+response.status+').');
  return response;
}

function destroy(group) {
  const resources=new Set();
  group.traverse(node => {
    if (node.geometry) resources.add(node.geometry);
    if (node.isInstancedMesh) resources.add(node);
    if (node.material) {
      for (const m of [node.material].flat()) {
        if (resources.has(m)) continue;
        resources.add(m);
        for (const t of Object.values(m)) if (t?.isTexture) resources.add(t);
      }
    }
  });
  for (const resource of resources) {
    if (resource.isTexture) resource.image?.close?.();
    resource.dispose();
  }
  group.clear();
}

function setOpacity(group, opacity) {
  const touched=new Set();
  group.traverse(node => {
    if (!node.material) return;
    node.userData.originalShadow ??= node.castShadow;
    node.castShadow=node.userData.originalShadow && opacity>0;
    for (const mat of [node.material].flat()) {
      if (touched.has(mat)) continue;
      touched.add(mat);
      mat.userData.original ??= {opacity:mat.opacity, transparent:mat.transparent, depthWrite:mat.depthWrite};
      const original=mat.userData.original;
      const transparent=original.transparent || opacity<1;
      if (transparent!==mat.transparent) mat.needsUpdate=true;
      mat.transparent=transparent;
      mat.depthWrite=original.depthWrite && opacity>=1;
      mat.opacity=original.opacity*opacity;
    }
  });
}

// Keep survey tiles inside the requested HK1980 footprint, including any
// overhanging geometry in edge tiles. Coordinates here are local east/-north.
function tileClip(clip) {
  if (!clip) return null;
  const [x,z,x2,z2]=clip;
  if (![x,z,x2,z2].every(Number.isFinite) || x>=x2 || z>=z2) {
    throw Error('Invalid map boundary.');
  }
  return [
    new THREE.Plane(vec(1,0,0),-x),new THREE.Plane(vec(-1,0,0),x2),
    new THREE.Plane(vec(0,0,1),-z),new THREE.Plane(vec(0,0,-1),z2)
  ];
}

// All translated tiles are self-contained GLB. Reject linked textures and
// buffers even if a future importer accidentally permits them.
function tileLoader(renderer) {
  const manager=new THREE.LoadingManager();
  manager.setURLModifier(url => {
    if (/^(blob:|data:)/.test(url)) return url;
    const u=new URL(url,location.href);
    if (u.origin===location.origin && /^\/vendor\/basis\/basis_transcoder\.(wasm|js)$/.test(u.pathname)) return u.href;
    throw Error('External tile resources are disabled.');
  });
  const ktx=new KTX2Loader(manager).setWorkerLimit(2).setTranscoderPath('/vendor/basis/').detectSupport(renderer);
  // Share the KTX decoder, but never change bitmap settings on an in-flight GLB.
  function createLoader(maxSide) {
    const loader=new GLTFLoader(manager).setKTX2Loader(ktx);
    if (maxSide) loader.register(parser=>textureBudgetPlugin(parser,maxSide));
    return loader;
  }
  const anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
  async function read(loader,tile,signal,planes,spot) {
    const bytes=await (await localFile(tile.url,signal)).arrayBuffer();
    signal.throwIfAborted();
    const matrix=tile.matrix;
    if (matrix?.length!==16 || !matrix.every(Number.isFinite)) throw Error('Invalid LandsD tile placement.');
    if (bytes.byteLength<20 || new DataView(bytes).getUint32(0,true)!==0x46546c67) throw Error('Invalid tile mesh.');
    const gltf=await loader.parseAsync(bytes,'');
    const root=new THREE.Group();
    root.name=tile.name||'LandsD';
    root.matrix.fromArray(matrix);
    root.matrixAutoUpdate=false;
    root.add(gltf.scene);
    const cache=new Map();
    function material(old) {
      if (cache.has(old)) return cache.get(old);
      if (old.map) old.map.anisotropy=anisotropy;
      const mat=new THREE.MeshLambertMaterial({
        color:old.color, map:old.map, vertexColors:old.vertexColors,
        opacity:old.opacity, transparent:old.transparent, depthWrite:old.depthWrite,
        side:THREE.DoubleSide, alphaTest:old.alphaTest, clippingPlanes:planes
      });
      // Survey textures already contain shadows and directional light.
      if (!tile.demo && old.map) {
        mat.emissiveMap=old.map;
        mat.emissive.copy(old.color).multiplyScalar(0.55);
        mat.color.multiplyScalar(0.48);
      }
      if (spot) bindSpot(mat,spot);
      mat.forceSinglePass=true;
      cache.set(old,mat);
      old.dispose();
      return mat;
    }
    gltf.scene.traverse(node => {
      if (node.isLight) node.visible=false;
      if (!node.isMesh) return;
      node.receiveShadow=true;
      node.castShadow=!!tile.demo;
      if (!node.geometry.attributes.normal) node.geometry.computeVertexNormals();
      node.material=Array.isArray(node.material)?node.material.map(material):material(node.material);
    });
    return root;
  }
  return {read,createLoader,dispose:()=>{if (ktx.transcoderPending) ktx.dispose();}};
}

export function createScene(canvas,onCameraChange=()=>{},onStreamStatus=()=>{}) {
  const renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:'high-performance'});
  renderer.setClearColor(0xe7edf2);
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate=false;
  const world=new THREE.Scene();
  const model=new THREE.Group(), tiles=new THREE.Group(), grid=new THREE.Group(), outline=new THREE.Group();
  world.add(model,tiles,grid,outline);
  const layers={model,tiles,grid};
  const opacities={model:1,tiles:1};
  const sun=new THREE.DirectionalLight(0xfff4df,2.18);
  sun.castShadow=true;
  sun.shadow.mapSize.setScalar(Math.min(1536,renderer.capabilities.maxTextureSize));
  sun.shadow.radius=2;
  sun.shadow.bias=-0.00012;
  world.add(sun,sun.target,new THREE.HemisphereLight(0xf0f7ff,0xc7d4e5,1.64));
  const fill=new THREE.DirectionalLight(0xe1efff,0.36);
  fill.position.set(-1,0.6,0.25);
  world.add(fill);

  const loader=tileLoader(renderer);
  const roots=new Map();
  // Use exactly the same ground-space discs for shading and local detail.
  // Only the mask follows the eyes. Keep hidden layers' detail ready to show.
  const spotMask=createSpotMask();
  function updateMask() {
    const visible=[];
    if (model.visible && opacities.model>0) {
      for (const root of roots.values()) {
        if (root.placed && root.node.visible) visible.push(root.disc);
      }
    }
    spotMask.update(visible);
  }
  function spotInfo(id) {
    const root=roots.get(id);
    const mapped=tiles.visible && opacities.tiles>0;
    return {radius:root?.disc?.w??0,count:mapped?spotMask.count.value:0,
      visible:!!(mapped && root?.placed && root.node.visible && model.visible && opacities.model>0)};
  }
  function resizeSpot(item) {
    const root=roots.get(item.id);
    root.disc=modelSpot(root.core,root.node.matrix,spotPercent(item.spotSize)/100);
    updateMask();
    redraw();
  }
  const modelBox=new THREE.Box3(), tileBox=new THREE.Box3(), extentBox=new THREE.Box3();
  const perspectives=new THREE.PerspectiveCamera(FOV,1,0.01,5000);
  const orthographic=new THREE.OrthographicCamera(-50,50,50,-50,-5000,5000);
  let camera=perspectives;
  camera.position.copy(iso).multiplyScalar(250);
  const orbit=new OrbitControls(camera,canvas);
  orbit.rotateSpeed=0.62;
  orbit.panSpeed=0.92;
  orbit.zoomSpeed=1.16;
  orbit.minDistance=0.05;
  orbit.maxDistance=250000;
  orbit.minZoom=0.001;
  orbit.maxZoom=100000;
  orbit.maxPolarAngle=Math.PI*0.49999;
  orbit.zoomToCursor=true;
  orbit.mouseButtons.MIDDLE=THREE.MOUSE.PAN;
  let width=1,height=1,frame=0,disposed=false,autoFit=true,extent=500,demoScene=false;
  let modelRequest, tileRequest, tileContext, contextLost=false;
  const events=new AbortController();
  const target=orbit.target;
  const distance=()=>camera.position.distanceTo(target);
  const span=()=>camera.isOrthographicCamera ? 100/camera.zoom: 2*tan*distance();
  function draw() {
    frame=0;
    if (contextLost || disposed) return;
    const depth=distance()+target.length()+extent*2;
    camera.far=Math.max(100,depth*2);
    camera.near=camera.isOrthographicCamera ? -camera.far : clamp(distance()*0.003,0.003,3);
    if (world.fog) {
      // Aerial perspective only in the illustrative city. Real survey data
      // retains its original texture and always stays visible.
      world.fog.near=distance()+Math.max(45,span()-125);
      world.fog.far=world.fog.near+210;
    }
    camera.updateProjectionMatrix();
    renderer.render(world,camera);
    const d=camera.position.clone().sub(target);
    onCameraChange({heading:(360-radToDeg(Math.atan2(d.x,d.z)))%360,scale:span()/height,camera,width,height});
  }
  function redraw(shadows=false) {
    if (disposed) return;
    if (shadows) renderer.shadowMap.needsUpdate=true;
    if (!frame) frame=requestAnimationFrame(draw);
  }
  function box(which='all') {
    const b=new THREE.Box3();
    if (which==='model') return b.copy(modelBox);
    if (model.visible) {
      for (const {node,full} of roots.values()) {
        if (node.visible) b.union(full.clone().applyMatrix4(node.matrix));
      }
    }
    if (tiles.visible && (which==='all' || b.isEmpty())) b.union(tileBox.clone().translate(tiles.position));
    if (which==='all') b.union(extentBox);
    return b;
  }
  function updateShadows() {
    const bounds=box('visible');
    if (bounds.isEmpty()) bounds.copy(modelBox);
    const c=bounds.getCenter(vec());
    const size=bounds.getSize(vec());
    const range=Math.max(2,size.length()*1.45);
    sun.target.position.copy(c);
    sun.position.copy(c).addScaledVector(vec(-0.85,1.12,0.74),range*2);
    const lens=sun.shadow.camera;
    Object.assign(lens,{left:-range,right:range,top:range,bottom:-range,near:0.1,far:range*6});
    lens.updateProjectionMatrix();
    sun.shadow.normalBias=range*0.00057;
    extent=Math.max(100,...[modelBox,bounds,tileBox.clone().translate(tiles.position)].map(b=>b.isEmpty()?0:Math.max(b.min.length(),b.max.length())));
    redraw(true);
  }
  function fit(which='model') {
    const bounds=box(which);
    if (bounds.isEmpty()) return;
    const direction=camera.position.clone().sub(target).normalize();
    const right=vec().crossVectors(camera.up,direction).normalize();
    const up=vec().crossVectors(direction,right);
    const size=bounds.getSize(vec());
    const project=axis=>Math.abs(axis.x)*size.x+Math.abs(axis.y)*size.y+Math.abs(axis.z)*size.z;
    const demoFit=demoScene && which==='model';
    const spanToFit=Math.max(0.5,project(up),project(right)*height/width)/(which==='model'&&!demoFit?0.69:0.84);
    let d=Math.max(spanToFit/(2*tan),project(direction)*0.6+0.1);
    // Nearer corners of broad survey footprints loom larger in perspective.
    // Include depth when framing the complete footprint, not only its centre.
    if (which==='all' && camera.isPerspectiveCamera) {
      for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) {
        const vertex=vec(x,y,z).multiply(size).multiplyScalar(0.5);
        const reach=Math.max(Math.abs(vertex.dot(up)),Math.abs(vertex.dot(right))*height/width);
        d=Math.max(d,vertex.dot(direction)+reach/(tan*0.86));
      }
    }
    bounds.getCenter(target);
    if (demoFit && camera.isPerspectiveCamera) target.y-=size.y*0.11;
    camera.position.copy(target).addScaledVector(direction,d);
    if (camera.isOrthographicCamera) camera.zoom=100/spanToFit;
    orbit.update();
    autoFit=which==='model';
    redraw();
  }
  function view(type) {
    const dir=type==='top'?vec(0,1,0.0001):type==='north'?vec(0,0.08,1).normalize():iso;
    const radius=distance();
    camera.position.copy(target).addScaledVector(dir,radius);
    orbit.update();
    redraw();
  }
  function zoom(multiplier) {
    if (!(multiplier>0)) return;
    autoFit=false;
    if (camera.isOrthographicCamera) camera.zoom=clamp(camera.zoom*multiplier,orbit.minZoom,orbit.maxZoom);
    else camera.position.sub(target).divideScalar(multiplier).add(target);
    orbit.update();
    redraw();
  }
  function setProjection(name) {
    const next=name==='orthographic'?orthographic:perspectives;
    if (camera===next) return;
    const visible=span();
    next.position.copy(camera.position);
    if (next.isOrthographicCamera) next.zoom=100/visible;
    else next.position.sub(target).setLength(visible/(2*tan)).add(target);
    next.updateProjectionMatrix();
    camera=next;
    orbit.object=next;
    orbit.update();
    redraw();
  }
  function resize() {
    if (!canvas.clientWidth || !canvas.clientHeight || disposed) return;
    width=canvas.clientWidth;
    height=canvas.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio||1,2,Math.sqrt(2250000/(width*height))));
    renderer.setSize(width,height,false);
    perspectives.aspect=width/height;
    orthographic.right=50*width/height;
    orthographic.left=-orthographic.right;
    if (autoFit && !modelBox.isEmpty()) fit();
    redraw();
  }
  const observer=new ResizeObserver(resize);
  observer.observe(canvas);
  orbit.addEventListener('change',()=>redraw());
  orbit.addEventListener('start',()=>{autoFit=false;});
  canvas.addEventListener('webglcontextlost',event=>{
    event.preventDefault();
    contextLost=true;
  },{signal:events.signal});
  canvas.addEventListener('webglcontextrestored',()=>{
    contextLost=false;
    renderer.setClearColor(0xe7edf2);
    resize();
    redraw(true);
  },{signal:events.signal});
  resize();
  redraw(true);

  function updateGrid() {
    destroy(grid);
    const size=modelBox.getSize(vec()).length()||100;
    const center=modelBox.getCenter(vec());
    const unit=10**Math.floor(Math.log10(size/8));
    const step=unit*(size>unit*40 ? 5 : size>unit*16 ? 2 : 1);
    // Split long grid lines near the camera. Some WebGL implementations
    // drop a whole segment when it straddles both near and far clip planes.
    const lines=[];
    for (let i=-48;i<=48;i++) {
      for (let j=-48;j<48;j+=4) {
        lines.push(i,0,j, i,0,j+4, j,0,i, j+4,0,i);
      }
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(lines,3));
    const helper=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color:0x7999a9}));
    helper.scale.setScalar(step);
    helper.material.transparent=true;
    helper.material.opacity=0.16;
    helper.material.depthWrite=false;
    helper.position.set(Math.round(center.x/step)*step,modelBox.isEmpty()?0:modelBox.min.y-step*0.012,Math.round(center.z/step)*step);
    grid.add(helper);
  }
  updateGrid();

  function setBounds(bounds) {
    destroy(outline);
    extentBox.makeEmpty();
    if (bounds) {
      const [x,z,x2,z2,y=0]=bounds;
      const corners=[vec(x,y,z),vec(x2,y,z),vec(x2,y,z2),vec(x,y,z2)];
      extentBox.setFromPoints(corners);
      const line=new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(corners),
        new THREE.LineBasicMaterial({color:0x00accc,transparent:true,opacity:0.96,depthTest:false,depthWrite:false}));
      line.renderOrder=100;
      outline.add(line);
      const band=Math.min(x2-x,z2-z)*0.01;
      for (let i=0;i<4;i++) {
        const a=corners[i],b=corners[(i+1)%4];
        const strip=new THREE.Mesh(new THREE.PlaneGeometry(a.distanceTo(b),band),
          new THREE.MeshBasicMaterial({side:THREE.DoubleSide,color:0x12c9ec,transparent:true,opacity:0.19,depthTest:false,depthWrite:false}));
        strip.position.lerpVectors(a,b,0.5);
        strip.position.y+=band/2;
        strip.rotation.y=Math.PI/2*i;
        strip.renderOrder=99;
        outline.add(strip);
      }
    }
    redraw();
  }
  function syncLayers(state) {
    const folders=new Map(state.groups.map(g=>[g.id,g]));
    const active=state.models.find(m=>m.id===state.activeId);
    let visibilityChanged=false;
    for (const item of state.models) {
      const root=roots.get(item.id);
      if (!root) continue;
      const style=sceneStyle(item,folders.get(item.groupId),active);
      const visible=style.visible;
      if (root.node.visible!==visible) visibilityChanged=true;
      root.node.visible=visible;
      if (style.opacity!==root.opacity) {
        root.opacity=style.opacity;
        setOpacity(root.node,style.opacity);
      }
    }
    updateMask();
    if (visibilityChanged) updateShadows();
    else redraw();
  }
  function alignModels(state) {
    const origin=sceneOrigin(state.models);
    const ids=new Set(state.models.map(m=>m.id));
    for (const [id,root] of roots) {
      if (ids.has(id)) continue;
      root.node.removeFromParent();
      destroy(root.node);
      roots.delete(id);
    }
    for (const item of state.models) {
      const root=roots.get(item.id);
      const {node}=root;
      root.placed=!!item.anchor;
      root.core=item.wholeSpot ? root.whole : root.main;
      node.position.fromArray(placementOffset(item.anchor,origin));
      node.rotation.y=degToRad(item.anchor?.rotation||0);
      node.updateMatrix();
      root.disc=modelSpot(root.core,node.matrix,spotPercent(item.spotSize)/100);
    }
    const active=roots.get(state.activeId);
    demoScene=active.demo;
    model.visible=true;
    modelBox.copy(active.core).applyMatrix4(active.node.matrix);
    if (!active.demo) opacities.model=1;
    mapAligned=!!state.models.find(m=>m.id===state.activeId).anchor;
    tiles.visible=mapAligned && mapVisible;
    syncLayers(state);
    updateGrid();
    updateShadows();
  }
  let mapVisible=true,mapAligned=true;
  function clearTiles() {
    tileContext?.detail?.abort();
    tileRequest?.abort();
    tileRequest=null;
    tileContext=null;
    world.fog=null;
    onStreamStatus({total:0});
    destroy(tiles);
    tileBox.makeEmpty();
    renderer.localClippingEnabled=false;
    updateShadows();
  }
  function clear() {
    modelRequest?.abort();
    demoScene=false;
    world.fog=null;
    destroy(model);
    roots.clear();
    modelBox.makeEmpty();
    clearTiles();
    setBounds(null);
    updateGrid();
  }
  async function loadModel({id,manifestUrl,geometryUrl,bounds,pivot,demo=false},onProgress=()=>{}) {
    if (roots.has(id)) return;
    modelRequest?.abort();
    const request=modelRequest=new AbortController();
    const {signal}=request;
    const pending=new THREE.Group();
    try {
      onProgress(0);
      const [manifest,bytes]=await Promise.all([
        localFile(manifestUrl,signal).then(r=>r.json()),
        localFile(geometryUrl,signal).then(r=>r.arrayBuffer())
      ]);
      signal.throwIfAborted();
      onProgress(0.45);
      const geometry=pivot?new THREE.Group():pending;
      if(pivot) {
        geometry.position.fromArray(pivot).negate();
        pending.add(geometry);
      }
      await buildModel(geometry,manifest,bytes,signal,p=>onProgress(0.45+0.54*p));
      signal.throwIfAborted();
      const limits=bounds||manifest.bounds;
      const full=new THREE.Box3();
      if (limits?.length===6 && limits.every(Number.isFinite)) full.setFromArray(limits);
      else full.setFromObject(pending);
      if (full.isEmpty()) throw Error('Model has no spatial extent.');
      const {main,whole}=demo ? {main:full,whole:full} : modelFootprints(manifest,bytes);
      if (whole.isEmpty()) throw Error('Model has no visible geometry.');
      if(pivot) {
        whole.translate(geometry.position);
        if(main!==whole)main.translate(geometry.position);
      }
      pending.visible=false;
      roots.set(id,{node:pending,full,main,whole,core:main,demo,opacity:1});
      model.add(pending);
      onProgress(1);
    } catch (error) {
      request.abort();
      destroy(pending);
      throw error;
    }
  }
  async function loadTiles(list,onProgress=()=>{},clip=null,overviewUrl=null) {
    const planes=tileClip(clip);
    clearTiles();
    if (list[0]?.demo) world.fog=new THREE.Fog(0xe7edf2);
    renderer.localClippingEnabled=!!planes;
    const request=tileRequest=new AbortController();
    const {signal}=request;
    const entries=prepareTiles(list,clip,tileBox);
    updateShadows();
    let overview,error='';
    if (overviewUrl) {
      try {
        const data=await (await localFile(overviewUrl,signal)).arrayBuffer();
        signal.throwIfAborted();
        overview=buildOverview(data,list,planes);
        setOpacity(overview.mesh,opacities.tiles);
        tiles.add(overview.mesh);
        redraw();
      } catch(e) {
        signal.throwIfAborted();
        error='Overview unavailable. Showing local detail only.';
        console.warn(error,e);
      }
    }
    tileContext={request,entries,planes,clip,overview,error,resident:new Map()};
    await refreshDetail(onProgress);
  }
  // The spotlight changes independently of the survey rectangle. Keep the
  // overview and reuse matching detailed meshes when changing focus modes.
  async function refreshDetail(onProgress=()=>{}) {
    if (!tileContext) return;
    const {request,entries,planes,clip,overview,resident}=tileContext;
    let {error}=tileContext;
    tileContext.detail?.abort();
    const {signal}=tileContext.detail=new AbortController();
    // The shader uses world coordinates. Convert its discs back into tile
    // space only for selecting detail from the unmodified local index.
    const discs=[...roots.values()].filter(r=>r.placed).map(r=>{
      const disc=r.disc.clone();
      disc.x-=tiles.position.x;
      disc.y-=tiles.position.z;
      return disc;
    });
    const wanted=siteQueue(entries,discs,!!overview);
    const {release,queue,maxSide}=detailPlan(wanted,resident,entries[0]?.tile.demo);
    for (const tile of release) {
      const {root}=resident.get(tile);
      root.removeFromParent();
      destroy(root);
      overview?.setDetail(tile,false);
      resident.delete(tile);
    }
    const decoder=loader.createLoader(maxSide);
    // Full-site redraws are expensive on dense meshes. Preserve incremental
    // progress, with at most eight intermediate frames plus user interaction.
    const batchSize=Math.max(8,Math.ceil(queue.length/8));
    let done=0,next=0,failed=0;
    async function processNext() {
      while (next<queue.length) {
        signal.throwIfAborted();
        const {tile}=queue[next++];
        let root;
        try {
          root=await loader.read(decoder,tile,signal,planes,spotMask);
        } catch(e) {
          signal.throwIfAborted();
          if (!overview) throw e;
          // Keep the preview in place for unreadable tiles.
          failed++;
          error=failed+' detailed tile'+(failed===1?'':'s')+' unavailable';
        }
        if (signal.aborted) {
          if (root) destroy(root);
          signal.throwIfAborted();
        }
        if (root) {
          // For a resolution change keep the original visible until its
          // replacement is ready. Never flash the grey overview in between.
          const previous=resident.get(tile);
          if (previous) {
            previous.root.removeFromParent();
            destroy(previous.root);
          }
          setOpacity(root,opacities.tiles);
          tiles.add(root);
          resident.set(tile,{root,maxSide});
          overview?.setDetail(tile,true);
          if (!tile.bounds) {
            root.updateWorldMatrix(true,true);
            const bounds=new THREE.Box3().setFromObject(root).translate(tiles.position.clone().negate());
            if (planes) {
              bounds.min.x=Math.max(bounds.min.x,clip[0]);
              bounds.min.z=Math.max(bounds.min.z,clip[1]);
              bounds.max.x=Math.min(bounds.max.x,clip[2]);
              bounds.max.z=Math.min(bounds.max.z,clip[3]);
            }
            if (!bounds.isEmpty()) tileBox.union(bounds);
          }
        }
        onProgress(++done/queue.length,done,queue.length);
        if (done===1 || (done<queue.length && done%batchSize===0)) {
          if (!tileBox.isEmpty()) extent=Math.max(extent,tileBox.min.length(),tileBox.max.length());
          redraw(tile.demo===true);
          await new Promise(resolve=>setTimeout(resolve,0));
        }
      }
    }
    try {
      onProgress(queue.length?0:1,0,queue.length);
      await Promise.all(Array.from({length:Math.min(4,queue.length)},processNext));
      signal.throwIfAborted();
      onStreamStatus({resident:resident.size,total:entries.length,error});
      updateShadows();
    } catch (error) {
      if (signal.aborted) return;
      if (request===tileRequest) clearTiles();
      throw error;
    }
  }
  function shiftMap({east,north,height}) {
    if(tiles.position.x===east && tiles.position.y===height && tiles.position.z===-north)return;
    tiles.position.set(east,height,-north);
    updateShadows();
  }
  function toggle(name,value) {
    if (!layers[name]) return;
    if (name==='tiles') mapVisible=!!value;
    layers[name].visible=!!value && (name!=='tiles' || mapAligned);
    if (name==='model') updateMask();
    redraw(true);
  }
  function opacity(name,value) {
    if (!(name in opacities)) return;
    opacities[name]=clamp(value,0,1);
    setOpacity(layers[name],opacities[name]);
    if (name==='model') updateMask();
    redraw(true);
  }
  canvas.addEventListener('keydown',e=>{
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    switch (e.key.toLowerCase()) {
      case '+':case '=':zoom(1.2);break;
      case '-':zoom(1/1.2);break;
      case 'f':fit();break;
      case 't':view('top');break;
      case 'i':view('iso');break;
      case 'n':view('north');break;
      default:return;
    }
    e.preventDefault();
  },{signal:events.signal});
  function dispose() {
    if (disposed) return;
    disposed=true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    events.abort();
    modelRequest?.abort();
    tileContext?.detail?.abort();
    tileRequest?.abort();
    orbit.dispose();
    destroy(world);
    spotMask.dispose();
    sun.shadow.dispose();
    loader.dispose();
    renderer.dispose();
  }
  function labelAnchor(id) {
    const root=roots.get(id);
    return root?.node.visible && model.visible && opacities.model>0 ? root.node.position : null;
  }
  return {labelAnchor,redraw,loadModel,loadTiles,shiftMap,refreshDetail,setBounds,alignModels,syncLayers,resizeSpot,spotInfo,setProjection,setVisible:toggle,setOpacity:opacity,
    fit,view,zoom,clear,clearTiles,dispose};
}
