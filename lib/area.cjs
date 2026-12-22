'use strict';
const {valid} = require('./grid.cjs');

// Anchor = centre of the unrotated footprint, elevation at its lowest point.
// Scene +X east, -Z north. Expand the rotated envelope, not the model vertices.
function area(bounds, location, factor) {
  const {east, north, height, rotation} = location ?? {};
  if (!valid(east,north) || !Number.isFinite(height) || Math.abs(height)>10000 ||
      !Number.isFinite(rotation) || Math.abs(rotation)>360)
    throw Error('Enter HK1980 coordinates inside Hong Kong, elevation in mPD and an angle within ±360°.');
  if (![1,2,3,4].includes(factor)) throw Error('Choose a coverage of 1× to 4×.');
  const r=rotation*Math.PI/180, c=Math.abs(Math.cos(r)), s=Math.abs(Math.sin(r));
  const w=bounds[3]-bounds[0], d=bounds[5]-bounds[2];
  const x=Math.max(1,(c*w+s*d)*factor)/2, z=Math.max(1,(s*w+c*d)*factor)/2;
  if (!(x*z<=25000000)) throw Error('Area exceeds 100 km². Choose a smaller extent or check the model units.');
  return {anchor:{east,north,height,rotation}, envelope:[east-x,north-z,east+x,north+z],clip:[-x,-z,x,z]};
}
module.exports={area};
