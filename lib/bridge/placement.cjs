'use strict';
const THREE = require('three');
const {valid:hk} = require('../grid.cjs');
const prefix = {MILLI:.001, CENTI:.01, DECI:.1, KILO:1000, MICRO:.000001};

// Coordination matrices transform the world into the Fragments working frame.
// Keep survey offsets in doubles. The browser only renders local metre offsets.
function worldFromModel(model) {
  const c = model.getCoordinates();
  if (c.length !== 9 || !c.every(Number.isFinite)) throw Error('Invalid model coordinates.');
  const x = new THREE.Vector3().fromArray(c,3);
  const y = new THREE.Vector3().fromArray(c,6);
  const matrix = new THREE.Matrix4().makeBasis(x,y,new THREE.Vector3().crossVectors(x,y))
    .setPosition(c[0],c[1],c[2]);
  if (Math.abs(matrix.determinant()) < 1e-9) throw Error('Singular model coordinates.');
  return matrix.invert();
}

function metres(unit) {
  const u = String(unit || 'METRE').toUpperCase();
  if (/^(M|MET(RE|ER)S?)$/.test(u)) return 1;
  if (/^(MM|MILLIMET(RE|ER)S?)$/.test(u)) return .001;
  if (/^(CM|CENTIMET(RE|ER)S?)$/.test(u)) return .01;
  if (/^(FT|FOOT|FEET)$/.test(u)) return .3048;
  if (/^(IN|INCH|INCHES)$/.test(u)) return .0254;
  return NaN;
}
function projectUnit(model) {
  const id = model.getItemsOfCategories([/^IFCPROJECT$/]).IFCPROJECT?.[0];
  if (id == null) return null;
  const [project] = model.getItemsData([id], {relations:{
    UnitsInContext:{attributes:true,relations:true}, Units:{attributes:true,relations:false}
  }});
  const length = project?.UnitsInContext?.[0]?.Units?.find(u=>u.UnitType?.value==='LENGTHUNIT');
  if (!length) return null;
  return length.Prefix?.value ? prefix[length.Prefix.value] : metres(length.Name?.value);
}

// Some draft exports label a WGS84 datum as the projected CRS, leave all
// survey offsets at zero, and put grid metres into the IFC placement itself.
// Only offer a candidate for this conflict. A real projected CRS, translation
// or map rotation needs survey input. The world matrix already includes the
// site's own local rotation and the source length conversion.
function draftGrid(crs,code,m) {
  const wgs = code ? ['6326','4326','4979'].includes(code) :
    /^WGS\s*84$/i.test(crs?.name || crs?.geodeticDatum || '');
  return wgs && !crs?.mapProjection && !crs?.mapZone && m &&
    Number(m.eastings)===0 && Number(m.northings)===0 &&
    Number(m.orthogonalHeight ?? 0)===0 &&
    Math.abs(Number(m.xAxisAbscissa ?? 1)-1)<1e-10 &&
    Math.abs(Number(m.xAxisOrdinate ?? 0))<1e-10;
}

// Convert the IFC world origin into HK grid metres. Geometry from web-ifc has
// already been converted to metres, so a millimetre IFC with Scale=.001 must
// not shrink by another factor of 1000. No EPSG mismatch is silently accepted.
function placement(model) {
  const transform = worldFromModel(model);
  const origin = new THREE.Vector3().setFromMatrixPosition(transform);
  transform.setPosition(0,0,0);
  let east=origin.x,north=-origin.z,height=origin.y,rotation=0,factor=1,method='HK1980 coordinates';
  const metadata=model.getMetadata();
  const crs = metadata?.crs;
  const revit=Array.isArray(metadata?.names) && metadata.names.some(s=>typeof s==='string' && /\bRevit\b/i.test(s));
  const m = crs?.mapConversion;
  const name = String(crs?.name || '').trim();
  const code = name.match(/EPSG.*?([0-9]{4,6})\b/i)?.[1] || name.match(/^(\d{4,6})$/)?.[1];
  // Project descriptions are free text. A reference to HK in a description
  // must never override the CRS name supplied by the surveyor.
  const declared = /^(unknown|undefined)?$/i.test(name) ? crs?.geodeticDatum : name;
  let valid = code ? code==='2326' :
    !declared || /HK\s?(?:19)?80\b|Hong Kong\s*(?:19)?80\b/i.test(declared);
  const suggest = !valid && draftGrid(crs,code,m) && hk(east,north);
  if (valid && m) {
    const a = Number(m.xAxisAbscissa ?? 1);
    const b = Number(m.xAxisOrdinate ?? 0);
    const scale = Number(m.scale ?? 1);
    const angle = Math.atan2(b,a);
    const unit = metres(crs.mapUnit);
    const sourceUnit = projectUnit(model);
    let k = scale * unit / (sourceUnit || unit);
    // Older exports sometimes omit IFC units or use unity despite outputting
    // metres. Preserve physical dimensions instead of treating mm as metres.
    if (!sourceUnit && (scale === .001 || scale === .01)) k=1;
    if (scale===1 && sourceUnit && sourceUnit!==unit) k=1;
    if (Math.hypot(a,b)<1e-12 || !Number.isFinite(k) || k<=0 || !Number.isFinite(angle)) valid=false;
    else {
      east=Number(m.eastings)*unit+k*(Math.cos(angle)*origin.x + Math.sin(angle)*origin.z);
      north=Number(m.northings)*unit+k*(Math.sin(angle)*origin.x - Math.cos(angle)*origin.z);
      height=Number(m.orthogonalHeight ?? 0)*unit+k*origin.y;
      rotation=THREE.MathUtils.radToDeg(angle);
      method='IFC map conversion';
      factor=k;
      transform.scale(new THREE.Vector3(k,k,k));
    }
  }
  return {transform,sourceAt(center) {
    // center is already scaled, while origin is in the exported IFC frame.
    // Undo just the scale. Axis conversion in the viewer is X, Z, -Y.
    return {xyz:[origin.x+center.x/factor,-origin.z-center.z/factor,origin.y+center.y/factor],
      factor,rotation,crs:name.slice(0,80),revit};
  },suggestionAt(center) {
    if (!suggest) return null;
    const e=east+center.x, n=north-center.z, h=height+center.y;
    if (!hk(e,n) || !Number.isFinite(h)) return null;
    return {east:e,north:n,height:h,rotation:0,method:'Unconfirmed HK1980 coordinates',
      sourceCrs:code ? 'EPSG:'+code : 'WGS84'};
  },anchorAt(center) {
    if (!valid) return null;
    const offset=center.clone().applyAxisAngle(new THREE.Vector3(0,1,0),THREE.MathUtils.degToRad(rotation));
    const e=east+offset.x, n=north-offset.z, h=height+offset.y;
    return hk(e,n) && Number.isFinite(h) ? {east:e,north:n,height:h,rotation,method} : null;
  }};
}
module.exports = {placement};
