'use strict';

// The Fragments importer omits ObjectPlacement and the geometric context.
// Read them from the open STEP model before the converter disposes web-ifc.
// Output is the frame in the *exported IFC world*, before IfcMapConversion.
// origin is XYZ in metres. angle is degrees CCW from IFC +X to local +X.
// Optional trueNorth is the clockwise bearing of true north from IFC +Y.
const path=require('node:path');
const {createHash}=require('node:crypto');
const IFC=require('web-ifc');
const {FragmentsIfcUtils}=require('@thatopen/fragments');
const degrees=180/Math.PI;
const numbers=items=>items?.map(v=>v?.value??v) || [];

function projectUnits(project,read,api,id) {
  const units=read(project.UnitsInContext)?.Units;
  if(!units?.length || units.length>256)return null;
  const lengths=units.map(read).filter(u=>u?.UnitType?.value==='LENGTHUNIT');
  if(lengths.length!==1)return null;
  return FragmentsIfcUtils.getLengthUnitFactor(api,id,lengths[0],0);
}

function north(project,read) {
  let result;
  for(const ref of project.RepresentationContexts||[]) {
    const context=read(ref);
    if(context?.CoordinateSpaceDimension?.value!==3 || !context.TrueNorth)continue;
    const [x,y,z=0]=numbers(read(context.TrueNorth)?.DirectionRatios);
    if(![x,y,z].every(Number.isFinite) || z!==0 || !Math.hypot(x,y))return;
    const angle=Math.atan2(x,y)*degrees;
    if(result!==undefined && Math.abs(result-angle)>1e-7)return;
    result=angle;
  }
  return result;
}

// Compose explicitly in project units. A malformed, tilted or cyclic chain
// cannot define a single horizontal rotation, so do not publish an estimate.
function placement(item,read,unit) {
  let ref=item?.ObjectPlacement,x=0,y=0,z=0,angle=0;
  const seen=new Set();
  if(!ref)return null;
  while(ref) {
    if(seen.size>=64 || seen.has(ref.value))return null;
    seen.add(ref.value);
    const local=read(ref);
    if(local?.type!==IFC.IFCLOCALPLACEMENT)return null;
    const axes=read(local.RelativePlacement);
    if(axes?.type!==IFC.IFCAXIS2PLACEMENT3D)return null;
    const xyz=numbers(read(axes.Location)?.Coordinates);
    if(xyz.length!==3 || !xyz.every(Number.isFinite))return null;
    if(axes.Axis) {
      const up=numbers(read(axes.Axis)?.DirectionRatios);
      if(up.length!==3 || !up.every(Number.isFinite) || !(up[2]>0) ||
        Math.hypot(up[0],up[1])>1e-9*up[2])return null;
    }
    const [a,b]=axes.RefDirection ? numbers(read(axes.RefDirection)?.DirectionRatios) : [1,0];
    if(![a,b].every(Number.isFinite) || !Math.hypot(a,b))return null;
    const yaw=Math.atan2(b,a),c=Math.cos(yaw),s=Math.sin(yaw);
    [x,y,z]=[xyz[0]+c*x-s*y,xyz[1]+s*x+c*y,xyz[2]+z];
    angle+=yaw;
    ref=local.PlacementRelTo;
  }
  const origin=[x*unit,y*unit,z*unit];
  if(!origin.every(Number.isFinite))return null;
  return {origin,angle:Math.atan2(Math.sin(angle),Math.cos(angle))*degrees};
}

// Only identify a Project Base Point by an explicit marker. Neither a
// Survey Point nor an ordinary IfcSite or IfcBuilding is a Revit base point.
function explicitBase(api,id) {
  let found;
  const name=/^(?:revit[ _-]*)?(?:project[ _-]*base[ _-]*point|(?:專案|項目|项目)基[準准]?[點点])$/i;
  for(const type of [IFC.IFCANNOTATION,IFC.IFCREFERENT,IFC.IFCPROXY,IFC.IFCBUILDINGELEMENTPROXY]) {
    const ids=api.GetLineIDsWithType(id,type);
    // Check the full list in bounded batches, even on proxy-heavy models.
    const count=ids.size();
    for(let start=0;start<count;start+=256) {
      const keys=Array.from({length:Math.min(256,count-start)},(_,i)=>ids.get(start+i));
      for(const item of api.GetLines(id,keys)) {
        if(![item?.Name,item?.ObjectType].some(field=>name.test(field?.value?.trim())))continue;
        if(found)return null;
        found=item;
      }
    }
  }
  return found;
}

