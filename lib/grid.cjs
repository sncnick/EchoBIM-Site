'use strict';
// EchoBIM HK1980 projection and WGS84 frame, ported from geodata/site.gd.
// Retain doubles through ECEF subtraction. Grid metres map to east/up/south.
const { sin, cos, atan2, sqrt, tan, hypot } = Math;
const RAD = Math.PI / 180, A = 6378388, E2 = 593 / 297 ** 2;
function ecef(lon, lat, h = 0) {
  const p = lat * RAD, l = lon * RAD, e = 0.0066943799901413165;
  const n = 6378137 / sqrt(1 - e * sin(p) ** 2);
  return [(n+h)*cos(p)*cos(l),(n+h)*cos(p)*sin(l),(n*(1-e)+h)*sin(p)];
}

function meridian(p) {
  const e = E2;
  return A*((1-e/4-3*e*e/64-5*e**3/256)*p -
    (3*e/8+3*e*e/32+45*e**3/1024)*sin(2*p) +
    (15*e*e/256+45*e**3/1024)*sin(4*p) - 35*e**3/3072*sin(6*p));
}

function hkGrid(lon, lat) {
  const v = ecef(lon,lat), k = RAD / 3600;
  const x = (v[0]+162.619)/.999998905754, y = (v[1]+276.959)/.999998905754, z = (v[2]+161.764)/.999998905754;
  const xx = x-k*(1.158828*y-2.243648*z);
  const yy = y-k*(-1.158828*x-.067753*z);
  const zz = z-k*(2.243648*x+.067753*y);
  const d = hypot(xx,yy);
  let p = atan2(zz,d*(1-E2));
  for (let i=0; i<5; i++) p = atan2(zz+E2*A*sin(p)/sqrt(1-E2*sin(p)**2),d);
  const a=(atan2(yy,xx)-114.178555555556*RAD)*cos(p);
  const t=tan(p)**2, e=E2/(1-E2), c=e*cos(p)**2, n=A/sqrt(1-E2*sin(p)**2);
  return [
    836694.05+n*(a+(1-t+c)*a**3/6+(5-18*t+t*t+72*c-58*e)*a**5/120),
    819069.8+meridian(p)-meridian(22.3121333333333*RAD)+
      n*tan(p)*(a*a/2+(5-t+9*c+4*c*c)*a**4/24+(61-58*t+t*t+600*c-330*e)*a**6/720)
  ];
}

function unproject(east,north) {
  let lon = 114.17855556, lat = 22.31213333;
  for (let i=0; i<6; i++) {
    const xy=hkGrid(lon,lat);
    lon+=(east-xy[0])/103000;
    lat+=(north-xy[1])/110750;
  }
  return [lon,lat];
}
function valid(east,north) {
  if (![east,north].every(Number.isFinite) || east<790000 || east>880000 || north<790000 || north>860000) return false;
  const [lon,lat]=unproject(east,north);
  return lon>=113.76 && lon<=114.51 && lat>=22.13 && lat<=22.58;
}

// LandsD mesh sheets encode mPD in the elevation channel. EchoBIM exports
// encode the already corrected mesh in a WGS84 ellipsoidal frame. Apply the
// height-model approximation only to the latter to avoid a second shift.
// https://www.geodetic.gov.hk/common/data/pdf/ControlPointsofHKHeightModelv1.0.pdf
function ellipsoidDelta(lon,lat) {
  return -2.7155 + 4.3115*(lon-114.18) - 2.3407*(lat-22.33);
}
function gridFrame({east,north,height=0}, ellipsoidal = false) {
  if (!valid(east,north) || !Number.isFinite(height)) throw new Error('Enter a valid Hong Kong 1980 grid anchor and elevation.');
  const [lon,lat]=unproject(east,north);
  const [e,n]=hkGrid(lon,lat+.0001);
  const convergence=atan2(east-e,n-north);
  const p=lat*RAD, l=lon*RAD, c=cos(convergence), s=sin(convergence);
  const x=[-sin(l),cos(l),0], y=[cos(p)*cos(l),cos(p)*sin(l),sin(p)], z=[sin(p)*cos(l),sin(p)*sin(l),-cos(p)];
  const frame=[0,1,2].flatMap(i=>[c*x[i]+s*z[i],y[i],-s*x[i]+c*z[i]]).concat([0,0,0]);
  return {origin:ecef(lon,lat,height+(ellipsoidal ? ellipsoidDelta(lon,lat) : 0)),frame,lon,lat,convergence};
}
module.exports={hkGrid,unproject,valid,gridFrame,ellipsoidDelta,ecef};
