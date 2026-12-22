// Coordinates are metres in the local scene. Keep a stable reference when
// choosing a different active model, hiding a folder or sorting the layer tree.
export function sceneOrigin(models) {
  return models.find(m=>m.anchor)?.anchor;
}

export function placementOffset(anchor,origin) {
  if (!anchor || !origin) return [0,0,0];
  return [anchor.east-origin.east,anchor.height-origin.height,origin.north-anchor.north];
}

// A draft CRS with zero offsets may accompany a real project grid. Preview
// it only alongside independent, unmodified grid geometry with the same
// project, vertical datum and storey schedule. Never chain inferred anchors.
export function resolvePlacements(models) {
  const keys=new Map();
  function key(m) {
    if (!keys.has(m)) {
      const {project,levels}=m.survey||{};
      const ok=project && !/^(project( number)?|default|unknown|untitled|n\/a)$/i.test(project)
        && levels?.length>=3 && levels.some(([name,z])=>/^0\s*mPD$/i.test(name) && z===0)
        && new Set(levels.map(([,z])=>z)).size>=3;
      keys.set(m,ok?JSON.stringify([project,levels]):null);
    }
    return keys.get(m);
  }
  for(const item of models) {
    if(item.provisional) {
      item.anchor=null;
      delete item.provisional;
    }
  }
  const refs=models.filter(m=>m.anchor && m.original?.method==='HK1980 coordinates' &&
    ['east','north','height','rotation'].every(k=>m.anchor[k]===m.original[k]) && key(m));
  for (const item of models) {
    const a=item.suggestedAnchor;
    if(item.anchor || !a || a.rotation!==0 || !key(item))continue;
    const match=refs.find(r=>key(r)===key(item) &&
      Math.abs(r.anchor.east-a.east)<r.bounds[3]+item.bounds[3] &&
      Math.abs(r.anchor.north-a.north)<r.bounds[5]+item.bounds[5]);
    if(match) {
      item.anchor={...a,method:'Shared grid preview'};
      item.provisional=match.id;
    }
  }
}

export function mapOffset(input) {
  return Object.fromEntries(['east','north','height'].map(k=>
    [k,Number.isFinite(input?.[k]) && Math.abs(input[k])<=100 ? input[k] : 0]));
}

// Same rectangle for the extent guide, download confirmation and server.
// Changing the focus must never change a network request or tile alignment.
export function coverage(models,factor) {
  const origin=sceneOrigin(models);
  let west=Infinity,north=Infinity,east=-Infinity,south=-Infinity;
  for (const {bounds:b,anchor} of models) {
    if (origin && !anchor) continue;
    const [x,,z]=placementOffset(anchor,origin);
    const r=(anchor?.rotation||0)*Math.PI/180, c=Math.abs(Math.cos(r)),s=Math.abs(Math.sin(r));
    const w=b[3]-b[0],d=b[5]-b[2];
    const dx=Math.max(1,(c*w+s*d)*factor)/2,dz=Math.max(1,(s*w+c*d)*factor)/2;
    west=Math.min(west,x-dx);
    east=Math.max(east,x+dx);
    north=Math.min(north,z-dz);
    south=Math.max(south,z+dz);
  }
  const clip=[west,north,east,south];
  const envelope=origin && [origin.east+west,origin.north-south,origin.east+east,origin.north-north];
  return {origin,clip,envelope};
}

const opacity=n=>Number.isFinite(n)?Math.min(1,Math.max(0,n)):1;
export function spotPercent(value) {
  return Number.isFinite(value)?Math.min(300,Math.max(25,Math.round(value))):100;
}
function flags(item) {
  return {visible:item.visible!==false,opacity:opacity(item.opacity)};
}

export function effectiveStyle(item,group) {
  return {visible:item.visible && group?.visible!==false,
    opacity:item.opacity*(group?.opacity??1)};
}

// A file without a grid position appears alone until it is located.
// Keep the layer manager's Visible filter in sync with the renderer.
export function sceneStyle(item,group,active) {
  const style=effectiveStyle(item,group);
  const aligned=active?.anchor ? !!item.anchor : item===active;
  return {visible:aligned && style.visible && style.opacity>0,opacity:style.opacity};
}

export function packWorkspace(state) {
  const {activeId,factor,groups,models}=state;
  return JSON.stringify({activeId,factor,groups,mapOffset:mapOffset(state.mapOffset),
    models:models.map(({id,groupId,visible,opacity,wholeSpot,spotSize})=>
      ({id,groupId,visible,opacity,wholeSpot,spotSize:spotPercent(spotSize)}))});
}

export function restoreWorkspace(library,snapshot) {
  const available=new Map(library.map(m=>[m.id,m]));
  const groups=new Map();
  const models=[];
  if (Array.isArray(snapshot?.groups)) {
    for (const g of snapshot.groups) {
      if (typeof g?.id!=='string'||!g.id||typeof g.name!=='string'||!g.name.trim()) continue;
      groups.set(g.id,{id:g.id,name:g.name.slice(0,80),...flags(g),collapsed:!!g.collapsed});
    }
  }
  if (Array.isArray(snapshot?.models)) {
    for (const item of snapshot.models) {
      const m=available.get(item?.id);
      if (!m) continue;
      available.delete(m.id);
      models.push({...m,...flags(item),wholeSpot:item.wholeSpot===true,spotSize:spotPercent(item.spotSize),
        groupId:groups.has(item.groupId)?item.groupId:''});
    }
  }
  const activeId=models.find(m=>m.id===snapshot?.activeId)?.id||models[0]?.id;
  const factor=[1,2,3,4].includes(snapshot?.factor)?snapshot.factor:models[0]?.factor||2;
  return {activeId,factor,models,groups:[...groups.values()],mapOffset:mapOffset(snapshot?.mapOffset)};
}

export function updateLayers(state,type,{id,...patch}) {
  const group=state.groups.find(g=>g.id===id);
  const item=state.models.find(m=>m.id===id);
  if (type==='createGroup') {
    state.groups.push({id:crypto.randomUUID(),name:patch.name,visible:true,opacity:1,collapsed:false});
  } else if (type==='removeGroup' && group) {
    state.groups=state.groups.filter(g=>g!==group);
    for (const m of state.models) if (m.groupId===id) m.groupId='';
  } else if (type==='updateGroup' && group) Object.assign(group,patch);
  else if (type==='updateModel' && item) Object.assign(item,patch);
  else if (type==='activate' && item) state.activeId=id;
  else if (type==='remove' && item)removeModels(state,[id]);
}

export function removeModels(state,ids) {
  const remove=new Set(ids);
  const remaining=state.models.filter(m=>!remove.has(m.id));
  if(remaining.length===state.models.length)return false;
  state.models=remaining;
  resolvePlacements(remaining);
  if(!remaining.some(m=>m.id===state.activeId)) {
    const groups=new Map(state.groups.map(g=>[g.id,g]));
    const visible=remaining.filter(m=>{
      const style=effectiveStyle(m,groups.get(m.groupId));
      return style.visible && style.opacity>0;
    });
    state.activeId=(visible.find(m=>m.anchor)||visible[0]||remaining.find(m=>m.anchor)||remaining[0])?.id;
  }
  return true;
}
