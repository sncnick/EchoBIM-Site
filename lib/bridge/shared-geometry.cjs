// One pool per open geometry.bin. The shared-local-v1 block is little-endian
// Float32 positions, unit Float32 normals and wound UInt32 triangle indices.
const fs = require('node:fs');
const crypto = require('node:crypto');
const THREE = require('three');

function encode(mesh, reverse) {
  const n = mesh.positions.length;
  const vertexCount = n / 3;
  const count = mesh.indices.length;
  if (!Number.isInteger(vertexCount) || count % 3 || mesh.normals?.length !== n)
    throw Error('Invalid triangle mesh buffers');

  // One allocation and one write per new block. Do not mutate FRAGS buffers,
  // which may also be used by another placement with the opposite winding.
  const bytes = Buffer.allocUnsafe(8 * n + 4 * count);
  const positions = new Float32Array(bytes.buffer, bytes.byteOffset, n);
  const normals = new Float32Array(bytes.buffer, bytes.byteOffset + n * 4, n);
  const indices = new Uint32Array(bytes.buffer, bytes.byteOffset + n * 8, count);
  positions.set(mesh.positions);
  const bounds = new THREE.Box3();
  const p = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) {
    p.fromArray(positions, i);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))
      throw Error('Non-finite geometry coordinates');
    bounds.expandByPoint(p);
    p.fromArray(mesh.normals, i);
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))
      throw Error('Non-finite geometry normals');
    p.normalize().toArray(normals, i);
  }
  for (let i = 0; i < count; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i+1], c = mesh.indices[i+2];
    if ((a >>> 0) !== a || (b >>> 0) !== b || (c >>> 0) !== c ||
        a >= vertexCount || b >= vertexCount || c >= vertexCount) throw Error('Invalid vertex index');
    indices[i] = a;
    indices[i+1] = reverse ? c : b;
    indices[i+2] = reverse ? b : c;
  }
  return {bytes, bounds};
}

function digest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

// Hashes narrow the search only. Compare the actual bytes already written,
// without retaining a second copy of every mesh in the JS heap.
function equalsAt(fd, scratch, bytes, offset) {
  for (let i = 0; i < bytes.length;) {
    const length = Math.min(scratch.length, bytes.length - i);
    const n = fs.readSync(fd, scratch, 0, length, offset + i);
    if (!n) throw Error('Incomplete geometry block');
    if (scratch.compare(bytes, i, i + n, 0, n)) return false;
    i += n;
  }
  return true;
}

module.exports = function geometryPool(fd, hash = digest) {
  const scratch = Buffer.allocUnsafe(64 * 1024);
  const byContent = new Map();
  const byRepresentation = new WeakMap();
  let size = 0, byteLength = 0;
  return {
    get size() { return size; },
    get byteLength() { return byteLength; },
    intern(mesh, reverse) {
      // FRAGS reuses immutable typed arrays for repeated placements. A single
      // representation may contain several submeshes, so ID alone is unsafe.
      const {representationId, positions, normals, indices} = mesh;
      let cached = byRepresentation.get(positions);
      const side = reverse ? 'reversed' : 'forward';
      if (cached && cached.id === representationId && cached.normals === normals && cached.indices === indices) {
        if (cached[side]) return cached[side];
      } else {
        cached = {id: representationId, normals, indices};
        byRepresentation.set(positions, cached);
      }

      const {bytes, bounds} = encode(mesh, reverse);
      const key = [side, positions.length, indices.length, hash(bytes)].join(':');
      const head = byContent.get(key);
      for (let hit = head; hit; hit = hit.next) {
        if (equalsAt(fd, scratch, bytes, hit.offset)) return cached[side] = hit;
      }
      const block = {offset:byteLength, vertices:positions.length / 3, indices:indices.length, bounds, next:head};
      for (let i = 0; i < bytes.length;) {
        const n = fs.writeSync(fd, bytes, i, bytes.length - i, byteLength + i);
        if (!n) throw Error('Cannot write geometry block');
        i += n;
      }
      byteLength += bytes.length;
      size++;
      byContent.set(key, block);
      return cached[side] = block;
    }
  };
};
