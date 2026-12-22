'use strict';
const fs=require('node:fs');
const path=require('node:path');
const zlib=require('node:zlib');
const {gridFrame}=require('./grid.cjs');
const {BatchError,readRTC,tileName,remote,newStats,plan,place,atomic,hash,directoryLocation,directory,unpack,MAX_TILE,check,decodeJSON}=require('./csdi-batch.cjs');

// Keep metadata only, never decoded geometry, map bodies or scene transforms.
// A replacement, same-length edit or changed ZIP entry invalidates the entry.
// The rendered placement and bounds are recomputed for every new scene.
const warm=new Map();
// Linux tmpfs can give multiple writes in one clock tick identical metadata.
// Don't promote a file to the fast path until a read outside that tick has
// actually verified its bytes. Comparing the age only on the next hit could
// miss a same-tick edit made before the first load returned.
function stamp(info) {
  if(!info?.isFile() || info.ctimeMs>=BigInt(Date.now()-25))return '';
  return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join('/');
}
function metadata(file,limit=MAX_TILE) {
  const info=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if(!info) return null;
  check(info.isFile() && info.size>0 && info.size<=limit && fs.realpathSync(file)===file,'Invalid or linked map file');
  return {size:Number(info.size),stamp:stamp(info)};
}
function safeSize(file,limit=MAX_TILE) {
  return metadata(file,limit)?.size||0;
}
class Folder {
  constructor(folder) { this.folder=folder; this.name=path.basename(folder); }
  async open() {}
  get(filename) {
    const file=path.join(this.folder,filename);
    check(file.startsWith(this.folder+path.sep),'Invalid map path');
    const info=metadata(file);
    if(info) return {filename,file,...info,start:0};
  }
  read(row) { return fs.readFileSync(row.file); }
  async json(name) {
    const row=this.get(name);
    return row && decodeJSON(this.read(row));
  }
}
class Archive extends Folder {
  async range(start,end) {
    check(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end<=this.size&&end>start&&end-start<=MAX_TILE+65536,'Invalid ZIP range');
    const buf=Buffer.alloc(end-start);
    const fd=fs.openSync(this.folder,'r');
    try { check(fs.readSync(fd,buf,0,buf.length,start)===buf.length,'Incomplete ZIP'); }
    finally { fs.closeSync(fd); }
    return buf;
  }
  async open() {
    const stat=metadata(this.folder,Number.MAX_SAFE_INTEGER);
    this.size=stat.size;
    this.stamp=stat.stamp;
    const tail=await this.range(Math.max(0,this.size-65557),this.size);
    const {start,size,count,end}=await directoryLocation(this,tail);
    check(count>0 && count<=size/46 && size<=16*1024*1024 && start<=end-size,'Invalid ZIP index');
    this.index=directory(await this.range(start,start+size),count,start);
    this.prefix='';
    if(!this.index.has('tileset.json')) {
      const root=[...this.index.keys()].find(k=>/^[\w-]+\/tileset\.json$/.test(k));
      check(root,'No tileset.json in ZIP');
      this.prefix=root.slice(0,-12);
    }
  }
  get(key) {
    const row=this.index.get(this.prefix+key);
    if(row) check(row.size>0 && row.size<=MAX_TILE,'Invalid ZIP tile size');
    return row;
  }
  async read(row) { return unpack(await this.range(row.start,row.stop),row,row.start); }
  async json(key) { const row=this.get(key); return row && decodeJSON(await this.read(row)); }
}
// EchoBIM caches contain the ZIP directory and just the requested tile bodies.
// Reuse them read-only, even if the archive has never been fully downloaded.
class Cached extends Folder {
  async open() {
    const metadata=path.join(this.folder,'sheet.json');
    if(safeSize(metadata,1024)) {
      const {name}=decodeJSON(fs.readFileSync(metadata));
      check(/^[A-Z0-9-]{3,32}$/i.test(name),'Invalid map sheet');
      this.name=name;
      this.named=true;
    }
    const file=path.join(this.folder,'directory.bin');
    check(safeSize(file),'Missing cached map index');
    const bytes=fs.readFileSync(file), body=bytes.subarray(32);
    check(hash(body)===bytes.toString('hex',0,32),'Damaged cached map index');
    let n=0;
    for(let pos=0;pos<body.length;n++) {
      check(pos+46<=body.length);
      pos+=46+body.readUInt16LE(pos+28)+body.readUInt16LE(pos+30)+body.readUInt16LE(pos+32);
    }
    this.index=directory(body,n,Number.MAX_SAFE_INTEGER);
  }
  get(key) {
    const row=this.index.get(key);
    if(!row) return;
    const file=path.join(this.folder,hash(key+'|'+row.crc)+'.tile');
    const info=metadata(file);
    if(row.size>0 && info?.size===row.size) return {...row,file,stamp:info.stamp};
  }
  read(row) {
    try {
      const data=super.read(row);
      if(data.length===row.size && zlib.crc32(data)===row.crc) return data;
    } catch (e) {
      if(e.code!=='ENOENT') throw e;
    }
    return null;
  }
  async json(name) {
    const row=this.get(name);
    const data=row && this.read(row);
    return data ? decodeJSON(data) : null;
  }
}

