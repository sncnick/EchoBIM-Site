'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {sendFragZip}=require('./frag-zip.cjs');

function error(message,status=400) {
  return Object.assign(new Error(message),{status});
}

async function selection(req) {
  const chunks=[];
  let bytes=0;
  for await(const chunk of req) {
    bytes+=chunk.length;
    if(bytes>1024*1024)throw error('Selection too large.',413);
    chunks.push(chunk);
  }
  let body;
  try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw error('Invalid selection.'); }
  const ids=body?.ids;
  if(!Array.isArray(ids)||!ids.length||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))||
     new Set(ids).size!==ids.length) throw error('Select distinct local models.');
  return body;
}

// File names and paths only come from the library. Check every member
// before touching any of them, including for missing or replaced caches.
async function resolveFiles(ids,projects,cache,forExport) {
  const files=[];
  for(const id of ids) {
    const record=path.join(projects,id+'.json'),dir=path.join(cache,id);
    const file=path.join(dir,'source.frag');
    if(!(await fs.lstat(record)).isFile())throw error('Invalid library record.');
    const model=JSON.parse(await fs.readFile(record,'utf8'));
    const folder=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT')throw e});
    if(model.id!==id || (folder&&!folder.isDirectory()))throw error('Invalid local model.');
    if(forExport && (!folder || !(await fs.lstat(file)).isFile()))
      throw error('Cached Frag unavailable. Reimport this model.');
    files.push({id,name:model.name,updated:model.updated,file,record,dir:folder?dir:null});
  }
  return files;
}

// Stage on the same volume. On failure restore all previous moves in
// reverse order. Neither map caches nor the original upload paths participate.
async function discard(data,files) {
  const staging=await fs.mkdtemp(path.join(data,'.remove-'));
  const moves=[];
  async function move(source) {
    const target=path.join(staging,path.basename(source));
    await fs.rename(source,target);
    moves.push([source,target]);
  }
  try {
    for(const item of files) {
      await move(item.record);
      if(item.dir)await move(item.dir);
    }
  } catch(e) {
    const failed=[];
    for(const [source,target] of moves.reverse()) {
      try { await fs.rename(target,source); }
      catch { failed.push(target); }
    }
    if(failed.length)throw error('Library update interrupted. Check the local data folder before retrying.',500);
    await fs.rmdir(staging);
    throw e;
  }
  let cleanupPending=false;
  try { await fs.rm(staging,{recursive:true,force:true,maxRetries:3}); }
  catch { cleanupPending=true; }
  return {removed:files.map(f=>f.id),cleanupPending};
}

function modelBatch({data,projects,cache}) {
  // A short-lived handle allows a native streaming browser download without
  // sending thousands of model IDs in the URL or building a client-side Blob.
  const downloads=new Map();
  function release(ticket) {
    clearTimeout(downloads.get(ticket)?.timer);
    downloads.delete(ticket);
  }
  async function prepare({ids}) {
    const files=await resolveFiles(ids,projects,cache,true);
    const ticket=randomUUID();
    const timer=setTimeout(()=>release(ticket),60000);
    timer.unref();
    downloads.set(ticket,{timer,files});
    return {url:'/api/frag-zip/'+ticket};
  }
  async function stream(res,ticket) {
    const job=downloads.get(ticket);
    if(!job || job.active)throw error('Start a new download from Manage layers.',404);
    job.active=true;
    clearTimeout(job.timer);
    try { await sendFragZip(res,job.files); }
    finally { release(ticket); }
  }
  async function remove({ids,confirm,versions}) {
    if(confirm!=='delete-local-models'||!Array.isArray(versions)||versions.length!==ids.length)
      throw error('Confirm deletion from the local library.');
    const chosen=new Set(ids);
    for(const job of downloads.values()) {
      if(job.files.some(f=>chosen.has(f.id)))throw error('Wait for the Frag download to finish, then retry.',409);
    }
    const files=await resolveFiles(ids,projects,cache,false);
    if(files.some((f,i)=>f.updated!==versions[i]))
      throw error('A model changed. Reopen the library and review the selection.',409);
    return discard(data,files);
  }
  return {selection,prepare,stream,remove};
}
module.exports={modelBatch};
