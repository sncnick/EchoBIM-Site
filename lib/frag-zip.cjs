'use strict';
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const {pipeline}=require('node:stream/promises');
const {crc32}=require('node:zlib');

const U32=0xffffffff, U16=0xffff;
const key=name=>name.toUpperCase().normalize('NFD');

// All entries live at the root. Keep names distinct on case-insensitive and
// normalization-insensitive filesystems, reserving space for the suffix.
function archiveName(input,used) {
  let stem=String(input).toWellFormed().normalize('NFC').split(/[\\/]/).pop()
    .replace(/\.(ifc|frag)$/i,'')
    .replace(/[<>:"|?*\p{Cc}\p{Bidi_Control}]/gu,'_')
    .replace(/\.{2,}/g,'.').replace(/^[.\s]+|[.\s]+$/g,'') || 'Model';
  if (/^(con(in\$|out\$)?|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(stem))
    stem='_'+stem;
  function candidate(i) {
    const suffix=i===1?'.frag':' ('+i+').frag';
    let remaining=255-suffix.length, name='';
    for(const ch of stem) {
      remaining-=Buffer.byteLength(ch.normalize('NFD'));
      if(remaining<0)break;
      name+=ch;
    }
    return name+suffix;
  }
  let name=candidate(1);
  const base=key(name);
  let i=used.get(base)||1;
  while(used.has(key(name)))name=candidate(++i);
  used.set(base,i);
  used.set(key(name),1);
  return Buffer.from(name);
}

function extra(values) {
  if(!values.length)return Buffer.alloc(0);
  const buf=Buffer.alloc(4+8*values.length);
  buf.writeUInt16LE(1,0);
  buf.writeUInt16LE(buf.length-4,2);
  values.forEach((value,i)=>buf.writeBigUInt64LE(BigInt(value),4+8*i));
  return buf;
}

function header(row,central) {
  const {name,offset,size,mtime}=row;
  const fields=size>=U32?[size,size]:[];
  if(central && offset>=U32)fields.push(offset);
  const extensions=extra(fields);
  const buf=Buffer.alloc(central?46:30), p=central?6:4;
  buf.writeUInt32LE(central?0x02014b50:0x04034b50);
  if(central) {
    buf.writeUInt16LE((3<<8)|45,4);
    buf.writeUInt32LE(0o100644*65536,38);
    buf.writeUInt32LE(Math.min(offset,U32),42);
  }
  buf.writeUInt16LE(fields.length?45:20,p);
  buf.writeUInt16LE(0x800,p+2); // UTF-8, stored without further compression
  const year=Math.min(2107,Math.max(1980,mtime.getUTCFullYear()));
  buf.writeUInt16LE((mtime.getUTCHours()<<11)|(mtime.getUTCMinutes()<<5)|(mtime.getUTCSeconds()>>1),p+6);
  buf.writeUInt16LE(((year-1980)<<9)|((mtime.getUTCMonth()+1)<<5)|mtime.getUTCDate(),p+8);
  buf.writeUInt32LE(Math.min(size,U32),p+14);
  buf.writeUInt32LE(Math.min(size,U32),p+18);
  buf.writeUInt16LE(name.length,p+22);
  buf.writeUInt16LE(extensions.length,p+24);
  return Buffer.concat([buf,name,extensions]);
}

// Only saturated fields in the central directory get ZIP64 extra data.
// Precompute lengths so the browser can report progress even beyond 4 GiB.
function zipLayout(files) {
  const used=new Map();
  let start=0,size=0;
  const rows=files.map(file=>{
    const name=archiveName(file.name,used);
    const row={...file,name,offset:start};
    row.local=header(row,false);
    row.central=header(row,true);
    start+=row.local.length+row.size;
    size+=row.central.length;
    return row;
  });
  const count=rows.length;
  const wide=count>=U16 || size>=U32 || start>=U32;
  const footer=Buffer.alloc(wide?98:22);
  const length=start+size+footer.length;
  if(!Number.isSafeInteger(length))throw Error('Archive is too large.');
  if(wide) {
    footer.writeUInt32LE(0x06064b50);
    footer.writeBigUInt64LE(44n,4);
    footer.writeUInt16LE((3<<8)|45,12);
    footer.writeUInt16LE(45,14);
    footer.writeBigUInt64LE(BigInt(count),24);
    footer.writeBigUInt64LE(BigInt(count),32);
    footer.writeBigUInt64LE(BigInt(size),40);
    footer.writeBigUInt64LE(BigInt(start),48);
    footer.writeUInt32LE(0x07064b50,56);
    footer.writeBigUInt64LE(BigInt(start+size),64);
    footer.writeUInt32LE(1,72);
  }
  const end=footer.subarray(-22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Math.min(count,U16),8);
  end.writeUInt16LE(Math.min(count,U16),10);
  end.writeUInt32LE(Math.min(size,U32),12);
  end.writeUInt32LE(Math.min(start,U32),16);
  return {rows,footer,length};
}

async function* blocks(fd,size,signal,scratch) {
  let pos=0;
  while(pos<size) {
    signal.throwIfAborted();
    const buf=scratch || Buffer.allocUnsafe(Math.min(size-pos,256*1024));
    const {bytesRead}=await fd.read(buf,0,Math.min(size-pos,buf.length),pos);
    if(!bytesRead)throw Error('Incomplete Frag file. Retry the export.');
    pos+=bytesRead;
    yield buf.subarray(0,bytesRead);
  }
}

async function* archive({rows,footer},signal) {
  const scratch=Buffer.allocUnsafe(256*1024);
  for(const row of rows) {
    signal.throwIfAborted();
    const fd=await fs.open(row.file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const stat=await fd.stat();
      if(!stat.isFile() || stat.size!==row.size || stat.ino!==row.ino || stat.dev!==row.dev ||
          stat.mtimeMs!==row.mtimeMs)throw Error('Frag file changed. Retry the export.');
      // Stored entries with inline CRCs also work in sequential ZIP readers.
      // Scan a single file at a time, then stream it from the same descriptor.
      let crc=0;
      for await(const chunk of blocks(fd,row.size,signal,scratch))crc=crc32(chunk,crc);
      row.local.writeUInt32LE(crc,14);
      row.central.writeUInt32LE(crc,16);
      yield row.local;
      for await(const chunk of blocks(fd,row.size,signal))yield chunk;
      if((await fd.stat()).mtimeMs!==stat.mtimeMs)throw Error('Frag file changed. Retry the export.');
    } finally { await fd.close(); }
  }
  for(const row of rows)yield row.central;
  yield footer;
}

async function sendFragZip(res,entries) {
  if(!entries.length)throw Error('Select models to download.');
  const files=[];
  for(const {name,file} of entries) {
    if(res.destroyed)throw Error('Download cancelled.');
    const stat=await fs.lstat(file);
    const {size,mtime,mtimeMs,ino,dev}=stat;
    if(!stat.isFile() || !Number.isSafeInteger(size) || size<=0)
      throw Error('Cached Frag unavailable. Reimport the model.');
    await fs.access(file,constants.R_OK);
    files.push({name,file,size,mtime,mtimeMs,ino,dev});
  }
  const plan=zipLayout(files);
  res.writeHead(200,{
    'Content-Type':'application/zip',
    'Content-Disposition':'attachment; filename="EchoBIM-Fragments.zip"',
    'Content-Length':plan.length,
    'Cache-Control':'no-store'
  });
  await pipeline(({signal})=>archive(plan,signal),res);
}
module.exports={sendFragZip,zipLayout};