function discover(dir,depth=0) {
  if(!dir || !fs.existsSync(dir)) return [];
  check(fs.lstatSync(dir).isDirectory(),'Use a directory for local tiles or the EchoBIM cache');
  dir=fs.realpathSync(dir);
  if(fs.existsSync(path.join(dir,'tileset.json'))) return [new Folder(dir)];
  if(fs.existsSync(path.join(dir,'directory.bin'))) return [new Cached(dir)];
  const sheets=[];
  for(const child of fs.readdirSync(dir,{withFileTypes:true})) {
    if(child.name.startsWith('.')) continue;
    const file=path.join(dir,child.name);
    if(child.isFile() && /\.zip$/i.test(child.name)) sheets.push(new Archive(file));
    if(child.isDirectory() && depth<2) sheets.push(...discover(file,depth+1));
  }
  return sheets;
}

// Look up content by the exact ZIP path and its CRC. A mismatched size or
// damaged cache is a miss. Do not use a stale revision of the same tile.
function reuseNative(dir) {
  let folders=[];
  try { folders=discover(dir).filter(s=>s instanceof Cached).map(s=>s.folder); }
  catch { /* A missing or unreadable optional cache should not stop a download. */ }
  return row=>{
    const key=hash(row.filename+'|'+row.crc)+'.tile';
    for(const folder of folders) {
      try {
        const file=path.join(folder,key);
        if(safeSize(file)!==row.size) continue;
        const data=fs.readFileSync(file);
        if(data.length===row.size && zlib.crc32(data)===row.crc) return data;
      } catch { /* A read-only native cache may still be populating. */ }
    }
    return null;
  };
}

// An offline ZIP may already hold the public tile. A filename alone is not
// enough to identify its release. Only reuse matching archive contents.
async function localLookup(localDir,nativeCacheDir) {
  const sources=[],cached=reuseNative(nativeCacheDir);
  for(const source of discover(localDir)) {
    try { await source.open(); sources.push(source); }
    catch { /* An unrelated damaged ZIP need not block public downloads. */ }
  }
  return async row=>{
    const body=cached(row);
    if(body)return body;
    for(const source of sources) {
      try {
        const sourceRow=source.get(row.filename);
        if(sourceRow?.size!==row.size || (sourceRow.crc!=null && sourceRow.crc!==row.crc))continue;
        const data=await source.read(sourceRow);
        if(data?.length===row.size && zlib.crc32(data)===row.crc)return data;
      } catch { /* Missing or corrupt optional entries are cache misses. */ }
    }
    return null;
  };
}

