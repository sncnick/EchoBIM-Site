// IFC conversion runs in a dedicated Node process. Only replace the known
// Fragments 3.6.2 method for the duration of that job, never on disk.
const {createHash} = require('node:crypto');
const {Triangle, Vector3} = require('three');
// Also fail closed for a patched or repackaged build with the same version.
const methodHash = '9be83539d1a7c1307931236a1c1dbb127af9c350cd009684e5654453e83c5e27';

function root(parent, id) {
  while (parent[id] !== id) {
    parent[id] = parent[parent[id]];
    id = parent[id];
  }
  return id;
}

function groupFaces(shell, settings, category, utils, original) {
  const {profiles, points} = shell;
  const size = profiles.size;
  // Leave small shells and unusual input to Fragments itself.
  if (size < 96) return original.call(utils, shell, settings, category);
  const threshold = category && settings.categoryFaceThresholds?.has(category)
    ? settings.categoryFaceThresholds.get(category) : settings.faceThreshold;
  const owners = new Map();
  const edges = new Array(size);
  const normals = new Array(size);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < size; ++i) {
    const p = profiles.get(i);
    if (!p || p.length < 3) return original.call(utils, shell, settings, category);
    const normal = normals[i] = new Vector3();
    for (let j = 2; j < p.length; ++j) {
      a.fromArray(points[p[j-2]]);
      b.fromArray(points[p[j-1]]);
      c.fromArray(points[p[j]]);
      Triangle.getNormal(a,b,c,normal);
      if (normal.x || normal.y || normal.z) break;
    }
    // Preserve even the decimal key collisions and insertion order of 3.6.2.
    const neighbours = edges[i] = [];
    for (let j = 0; j < p.length; ++j) {
      const u = p[j], v = p[(j+1) % p.length];
      const key = Math.min(u,v) + utils.makeDecimal(Math.max(u,v));
      let list = owners.get(key);
      if (!list) owners.set(key, list = []);
      list.push(i);
      neighbours.push(list);
    }
  }

  // The upstream algorithm rewrites every matching face ID after each soft
  // edge. Link the old ID to the current one instead. Choosing the current
  // ID as root and retaining gaps in numbering are essential for binary parity.
  const parent = new Int32Array(size);
  const ids = new Int32Array(size).fill(-1);
  let next = 0;
  function allocate() {
    parent[next] = next;
    return next++;
  }
  for (let i = 0; i < size; ++i) {
    if (ids[i] < 0) ids[i] = allocate();
    const face = root(parent, ids[i]);
    for (const list of edges[i]) {
      for (const j of list) {
        if (j === i) continue;
        const hard = Math.abs(normals[i].dot(normals[j])) < threshold;
        if (ids[j] < 0) ids[j] = hard ? allocate() : face;
        else if (!hard) parent[root(parent, ids[j])] = face;
      }
    }
  }
  for (const id of ids) shell.profilesFaceIds.push(root(parent, id));
}

module.exports = async function processIfc(FRAGS, importer, args) {
  const utils = FRAGS.GeomsFbUtils;
  const original = utils?.computeShellFaceIds;
  if (FRAGS.FRAGMENTS_VERSION !== '3.6.2' || typeof original !== 'function' ||
      typeof utils.makeDecimal !== 'function' ||
      !Object.getOwnPropertyDescriptor(utils, 'computeShellFaceIds')?.writable ||
      createHash('sha256').update(Function.prototype.toString.call(original).replaceAll('\r\n','\n')).digest('hex') !== methodHash) {
    return importer.process(args);
  }
  utils.computeShellFaceIds = function(shell, settings, category) {
    return groupFaces(shell, settings, category, this, original);
  };
  try {
    return await importer.process(args);
  } finally {
    utils.computeShellFaceIds = original;
  }
};
