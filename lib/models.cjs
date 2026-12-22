'use strict';

// Adapted from EchoBIM's local Fragments bridge, 2026-12-21. No network or CDN.
// Cache entries become visible as a unit, after the converter closes all files.
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const {fork} = require('node:child_process');
const MAX_FILE = 512 * 1024 * 1024;
const MAX_RAW = 1536 * 1024 * 1024;
const VERSION = ['echo-site-2', ...['@thatopen/fragments', 'web-ifc', 'three'].map(name =>
  require('../node_modules/' + name + '/package.json').version)].join('-');
const files = ['model.json', 'geometry.bin', 'source.frag'];
const active = new Map();

async function fingerprint(source) {
  const before = await fsp.lstat(source);
  if (!before.isFile() || before.size < 1 || before.size > MAX_FILE)
    throw Error('Select a non-empty IFC or Frag file of up to 512 MiB.');
  const hash = crypto.createHash('sha256');
  for await (const block of fs.createReadStream(source, {highWaterMark: 1024 * 1024})) hash.update(block);
  return {hash:hash.digest('hex'), bytes:before.size};
}

async function receipt(dir, hash, ext) {
  try {
    const saved = JSON.parse(await fsp.readFile(path.join(dir,'complete.json'),'utf8'));
    if (saved.version !== VERSION || saved.hash !== hash || saved.ext !== ext) return null;
    for (const file of files) {
      const stat = await fsp.lstat(path.join(dir, file), {bigint:true});
      if (!stat.isFile() || stat.size === 0n ||
          saved.stamps[file] !== stat.size + '/' + stat.mtimeNs) return null;
    }
    return saved.summary;
  } catch { return null; }
}

// Native parsing and FlatBuffer decoding take place outside the server process.
function run(data, progress) {
  return new Promise((resolve,reject) => {
    const child = fork(path.join(__dirname, 'model-worker.cjs'), [], {
      execArgv:[], stdio:['ignore','ignore','ignore','ipc']
    });
    let outcome;
    const timer = setTimeout(() => {
      outcome = {error:'The model conversion timed out.'};
      child.kill('SIGKILL');
    }, 15 * 60 * 1000);
    child.on('message', event => {
      if (event.stage) progress(event);
      else outcome = event;
    });
    child.once('error', () => {
      clearTimeout(timer);
      reject(Error('Could not start the local conversion process.'));
    });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0 && outcome?.summary) resolve(outcome.summary);
      else reject(Error(outcome?.error || 'Conversion failed. Check the model format and local memory.'));
    });
    child.send(data);
  });
}

async function build({source, dir, hash, bytes, ext}, progress) {
  const cacheDir = path.dirname(dir);
  await fsp.mkdir(cacheDir, {recursive:true});
  const work = await fsp.mkdtemp(path.join(cacheDir,'.convert-'));
  try {
    const summary = await run({source, dir:work, hash, ext, maxFile:MAX_FILE, maxRaw:MAX_RAW},progress);
    const stamps = {};
    for (const file of files) {
      const s = await fsp.stat(path.join(work, file), {bigint:true});
      stamps[file] = s.size + '/' + s.mtimeNs;
    }
    await fsp.writeFile(path.join(work, 'complete.json'),
      JSON.stringify({version:VERSION, hash, ext, summary, stamps}));
    try {
      await fsp.rename(work,dir);
    } catch (err) {
      if (!['ENOTEMPTY','EEXIST','EPERM'].includes(err.code)) throw err;
      const winning = await receipt(dir,hash,ext);
      if (winning) return {...winning,dir,hash,bytes,cached:true};
      // Only replace this digest's damaged files. Commit marker always comes last.
      for (const file of [...files,'complete.json'])
        await fsp.rename(path.join(work,file),path.join(dir,file));
    }
    return {...summary,dir,hash,bytes,cached:false};
  } finally {
    await fsp.rm(work,{recursive:true, force:true});
  }
}