function glb(data) {
  let off=0;
  if(data.toString('ascii',0,4)==='b3dm') off=28+[12,16,20,24].reduce((n,i)=>n+data.readUInt32LE(i),0);
  const length=data.readUInt32LE(off+8), jsonLength=data.readUInt32LE(off+12);
  check(off+length<=data.length && jsonLength+20<=length && data.toString('ascii',off+16,off+20)==='JSON','Invalid map GLB');
  const doc=decodeJSON(data.subarray(off+20,off+20+jsonLength));
  check(!doc.buffers?.some(b=>b.uri!==undefined) && !doc.images?.some(i=>i.uri!==undefined),'External GLB resources are disabled');
  // Some older LandsD sheets mark Basis textures as plain glTF images.
  let changed=false;
  for(const t of doc.textures||[]) {
    if(doc.images?.[t.source]?.mimeType!=='image/ktx2') continue;
    (t.extensions??={}).KHR_texture_basisu={source:t.source};
    delete t.source;
    for(const k of ['extensionsUsed','extensionsRequired']) {
      if(!(doc[k]??=[]).includes('KHR_texture_basisu')) doc[k].push('KHR_texture_basisu');
    }
    changed=true;
  }
  if(!changed) return data.subarray(off,off+length);
  const header=Buffer.from(data.subarray(off,off+20)), text=Buffer.from(JSON.stringify(doc));
  const padded=Buffer.alloc((text.length+3)&~3,32);
  text.copy(padded);
  header.writeUInt32LE(length-jsonLength+padded.length,8);
  header.writeUInt32LE(padded.length,12);
  return Buffer.concat([header,padded,data.subarray(off+20+jsonLength,off+length)]);
}
function remember(key,entry) {
  warm.delete(key);
  if(warm.size>=8192) warm.delete(warm.keys().next().value);
  warm.set(key,entry);
}
async function materialize(t,dest) {
  // Remote responses were just fetched or checked by the range reader.
  // Only local sources can skip verification on a stat-matched repeat.
  const row=t.row;
  const key=t.s && (row.file || t.s.folder+'\0'+row.filename);
  const sourceStamp=t.s && (row.stamp || t.s.stamp);
  const version=sourceStamp && sourceStamp+'|'+(row.crc??'');
  const previous=key && warm.get(key);
  if(previous && version && previous.dest===dest && previous.version===version) {
    const info=fs.lstatSync(previous.file,{bigint:true,throwIfNoEntry:false});
    if(previous.output && stamp(info)===previous.output) {
      remember(key,previous);
      return {...previous,hit:true};
    }
    warm.delete(key);
  }
  const data=t.s ? await t.s.read(row) : fs.readFileSync(t.file);
  if(!data) return null;
  const rtc=t.s ? readRTC(data) : t.rtc;
  const digest=t.sha256||hash(data);
  const file=path.join(dest,digest+'.glb');
  const bin=glb(data);
  const length=bin.length;
  let info=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
  const hit=!!(info?.isFile() && Number(info.size)===length && fs.readFileSync(file).equals(bin));
  if(!hit) {
    atomic(file,bin);
    info=fs.lstatSync(file,{bigint:true});
  }
  const entry={dest,version,file,rtc,digest,length,output:stamp(info)};
  if(key && version && entry.output) remember(key,entry);
  return {...entry,hit};
}
function matrix(t) {
  check(t.every(Number.isFinite),'Invalid map matrix');
  return [...t.slice(0,3),0,...t.slice(3,6),0,...t.slice(6,9),0,...t.slice(9),1];
}
async function loadTiles({cacheDir,localDir,nativeCacheDir,anchor,envelope,mode='offline',refresh=false,onProgress=()=>{}}) {
  check(mode==='download'||mode==='offline','Unknown map source');
  check(Array.isArray(envelope)&&envelope.length===4&&envelope.every(Number.isFinite),'Invalid map envelope');
  const [west,south,east,north]=envelope;
  check(east>west&&north>south&&west>=780000&&south>=780000&&east<=890000&&north<=870000,'Invalid HK1980 map area');
  const config={...gridFrame(anchor),ellipsoid:gridFrame(anchor,true),envelope:envelope.join(','),offline:mode==='offline',refresh,
    rect:[west-anchor.east,anchor.north-north,east-west,north-south]};
  const stats={...newStats(),start:Date.now()};
  const dest=path.resolve(cacheDir,'glb'), snapshots=path.resolve(cacheDir,'sheets');
  fs.mkdirSync(cacheDir,{recursive:true});
  check(fs.lstatSync(cacheDir).isDirectory(),'Invalid map cache directory');
  for(const file of [dest,snapshots]) {
    fs.mkdirSync(file,{recursive:true});
    check(fs.lstatSync(file).isDirectory(),'Invalid map cache subdirectory');
  }
  let pending=[], source='none', pendingBytes=0;
  if(!config.offline) {
    source='csdi';
    if(!refresh) config.lookup=await localLookup(localDir,nativeCacheDir);
    const report=()=>onProgress({
      stage:stats.stage, progress:stats.total?0.1+0.65*stats.done/stats.total:0.05,
      done:stats.done,total:stats.total,bytes:stats.received,
      name:stats.activeTiles[0]||stats.lastTile,activeTiles:[...stats.activeTiles]
    });
    stats.report=report;
    report();
    const timer=setInterval(report,200);
    try { pending=await remote(config,snapshots,stats); } finally { clearInterval(timer); }
  } else {
    onProgress({stage:'Reading local map indexes',progress:0.05});
    const named=new Set();
    for(const [dir,kind] of [[localDir,'local'],[snapshots,'cache'],[nativeCacheDir,'cache']]) {
      let sheets;
      try { sheets=discover(dir); }
      catch (error) {
        if(!nativeCacheDir || dir!==nativeCacheDir) throw error;
        stats.partial=true;
        continue;
      }
      if(dir===nativeCacheDir && nativeCacheDir) sheets=sheets.filter(s=>s instanceof Cached);
      if(dir===snapshots) {
        // A revised public sheet supersedes earlier snapshots. Keep older
        // versions on disk to avoid racing ongoing reads and downloads.
        const latest=new Map();
        for(const s of sheets) {
          if(!(s instanceof Cached)) continue;
          const meta=path.join(s.folder,'sheet.json');
          try {
            if(!safeSize(meta,1024)) continue;
            const {name}=decodeJSON(fs.readFileSync(meta));
            const time=fs.statSync(meta).mtimeMs;
            if(!latest.has(name) || latest.get(name).time<time) latest.set(name,{s,time});
          } catch { stats.partial=true; }
        }
        sheets=[...latest.values()].map(v=>v.s);
      }
      if(!sheets.length) continue;
      let group=[];
      if(kind==='cache') {
        // A stale index in a single optional sheet must not make other
        // local maps disappear, nor trigger an implicit network fallback.
        for(const sheet of sheets) {
          try { group.push(...await plan(config,[sheet],stats)); }
          catch (error) {
            if(!(error instanceof BatchError) && !error.code) throw error;
            stats.partial=true;
          }
        }
      } else group=await plan(config,sheets,stats);
      for(const tile of group) {
        const key=tile.row.filename;
        // Native sheet names include the sheet number. Prefer the first
        // available copy, even if an older revision is mounted as well.
        if(tile.s instanceof Cached && named.has(key)) continue;
        if(key.includes('/')) named.add(key);
        tile.origin=dir===nativeCacheDir?'desktop':kind;
        pendingBytes+=tile.row.size;
        check(pendingBytes<=12*1024**3 && pending.length<32768,'Reduce the map area.');
        pending.push(tile);
      }
    }
  }
  let missing=[...(stats.missing||[])].filter(name=>!stats.found.has(name)).length;
  const tiles=[], seen=new Set(), origins=new Set();
  let bytes=0, done=0, hits=0;
  for(const t of pending) {
    const entry=await materialize(t,dest);
    if(!entry) { missing++; done++; continue; }
    const {digest,file,length,rtc,hit}=entry;
    const transform=place(rtc,t.local,t.up);
    const id=digest+':'+transform.join(',');
    done++;
    if(seen.has(id)) continue;
    seen.add(id);
    // Report only the indexes that actually contributed geometry. A CSDI
    // query can reuse existing tile bodies, so this describes the lookup.
    origins.add(t.origin||'csdi');
    if(source==='none') source=t.origin==='desktop'?'cache':t.origin;
    if(hit) hits++;
    const name=t.name||(t.s.named?tileName(t.s,t.row):t.row.filename);
    bytes+=length;
    tiles.push({file,name,matrix:matrix(transform),bytes:length,bounds:t.bounds});
    if(done%8===0||done===pending.length) {
      const ratio=done/pending.length;
      onProgress({stage:'Preparing local tiles',progress:config.offline ? .1+.89*ratio:.75+.24*ratio,done,total:pending.length,bytes,name});
      await new Promise(resolve=>setImmediate(resolve));
    }
  }
  onProgress({stage:tiles.length?'Tiles ready':'No local tiles in range',progress:1,done:tiles.length,total:tiles.length,bytes});
  return {tiles,bytes,source,origins:[...origins],cached:tiles.length>0&&hits===tiles.length,partial:!!stats.partial||missing>0,missing,credit:'© HKSAR Government · Lands Department · CSDI Portal · portal.csdi.gov.hk'};
}
module.exports={loadTiles};
