'use strict';
// Adapted from EchoBIM services/fragment-bridge/csdi-batch.cjs.
// CSDI publishes a per-sheet ZIP, not one object per request. Read its central
// directory and just the intersecting entries. Signed addresses never go to disk.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {createHash,randomUUID} = require('node:crypto');
const zlib = require('node:zlib');
const INDEX = 'https://portal.csdi.gov.hk/server/rest/services/common/landsd_rcd_1671677054006_62261/FeatureServer/0/query';
const MiB = 1024 * 1024;
const MAX_TILE = 32 * MiB;
// Keep batch bounds in sync with geodata/map_attachment.gd.
const MAX_COUNT = 32768;
const MAX_TOTAL = 12 * 1024 * MiB;
const LANES = 4;
const hash = buf => createHash('sha256').update(buf).digest('hex');
const clock = () => Date.now();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
class BatchError extends Error {}
function check(condition, message = 'Unexpected CSDI archive format') {
  if (!condition) throw new BatchError(message);
}
function atomic(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, bytes, {mode:0o600,flag:'wx'});
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, {force:true}); }
}
function decodeJSON(buf) {
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw new BatchError('Invalid map index'); }
}
async function pool(entries, work) {
  let pos = 0;
  await Promise.all(Array.from({length:Math.min(entries.length,LANES)}, async () => {
    while (pos < entries.length) await work(entries[pos++]);
  }));
}
function newStats() {
  return {stage:'Finding CSDI sheets',done:0,total:0,bytes:0,expected:0,hits:0,requests:0,received:0,retries:0,
    activeTiles:[],activeCount:0,lastTile:''};
}
class Transport {
  constructor(stats) {
    this.stats = stats;
    this.agent = new https.Agent({keepAlive:true, maxSockets:LANES, maxFreeSockets:LANES, timeout:60000});
    this.closed = false;
    this.pauseUntil=0;
  }
  close() { this.closed = true; this.agent.destroy(); }
  async read(url, range, limit, tag, onSize) {
    for (let retry=0; ; retry++) {
      check(!this.closed, 'Download stopped');
      while (clock()<this.pauseUntil && !this.closed) await delay(this.pauseUntil-clock());
      check(!this.closed,'Download stopped');
      try { return await this.request(url,range,limit,tag,onSize); }
      catch (err) {
        if (err instanceof BatchError) throw err;
        if (err.pause) {
          // A busy origin can refuse concurrent ranges. Pause the whole pool,
          // honour Retry-After and keep only two connections when resuming.
          this.agent.maxSockets=2;
          if (retry>=3 || err.pause>120000) throw new BatchError('CSDI HTTP '+err.status+'. Reconnect later to resume verified tiles.');
          this.pauseUntil=Math.max(this.pauseUntil,clock()+Math.max(err.pause,15000*2**retry));
          this.stats.pausedUntil=this.pauseUntil;
          this.stats.status=err.status;
        }
        if (retry>=3) throw new BatchError('CSDI transfer interrupted. Reconnect to resume verified tiles.');
        this.stats.retries++;
        await delay(750 * 2**retry);
      }
    }
  }
  request(url,range,limit,tag,onSize) {
    return new Promise((resolve,reject) => {
      const headers = {'User-Agent':'EchoBIM/1','Accept-Encoding':'identity'};
      if (range) headers.Range = 'bytes=' + range;
      if (tag && !tag.startsWith('W/')) headers['If-Match'] = tag;
      this.stats.requests++;
      // No redirects, custom headers, cookies, request bodies or signed URLs
      // from local files. Validate the destination again at the network boundary.
      const target=new URL(url);
      const approved=range
        ? target.origin==='https://download.map.gov.hk' && /^\/api\/3d-zip\/CESIUM\/[a-z0-9-]{3,32}\.zip$/i.test(target.pathname)
        : target.origin+target.pathname===INDEX;
      check(approved && !target.username && !target.password && !target.hash,'Invalid CSDI endpoint');
      const req = https.get(target,{agent:this.agent, headers, rejectUnauthorized:true}, res => {
        const fail = error => {reject(error);res.destroy();};
        const code = res.statusCode;
        if (code===429 || code===503 || (code===403 && res.headers['retry-after'])) {
          const retryAfter=res.headers['retry-after'];
          const ms=Number(retryAfter)*1000 || Date.parse(retryAfter)-clock();
          return fail(Object.assign(Error('CSDI busy'),{status:code,pause:ms>0?ms:15000}));
        }
        if (code >= 500 || code === 408) return fail(Error('Retry'));
        if (code !== (range ? 206 : 200))
          return fail(new BatchError(code===200?'CSDI does not support range requests on this resource':'CSDI HTTP '+code+'. Reconnect to refresh the index.'));
        const length=Number(res.headers['content-length']);
        if (length>limit) return fail(new BatchError('Oversized CSDI response'));
        const chunks=[];
        let size=0;
        res.on('data',chunk => {
          this.stats.received+=chunk.length;
          size+=chunk.length;
          if (size>limit) return fail(new BatchError('Oversized CSDI response'));
          chunks.push(chunk);
          onSize?.(size);
        });
        res.on('error',reject);
        res.on('aborted',()=>reject(Error('Interrupted')));
        res.on('end',()=>{
          if (Number.isFinite(length) && size!==length) return reject(Error('Interrupted'));
          resolve({buf:Buffer.concat(chunks),headers:res.headers});
        });
      });
      req.on('error',reject);
      req.setTimeout(45000,()=>req.destroy(Error('Timeout')));
    });
  }
}
function sheetUrl(sheet) {
  check(typeof sheet?.SHEETNO==='string' && /^[A-Z0-9-]{3,32}$/i.test(sheet.SHEETNO),'Invalid sheet');
  check(typeof sheet.Format_3D_Tiles==='string' && URL.canParse(sheet.Format_3D_Tiles),'Invalid map-sheet URL');
  const url = new URL(sheet.Format_3D_Tiles);
  check(url.origin==='https://download.map.gov.hk' && !url.username && !url.password &&
        url.pathname==='/api/3d-zip/CESIUM/'+sheet.SHEETNO+'.zip' && !url.hash,
        'Invalid CSDI download host or path');
  return url;
}
const U32_MAX = 0xffffffff;
function zip64Number(buf,offset) {
  const value=Number(buf.readBigUInt64LE(offset));
  check(Number.isSafeInteger(value),'ZIP64 offset or size exceeds safe integer range');
  return value;
}
// ZIP64 can extend the directory offset alone, even with < 65535 files.
// Use the suffix already fetched unless a long ZIP comment pushes a record out.
async function directoryLocation(sheet,tail) {
  const base=sheet.size-tail.length;
  let e=tail.length-22;
  while (e>=0 && (tail.readUInt32LE(e)!==0x06054b50 || e+22+tail.readUInt16LE(e+20)!==tail.length)) e--;
  check(e>=0,'Missing ZIP end record');
  check(tail.readUInt32LE(e+4)===0,'Unsupported multi-volume ZIP');
  const entries=tail.readUInt16LE(e+8), count=tail.readUInt16LE(e+10);
  const size=tail.readUInt32LE(e+12), start=tail.readUInt32LE(e+16);
  const end=base+e;
  const needs64=entries===65535 || count===65535 || size===U32_MAX || start===U32_MAX;
  if (!needs64 && !(e>=20 && tail.readUInt32LE(e-20)===0x07064b50)) {
    check(entries===count,'Unsupported multi-volume ZIP');
    return {count,size,start,end};
  }
  const read=(pos,len)=>pos>=base ? tail.subarray(pos-base,pos-base+len) : sheet.range(pos,pos+len);
  check(end>=76,'Truncated ZIP64 footer');
  const locator=await read(end-20,20);
  check(locator.readUInt32LE(0)===0x07064b50,'Missing ZIP64 locator');
  check(locator.readUInt32LE(4)===0 && locator.readUInt32LE(16)===1,'Unsupported multi-volume ZIP64');
  const pos=zip64Number(locator,8);
  check(pos<=end-76,'Invalid ZIP64 directory record position');
  const record=await read(pos,56);
  check(record.readUInt32LE(0)===0x06064b50 && zip64Number(record,4)===end-20-pos-12,'Invalid ZIP64 end record');
  const total=zip64Number(record,32);
  check(record.readUInt32LE(16)===0 && record.readUInt32LE(20)===0 && zip64Number(record,24)===total,'Unsupported multi-volume ZIP64');
  const length=zip64Number(record,40), offset=zip64Number(record,48);
  check((entries===65535 || entries===total) && (count===65535 || count===total) &&
        (size===U32_MAX || size===length) && (start===U32_MAX || start===offset),'Inconsistent ZIP64 directory');
  return {count:total,size:length,start:offset,end:pos};
}
// Central entries list only the fields whose legacy value is saturated, in
// specification order. In LandsD sheets the offset often follows UT and ux.
function extendEntry(row,extra,disk) {
  if (row.size!==U32_MAX && row.packed!==U32_MAX && row.start!==U32_MAX && disk!==65535) {
    check(disk===0,'Unsupported multi-volume ZIP');
    return;
  }
  for (let pos=0;pos+4<=extra.length;) {
    const id=extra.readUInt16LE(pos),len=extra.readUInt16LE(pos+2);
    pos+=4;
    const end=pos+len;
    check(end<=extra.length,'Truncated ZIP64 extra field');
    if (id!==1) { pos=end; continue; }
    for (const field of ['size','packed','start']) {
      if (row[field]!==U32_MAX) continue;
      check(pos+8<=end,'Truncated ZIP64 entry');
      row[field]=zip64Number(extra,pos);
      pos+=8;
    }
    if (disk===65535) {
      check(pos+4<=end,'Truncated ZIP64 disk number');
      disk=extra.readUInt32LE(pos);
    }
    check(disk===0,'Unsupported multi-volume ZIP64');
    return;
  }
  throw new BatchError('Missing ZIP64 entry information');
}
function directory(buf, count, boundary) {
  const index=new Map();
  let off=0;
  for (let j=0;j<count;j++) {
    check(off+46<=buf.length && buf.readUInt32LE(off)===0x02014b50,'Invalid ZIP directory header');
    const len=buf.readUInt16LE(off+28);
    const end=off+46+len;
    const extraEnd=end+buf.readUInt16LE(off+30);
    const nextEntry=extraEnd+buf.readUInt16LE(off+32);
    check(nextEntry<=buf.length && len>0 && len<=512,'Invalid ZIP directory entry length');
    const filename=buf.toString('utf8',off+46,end);
    const row={filename, flags:buf.readUInt16LE(off+8),method:buf.readUInt16LE(off+10),
      crc:buf.readUInt32LE(off+16), packed:buf.readUInt32LE(off+20), size:buf.readUInt32LE(off+24),
      start:buf.readUInt32LE(off+42)};
    extendEntry(row,buf.subarray(end,extraEnd),buf.readUInt16LE(off+34));
    check(!index.has(filename) && !filename.includes('..'),'Unexpected CSDI archive format: unsafe or duplicate ZIP entry');
    check(row.start<=boundary-30-len-row.packed,'ZIP entry outside archive');
    off=nextEntry;
    index.set(filename,row);
  }
  // The next header is a safe upper bound even for variable ZIP extra fields.
  let next=boundary;
  for (const row of [...index.values()].sort((a,b)=>b.start-a.start)) {
    check(row.start+30+Buffer.byteLength(row.filename)+row.packed<=next,'Overlapping ZIP entries');
    row.stop=next;
    next=row.start;
  }
  return index;
}
function unpack(bytes, row, base) {
  const p=row.start-base;
  check(p>=0 && p+30<=bytes.length && bytes.readUInt32LE(p)===0x04034b50 &&
        !(row.flags&1) && bytes.readUInt16LE(p+8)===row.method && row.size>0 && row.size<=MAX_TILE);
  const end=p+30+bytes.readUInt16LE(p+26);
  const start=end+bytes.readUInt16LE(p+28);
  check(bytes.toString('utf8',p+30,end)===row.filename && start+row.packed<=row.stop-base && row.stop-base<=bytes.length);
  const raw=bytes.subarray(start,start+row.packed);
  check(row.method===0 || row.method===8,'Unsupported ZIP compression');
  const data=row.method===0 ? raw : zlib.inflateRawSync(raw,{maxOutputLength:row.size});
  check(data.length===row.size && zlib.crc32(data)===row.crc,'CSDI tile checksum mismatch. Reconnect to retry.');
  return data;
}
function combine(rows) {
  const groups=[];
  for (const row of [...rows].sort((a,b)=>a.start-b.start)) {
    const last=groups.at(-1);
    if (last && row.start-last.stop<=512*1024 && row.stop-last.start<=12*MiB) {
      last.rows.push(row);
      last.stop=row.stop;
    } else groups.push({start:row.start,stop:row.stop,rows:[row]});
  }
  return groups;
}
class Sheet {
  constructor(meta,transport,dir) {
    this.url=sheetUrl(meta);
    this.linkTime=clock();
    this.name=meta.SHEETNO;
    this.revision=meta.REVISIONDATE;
    this.transport=transport;
    this.dir=dir;
  }
  async range(start,stop,onPosition) {
    // Keep a single 206 response within a signed 32-bit window. A few
    // large sheets straddle the 2 GiB offset inside one B3DM file.
    check(Number.isSafeInteger(start) && Number.isSafeInteger(stop) && start>=0 && start<stop &&
          stop<=this.size && stop-start<=MAX_TILE+65536,'Invalid CSDI archive range');
    const boundary=(Math.floor(start/2**31)+1)*2**31;
    if (start<boundary && stop>boundary) {
      const low=await this.range(start,boundary,onPosition);
      const high=await this.range(boundary,stop,onPosition);
      return Buffer.concat([low,high]);
    }
    // Sheet links issued by the index can expire during a full-area import.
    // Only renew through the same public catalogue and pin the ZIP version.
    if (this.renew && clock()-this.linkTime>240000) await this.renew();
    const original=this.url;
    const onSize=onPosition && (size=>onPosition(start+size));
    let response;
    try {
      response=await this.transport.read(original,start+'-'+(stop-1),stop-start,this.tag,onSize);
    } catch (e) {
      if (!this.renew || !/^CSDI HTTP (401|403)\b/.test(e.message)) throw e;
      if (original.href===this.url.href) await this.renew();
      if (original.href===this.url.href) throw e;
      response=await this.transport.read(this.url,start+'-'+(stop-1),stop-start,this.tag,onSize);
    }
    const {buf,headers}=response;
    check(headers['content-range']==='bytes '+start+'-'+(stop-1)+'/'+this.size &&
          (!this.tag || this.tag===headers.etag) && buf.length===stop-start,
          'CSDI archive changed or byte range was invalid. Reconnect to refresh.');
    return buf;
  }
  async open() {
    try {
      await this.openDirectory();
      // Publish a snapshot only after its central directory is available.
      atomic(path.join(this.folder,'sheet.json'),JSON.stringify({name:this.name}));
    }
    catch (e) {
      if (e instanceof BatchError) throw new BatchError(this.name+' · '+e.message);
      throw e;
    }
  }
  async openDirectory() {
    const {buf,headers}=await this.transport.read(this.url,'-65557',65557);
    const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers['content-range']);
    check(m && Number.isSafeInteger(Number(m[3])) && Number(m[3])===Number(m[2])+1 &&
          Number(m[1])+buf.length===Number(m[3]),'Invalid CSDI ZIP suffix response');
    this.size=Number(m[3]);
    this.tag=headers.etag;
    const {count,size,start,end}=await directoryLocation(this,buf);
    check(count>0 && count<=size/46 && size<=16*MiB && start<=end-size,'Invalid or oversized ZIP directory');
    this.folder=path.join(this.dir,hash(JSON.stringify([this.name,this.revision,this.tag,this.size])));
    fs.mkdirSync(this.folder,{recursive:true});
    check(fs.lstatSync(this.folder).isDirectory(),'Invalid sheet cache directory');
    // Always check the online ZIP footer. A matching archive version lets
    // us skip transferring the (often much larger) central directory again.
    const file=path.join(this.folder,'directory.bin');
    const versioned=this.tag && !this.tag.startsWith('W/');
    const meta=fs.lstatSync(file,{throwIfNoEntry:false});
    if (versioned && meta?.isFile() && meta.size===size+32) {
      const cached=fs.readFileSync(file);
      const body=cached.subarray(32);
      if (hash(body)===cached.toString('hex',0,32)) {
        this.index=directory(body,count,start);
        return;
      }
    }
    const body=await this.range(start,start+size);
    this.index=directory(body,count,start);
    atomic(file,Buffer.concat([Buffer.from(hash(body),'hex'),body]));
  }
  get(key) {
    const row=this.index.get(key);
    check(row && row.stop-row.start<=MAX_TILE+65536 && row.size<=MAX_TILE && row.size>0,'Missing or oversized tile in '+this.name);
    return row;
  }
  file(row) { return path.join(this.folder,hash(row.filename+'|'+row.crc)+'.tile'); }
  async cached(row) {
    const file=this.file(row);
    try {
      const info=fs.lstatSync(file);
      if(info.isFile() && info.size===row.size) {
        const b=fs.readFileSync(file);
        if (zlib.crc32(b)===row.crc) return b;
      }
    } catch (err) { if (err.code!=='ENOENT') throw err; }
    // The Web cache owns its copies. Never write to a mounted native cache.
    const reusable=await this.lookup?.(row);
    if (reusable) {
      atomic(file,reusable);
      return reusable;
    }
    return null;
  }
  async json(key) {
    const row=this.get(key);
    check(row.size<=12*MiB);
    let bytes=await this.cached(row);
    if (!bytes) {
      bytes=unpack(await this.range(row.start,row.stop),row,row.start);
      atomic(this.file(row),bytes);
    }
    return decodeJSON(bytes);
  }
}
const identity=[1,0,0,0,1,0,0,0,1,0,0,0];
const add=(a,b)=>a.map((v,i)=>v+b[i]);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const mul=(t,v)=>[0,1,2].map(i=>t[i]*v[0]+t[3+i]*v[1]+t[6+i]*v[2]);
const xyz=(t,i=9)=>t.slice(i,i+3);
function compose(a,b) {
  return [...mul(a,xyz(b,0)),...mul(a,xyz(b,3)),...mul(a,xyz(b,6)),...add(xyz(a),mul(a,xyz(b)))];
}
const finite=(v,n)=>Array.isArray(v) && v.length===n && v.every(Number.isFinite);
function transform(a) {
  if (a===undefined) return identity;
  check(finite(a,16) && a[3]===0 && a[7]===0 && a[11]===0 && a[15]===1,'Invalid tile transform');
  return [...xyz(a,0),...xyz(a,4),...xyz(a,8),...xyz(a,12)];
}
function relative(settings,world) {
  // Subtract the ECEF anchor in double precision before changing axes.
  return compose(settings.frame,[...world.slice(0,9),...sub(xyz(world),settings.origin)]);
}
// Some native sheets use spheres throughout the index. Project the centre
// through the complete tile transform and bound the X/Z stretch, ignoring Y.
function sphereBounds(rect,sphere,t) {
  check(finite(sphere,4) && sphere[3]>=0,'Invalid CSDI bounding sphere');
  const [cx,cy,cz]=add(xyz(t),mul(t,xyz(sphere,0)));
  const xx=t[0]**2+t[3]**2+t[6]**2, zz=t[2]**2+t[5]**2+t[8]**2;
  const xz=t[0]*t[2]+t[3]*t[5]+t[6]*t[8];
  const rr=sphere[3]**2*(xx+zz+Math.hypot(xx-zz,2*xz))/2;
  if (Math.max(rect[0]-cx,0,cx-rect[0]-rect[2])**2+
      Math.max(rect[1]-cz,0,cz-rect[1]-rect[3])**2>rr) return null;
  // Lengths of the transform's rows bound the image of the sphere under
  // anisotropic scaling and shear. These are scene metres, before GLB axes
  // and RTC_CENTER, which are already included in 3D Tiles bounding volumes.
  const rx=sphere[3]*Math.sqrt(xx), ry=sphere[3]*Math.hypot(t[1],t[4],t[7]), rz=sphere[3]*Math.sqrt(zz);
  return [cx-rx,cy-ry,cz-rz,cx+rx,cy+ry,cz+rz];
}
function boxBounds(rect,box,t) {
  check(finite(box,12),'Unsupported tile bounds');
  const p=add(xyz(t),mul(t,xyz(box,0)));
  const axes=[3,6,9].map(i=>mul(t,xyz(box,i)));
  const radius=(x,z)=>axes.reduce((v,a)=>v+Math.abs(a[0]*x+a[2]*z),0);
  const rx=radius(1,0),rz=radius(0,1);
  if (p[0]+rx<rect[0] || p[0]-rx>rect[0]+rect[2] ||
      p[2]+rz<rect[1] || p[2]-rz>rect[1]+rect[3]) return null;
  // Separating axes of the projected box and envelope. A tall ECEF
  // box may project to a hexagon and only its AABB touch the site.
  const dx=p[0]-rect[0]-rect[2]/2, dz=p[2]-rect[1]-rect[3]/2;
  if (!axes.every(([x,,z])=>Math.abs(z*dx-x*dz)<=radius(-z,x)+
      (Math.abs(z)*rect[2]+Math.abs(x)*rect[3])/2+1e-6)) return null;
  const ry=Math.abs(axes[0][1])+Math.abs(axes[1][1])+Math.abs(axes[2][1]);
  return [p[0]-rx,p[1]-ry,p[2]-rz,p[0]+rx,p[1]+ry,p[2]+rz];
}
function readRTC(bytes) {
  check(bytes.length>=28 && bytes.length===bytes.readUInt32LE(8),'Invalid 3D tile size');
  const magic=bytes.toString('ascii',0,4);
  let off=0, rtc;
  if (magic==='b3dm') {
    const length=bytes.readUInt32LE(12);
    off=28+length+bytes.readUInt32LE(16)+bytes.readUInt32LE(20)+bytes.readUInt32LE(24);
    check(off+20<=bytes.length && bytes.readUInt32LE(4)===1,'Invalid B3DM');
    if (length) {
      rtc=decodeJSON(bytes.subarray(28,28+length)).RTC_CENTER;
      if (rtc!==undefined) check(finite(rtc,3));
    }
  }
  check(bytes.toString('ascii',off,off+4)==='glTF' && bytes.readUInt32LE(off+4)===2,'Unsupported 3D tile payload');
  return rtc;
}
function place(rtc,t,up='Y') {
  if (rtc) t=[...t.slice(0,9),...add(xyz(t),mul(t,rtc))];
  // TJH sheet meshes are already Z-up in tile space. The normal glTF
  // Y-to-Z rotation would turn each map sheet about its own ECEF origin.
  if (up==='Z') return t;
  if (up==='X') return [...xyz(t,6),...xyz(t,3),...xyz(t,0).map(v=>-v),...xyz(t)];
  check(up==='Y','Unsupported glTF up axis');
  return [...xyz(t,0),...xyz(t,6),...xyz(t,3).map(v=>-v),...xyz(t)];
}
async function plan(config,sheets,stats) {
  const parts=[], tiles=[];
  stats.missing??=new Set();
  stats.found??=new Set();
  let bytes=0;
  function visit(s,node,parent,prefix,depth,up) {
    check(depth<40 && node && node.boundingVolume && (!node.children || Array.isArray(node.children)));
    const world=compose(parent,transform(node.transform));
    const local=relative(s.echo ? config.ellipsoid : config,world);
    const {sphere,box}=node.boundingVolume;
    const bounds=sphere!==undefined ? sphereBounds(config.rect,sphere,local) : boxBounds(config.rect,box,local);
    if (!bounds) return;
    check(finite(bounds,6),'Invalid projected tile bounds');
    if (node.children?.length) {
      for (const c of node.children) visit(s,c,world,prefix,depth+1,up);
      if (node.refine!=='ADD') return;
    }
    const uri=node.content?.uri || node.content?.url;
    if (!uri) return;
    check(typeof uri==='string' && /^(?:\.\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(uri) &&
      !uri.includes('..'),'Unsupported or unsafe local tile reference');
    const name=prefix+uri.replace(/^\.\//,'');
    if (name.endsWith('.json')) {
      check(parts.length<256 && depth<8,'Site spans too many sub-indexes. Reduce the area.');
      parts.push({s,name,world,depth,up});
    } else {
      check(/\.(b3dm|glb)$/i.test(name),'Unsupported CSDI content');
      const row=s.get(name);
      if (!row) { stats.missing.add(name); return; }
      if (s.partial) stats.partial=true;
      stats.found.add(name);
      bytes+=row.size;
      if (bytes>MAX_TOTAL || tiles.length>=MAX_COUNT) throw new RangeError('Site exceeds EchoBIM attachment capacity. Reduce the area.');
      tiles.push({s,row,local,up,bounds});
    }
  }
  await pool(sheets,async s=>{
    await s.open();
    const root=await s.json('tileset.json');
    if (!root) return;
    s.echo=root.asset?.extras?.echoBIM===true;
    s.partial=s.echo && root.asset.extras.partial;
    visit(s,root.root,identity,'',0,root.asset?.gltfUpAxis);
  });
  let visited=0;
  while(visited<parts.length) {
    const pending=parts.slice(visited);
    await pool(pending,async ({s,name,world,depth,up})=>{
      const doc=await s.json(name);
      if (!doc) { stats.missing.add(name); visited++; return; }
      stats.found.add(name);
      visit(s,doc.root,world,name.slice(0,name.lastIndexOf('/')+1),depth+1,doc.asset?.gltfUpAxis??up);
      stats.stage='Reading CSDI indexes · '+(++visited)+' / '+parts.length;
    });
  }
  if (!config.offline) check(tiles.length>0,'No 3D tiles intersect the selected area.');
  return tiles.sort((a,b)=>a.s.name.localeCompare(b.s.name)||a.row.start-b.row.start);
}
// Only display validated ZIP entry names, never a signed URL or cache path.
function tileName(sheet,row) {
  const name=row.filename;
  return name.startsWith(sheet.name+'/') || name.startsWith(sheet.name+'-') ? name : sheet.name+'/'+name;
}
function accept(t,b,file,stats,hit) {
  const name=t.s ? tileName(t.s,t.row) : t.name;
  t.result={name,file,sha256:hash(b),bytes:b.length,rtc:readRTC(b),local:t.local,up:t.up,bounds:t.bounds};
  stats.bytes+=b.length;
  stats.done++;
  if (hit) stats.hits++;
}
async function download(tiles,stats,refresh=false) {
  stats.stage=refresh?'Preparing download':'Checking cache';
  stats.total=tiles.length;
  stats.expected=tiles.reduce((v,t)=>v+t.row.size,0);
  const missing=new Map(), groups=[];
  let checked=0;
  for (const t of tiles) {
    if (++checked%32===0) await new Promise(resolve=>setImmediate(resolve));
    const {s,row}=t;
    const b=refresh ? null : await s.cached(row);
    if (b) accept(t,b,s.file(row),stats,true);
    else {
      if (!missing.has(s)) missing.set(s,new Map());
      const map=missing.get(s);
      if (!map.has(row)) map.set(row,[]);
      map.get(row).push(t);
    }
  }
  for (const [s,map] of missing) {
    for (const g of combine(map.keys())) groups.push({...g,s,map});
  }
  stats.batches=groups.length;
  stats.stage=groups.length?'Downloading tiles':'Cache';
  // Each HTTP request can contain several files. Track the entry at the
  // current byte offset in each lane, including after a retry or 2 GiB split.
  const active=new Map();
  function updateActiveTiles() {
    stats.activeTiles=[];
    stats.activeCount=0;
    for (const [g,index] of active) {
      stats.activeTiles.push(tileName(g.s,g.rows[index]));
      stats.activeCount+=g.rows.length-index;
    }
  }
  await pool(groups,async g=>{
    active.set(g,0);
    updateActiveTiles();
    if (!stats.lastTile && active.size===1) stats.report?.();
    try {
      const bytes=await g.s.range(g.start,g.stop,position=>{
        let index=active.get(g);
        if (index===undefined) return;
        if (position<g.rows[index].start) index=0;
        while (index+1<g.rows.length && position>=g.rows[index].stop) index++;
        if (index!==active.get(g)) {
          active.set(g,index);
          updateActiveTiles();
        }
      });
      for (const row of g.rows) {
        const b=unpack(bytes,row,g.start);
        const file=g.s.file(row);
        for (const t of g.map.get(row)) accept(t,b,file,stats,false);
        atomic(file,b);
        stats.lastTile=tileName(g.s,row);
      }
    } finally {
      active.delete(g);
      updateActiveTiles();
    }
  });
  return tiles.map(t=>t.result);
}
async function remote(settings,cache,stats) {
  check(settings.offline===false,'CSDI access is disabled in offline mode');
  const bounds=String(settings.envelope).split(',').map(Number);
  check(finite(bounds,4) && bounds.every(n=>n>=780000 && n<=890000),'Invalid download envelope');
  check(typeof zlib.crc32==='function','Tile-based import requires Node 22 or later');
  const net=new Transport(stats);
  try {
    const q=new URLSearchParams({f:'json',where:'1=1',geometry:bounds.join(','),
      geometryType:'esriGeometryEnvelope',inSR:'2326',spatialRel:'esriSpatialRelIntersects',
      outFields:'SHEETNO,REVISIONDATE,Format_3D_Tiles',returnGeometry:'false'});
    const catalogue=async()=>decodeJSON((await net.read(INDEX+'?'+q,null,4*MiB)).buf);
    const data=await catalogue();
    check(Array.isArray(data.features) && !data.exceededTransferLimit,'CSDI sheet query failed or incomplete');
    check(data.features.length>0,'No CSDI sheets in the project area');
    check(data.features.length<=64,'Too many CSDI sheets. Reduce the site area.');
    const sheets=data.features.map(f=>new Sheet(f.attributes,net,cache));
    if (!settings.refresh) for (const s of sheets) s.lookup=settings.lookup;
    let renewal;
    async function refresh() {
      const next=await catalogue();
      for(const s of sheets) {
        const row=next.features?.find(f=>f.attributes?.SHEETNO===s.name)?.attributes;
        check(row && row.REVISIONDATE===s.revision,'CSDI sheet version changed. Reconnect to refresh.');
        s.url=sheetUrl(row);
        s.linkTime=clock();
      }
      stats.renewals=(stats.renewals || 0)+1;
    }
    for(const s of sheets) s.renew=()=>renewal ||= refresh().finally(()=>{renewal=null;});
    stats.sheets=sheets.map(s=>s.name);
    stats.stage='Reading CSDI archives';
    const tiles=await plan(settings,sheets,stats);
    stats.planMs=clock()-stats.start;
    return await download(tiles,stats,settings.refresh===true);
  } finally {net.close();}
}
module.exports={BatchError,readRTC,tileName,remote,newStats,plan,place,atomic,hash,directoryLocation,directory,unpack,MAX_TILE,check,decodeJSON};