async function convert({source,cacheDir,onProgress=()=>{}}) {
  const ext = path.extname(source).toLowerCase();
  if (!['.ifc','.frag'].includes(ext)) throw Error('Select an IFC or Frag file.');
  onProgress({stage:'Checking local cache',progress:0.01});
  const {hash,bytes} = await fingerprint(source);
  const key = crypto.createHash('sha256').update([VERSION,ext,hash].join('|')).digest('hex');
  const dir = path.resolve(cacheDir,key);
  const summary = await receipt(dir,hash,ext);
  if (summary) {
    onProgress({stage:'Local cache hit',progress:1});
    return {...summary,dir,hash,bytes,cached:true};
  }
  let job = active.get(dir);
  if (!job) {
    const listeners = new Set([onProgress]);
    const work = build({source,dir,hash,bytes,ext}, event => {
      for (const callback of listeners) callback(event);
    }).finally(() => active.delete(dir));
    job = {listeners,work};
    active.set(dir,job);
  } else {
    job.listeners.add(onProgress);
    onProgress({stage:'Waiting for shared conversion',progress:0.02});
  }
  const result = await job.work;
  onProgress({stage:'Model ready',progress:1});
  return result;
}
// Legacy model.json and geometry.bin are immutable and may be in a browser
// cache. Store their exact geometry pivot separately and compensate on draw.
// This also keeps the model ID, local workspace and manual alignment intact.
const inspecting=new Map();
async function cachedSurvey(dir) {
  const target=path.join(dir,'survey-v1.json');
  try { return JSON.parse(await fsp.readFile(target,'utf8')); }
  catch (e) { if(e.code!=='ENOENT' && !(e instanceof SyntaxError))throw e; }
  if(!inspecting.has(dir)) {
    inspecting.set(dir,run({inspect:true,dir,hash:path.basename(dir),maxRaw:MAX_RAW},()=>{})
      .then(async data=>{
        const tmp=target+'.'+crypto.randomUUID();
        await fsp.writeFile(tmp,JSON.stringify(data));
        await fsp.rename(tmp,target);
        return data;
      }).finally(()=>inspecting.delete(dir)));
  }
  return inspecting.get(dir);
}
async function withSurvey(record,dir) {
  if(record.survey)return record;
  const info=await cachedSurvey(dir);
  const [x,y,z]=info.pivot;
  function corrected(a) {
    if (!a)return a;
    const r=a.rotation*Math.PI/180,c=Math.cos(r),s=Math.sin(r);
    return {...a,east:a.east+c*x+s*z,north:a.north+s*x-c*z,height:a.height+y};
  }
  return {...record,...info,anchor:corrected(record.anchor),original:corrected(record.original),
    suggestedAnchor:corrected(record.suggestedAnchor)};
}

// Old caches did not retain the IFC export frame. Inspect only on demand.
// Reimporting the same IFC makes ObjectPlacement available again, even on
// a geometry cache hit. Never infer a Revit base point from a mesh position.
const probes=new Map();
let queue=Promise.resolve();
async function sourceCoordinates(dir,record,source) {
  if(record.coordinates)return record.coordinates;
  const filename=path.join(dir,'coordinates-v1.json');
  const key=filename+(source?'#ifc':'#frag');
  if(probes.has(key))return probes.get(key);
  const job=queue.then(async()=>{
    let cached;
    try {cached=JSON.parse(await fsp.readFile(filename,'utf8'))}
    catch(e){if(e.code!=='ENOENT' && !(e instanceof SyntaxError))throw e}
    if(cached && (!source || cached.readIfc))return cached.coordinates;
    const coordinates=await run({coordinates:true,dir,hash:path.basename(dir),pivot:record.pivot,
      source,maxRaw:MAX_RAW},()=>{});
    const tmp=filename+'.'+crypto.randomUUID();
    await fsp.writeFile(tmp,JSON.stringify({readIfc:!!source,coordinates}));
    await fsp.rename(tmp,filename);
    return coordinates;
  }).finally(()=>probes.delete(key));
  probes.set(key,job);
  queue=job.catch(()=>{});
  return job;
}
module.exports = {convert,MAX_FILE,withSurvey,sourceCoordinates};