function authorFrame(api,id=0) {
  try {
    const read=ref=>ref?.value ? api.GetLine(id,ref.value) : null;
    const only=type=>{
      const ids=api.GetLineIDsWithType(id,type);
      return ids.size()===1 ? api.GetLine(id,ids.get(0)) : null;
    };
    const project=only(IFC.IFCPROJECT);
    if(!project)return null;
    const unit=projectUnits(project,read,api,id);
    if(!Number.isFinite(unit) || unit<=0)return null;
    for(const [kind,type] of [['base',null],['building',IFC.IFCBUILDING],['site',IFC.IFCSITE]]) {
      const frame=placement(type ? only(type) : explicitBase(api,id),read,unit);
      if(!frame)continue;
      const trueNorth=north(project,read);
      if(Number.isFinite(trueNorth))frame.trueNorth=trueNorth;
      return {kind,...frame};
    }
  } catch {
    // Optional provenance must never prevent importing usable geometry.
  }
  return null;
}

// Cache hits can supply the original IFC again without rerunning conversion.
async function readAuthorFrame(bytes) {
  if(!bytes?.length)return null;
  const api=new IFC.IfcAPI();
  try {
    api.SetWasmPath(path.dirname(require.resolve('web-ifc/web-ifc-node.wasm'))+path.sep,true);
    await api.Init();
    api.SetLogLevel(IFC.LogLevel.LOG_LEVEL_OFF);
    const id=api.OpenModel(bytes);
    return id>=0 ? authorFrame(api,id) : null;
  } catch {return null}
  finally {api.Dispose()}
}

// Each isolated conversion worker handles a single file. In the pinned
// importer, getUnitsFactor receives the open API during geometry/attribute
// processing. Observe it once and leave the returned units untouched.
const unitHash='e0807c24769a07cadff14756c1e7fcac14e1a3fad10c2e6bed19a0eb962e988d';
async function captureAuthorFrame(FRAGS,convert,bytes,importer) {
  const utils=FRAGS.FragmentsIfcUtils,original=utils?.getUnitsFactor;
  const supported=FRAGS.FRAGMENTS_VERSION==='3.6.2' && typeof original==='function' &&
    Object.getOwnPropertyDescriptor(utils,'getUnitsFactor')?.writable &&
    createHash('sha256').update(Function.prototype.toString.call(original).replaceAll('\r\n','\n')).digest('hex')===unitHash;
  let frame,restore;
  if(supported)utils.getUnitsFactor=function(api,id) {
    const unit=original.call(this,api,id);
    if(frame===undefined) {
      frame=authorFrame(api,id);
      // Add the optional frame to the model metadata at serialization time.
      // Re-editing a finished Frag with EditUtils can change its relations.
      // Only the builder for this conversion is wrapped and only when using
      // the pinned importer. Attributes and geometry pass through unchanged.
      if(frame && importer) {
        const builder=importer.builder;
        const write=builder.createString;
        restore=()=>{builder.createString=write};
        builder.createString=function(value,...rest) {
          if(typeof value==='string' && value.startsWith('{"schema":')) {
            let meta;
            try {meta=JSON.parse(value)}catch{}
            if(Array.isArray(meta?.names) && Array.isArray(meta.descriptions) &&
              meta.generator==='@thatopen/fragments' && meta.version===FRAGS.FRAGMENTS_VERSION &&
              meta.importSettings?.sourceCounts) {
              value=JSON.stringify({...meta,echoBim:{version:1,frame}});
              restore();
            }
          }
          return write.call(this,value,...rest);
        };
      }
    }
    return unit;
  };
  let raw;
  try { raw=await convert(); }
  finally {
    if(supported)utils.getUnitsFactor=original;
    restore?.();
  }
  if(frame===undefined)frame=await readAuthorFrame(bytes);
  return {raw,frame};
}

module.exports={readAuthorFrame,captureAuthorFrame};
