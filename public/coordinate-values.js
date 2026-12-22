// All three readouts describe the same point as Coordinates → Edit. A
// survey-to-map scale has already been undone in the converter's xyz.
const radians=Math.PI/180;
export function degrees(a) {
  const turns=a%360;
  return turns>180?turns-360:turns<=-180?turns+360:turns;
}

export function coordinateValues(item,manual) {
  const src=item.coordinates;
  const frame=src?.frame;
  const grid=item.anchor;
  const raw=src?.xyz;
  let xyz=raw,kind='export',angle=0;
  if(manual) {
    ({xyz,angle}=manual);
    kind='manual';
  } else if(frame && raw) {
    const [x,y,z]=raw.map((v,i)=>v-frame.origin[i]);
    const c=Math.cos(frame.angle*radians),s=Math.sin(frame.angle*radians);
    xyz=[c*x+s*y,-s*x+c*y,z];
    kind=frame.kind;
    angle=frame.angle;
  } else if(!raw) {
    // Earlier direct-grid caches preserve the original export, even after
    // local placement changes. An unverified draft is never promoted to HK.
    const a=item.original?.method==='HK1980 coordinates'?item.original:item.suggestedAnchor;
    if(a)xyz=[a.east,a.north,a.height];
  }
  const current=grid?.rotation;
  const initial=item.original?.rotation ?? src?.rotation ?? 0;
  return {kind,xyz,angle,grid,
    orientation:grid?degrees(current+angle):null,
    delta:grid?degrees(current-initial):null,
    trueNorth:frame?.trueNorth,
    preview:!!item.provisional};
}
