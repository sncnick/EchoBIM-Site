'use strict';
const http=require('node:http');
const fs=require('node:fs');
const fsp=fs.promises;
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {convert,MAX_FILE,withSurvey,sourceCoordinates}=require('./lib/models.cjs');
const {loadTiles}=require('./lib/tiles.cjs');
const {area}=require('./lib/area.cjs');
const {generateDemo}=require('./lib/demo.cjs');

const root=__dirname;
const data=path.resolve(process.env.DATA_DIR || path.join(root,'data'));
const cache=path.join(data,'models'), maps=path.join(data,'maps'), projects=path.join(data,'projects');
const batch=require('./lib/model-batch.cjs').modelBatch({data,projects,cache});
let readers=0,removing=false;
async function useLibrary(action,exclusive=false) {
  if(removing || (exclusive&&readers))throw clientError('The local library is busy. Try again shortly.',409);
  if(exclusive)removing=true;
  else readers++;
  try { return await action(); }
  finally { if(exclusive)removing=false; else readers--; }
}
const localDir=path.resolve(process.env.TILE_DIR || path.join(root,'tiles'));
const nativeCacheDir=process.env.NATIVE_CACHE || '';
const sample=path.join(data,'example');
const web=path.join(root,'public'), three=path.join(root,'node_modules','three');
const mime={'.json':'application/json','.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.wasm':'application/wasm','.glb':'model/gltf-binary','.md':'text/plain',
  '.png':'image/png','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};
const map=fs.readFileSync(path.join(web,'index.html'),'utf8').match(/<script type="importmap">(.+?)<\/script>/)[1];
const sha=createHash('sha256').update(map).digest('base64');
const csp=`default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'self' 'sha256-${sha}' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; img-src 'self' blob: data:; connect-src 'self' blob: data:`;
const hex=/^[a-f0-9]{64}$/;
const clientError=(message,status=400)=>Object.assign(new Error(message),{status});
const localAccessError=()=>Object.assign(clientError('Access is limited to the local app.',403),{localAccess:true});
function message(e) {
  if(e.code==='ENOENT') return 'File unavailable. Import the model again or check your local tile folder.';
  if(e.code==='ENOSPC') return 'Local storage is full.';
  if(e.code==='EACCES') return 'Check read and write access to the local folders.';
  return e.code ? 'Local operation failed ('+e.code+').' : String(e.message || 'Operation failed.').slice(0,350);
}
function json(res,obj,status=200) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(obj));
}
async function file(res,filename,immutable=false) {
  const stat=await fsp.lstat(filename);
  if (!stat.isFile()) throw clientError('Not found',404);
  res.writeHead(200,{
    'Content-Type':path.basename(filename)==='LICENSE'?'text/plain':mime[path.extname(filename)]||'application/octet-stream',
    'Content-Length':stat.size,
    'Cache-Control':immutable?'private, max-age=31536000, immutable':'no-cache'
  });
  await pipeline(fs.createReadStream(filename),res);
}
const read=async filepath=>JSON.parse(await fsp.readFile(filepath,'utf8'));
async function save(record) {
  const tmp=path.join(projects,randomUUID()+'.tmp');
  await fsp.writeFile(tmp,JSON.stringify({...record,updated:Date.now()}));
  await fsp.rename(tmp,path.join(projects,record.id+'.json'));
}
let sampleReady, sampleTiles;
async function demo() {
  sampleReady ??= generateDemo(sample).then(({tiles,...model})=>{
    sampleTiles=tiles;
    return {
      ...model,id:'demo',name:'Harbour Towers',factor:2,demo:true,
      tiles:tiles.map(({name,matrix},i)=>({url:'/api/demo/'+i+'.glb',name,matrix,demo:true}))
    };
  }).catch(e=>{sampleReady=null;throw e});
  return sampleReady;
}
async function getProject(id) {
  if (id==='demo') return demo();
  if (!hex.test(id)) throw clientError('Unknown project',404);
  const record=await read(path.join(projects,id+'.json'));
  return withSurvey(record,path.join(cache,id));
}
async function library() {
  const list=[], ids=(await fsp.readdir(projects))
    .filter(name=>/^[a-f0-9]{64}\.json$/.test(name)).map(name=>name.slice(0,-5));
  // Limit concurrent first-open upgrades of older Frag caches. A missing
  // file should not lock the user out of the rest of their library.
  async function next() {
    while(ids.length) {
      const id=ids.pop();
      try { list.push(await getProject(id)); }
      catch { list.push(await read(path.join(projects,id+'.json'))); }
    }
  }
  await Promise.all([next(),next()]);
  return list.sort((a,b)=>b.updated-a.updated);
}
function events(res) {
  res.writeHead(200,{'Content-Type':'application/x-ndjson','X-Accel-Buffering':'no'});
  const send=payload=>{if(!res.destroyed)res.write(JSON.stringify(payload)+'\n')};
  return e=>send({progress:e});
}
let importing=false;
async function upload(req,res,name) {
  if (importing) throw clientError('Another model is converting. Try again shortly.',409);
  const ext=path.extname(name).toLowerCase();
  if(!['.ifc','.frag'].includes(ext) || /[/\\\x00-\x1f]/.test(name) || name.length>255)
    throw clientError('Choose an IFC or Frag file.');
  if (Number(req.headers['content-length'])>MAX_FILE) throw clientError('File exceeds 512 MiB.',413);
  const source=path.join(data,randomUUID()+ext);
  importing=true;
  try {
    let total=0;
    await pipeline(req,async function*(stream){
      for await (const block of stream) {
        total+=block.length;
        if(total>MAX_FILE)throw clientError('File exceeds 512 MiB.',413);
        yield block;
      }
    },fs.createWriteStream(source,{flags:'wx',mode:0o600}));
    const {dir,hash,cached,...receipt}=await convert({source,cacheDir:cache,onProgress:events(res)});
    const summary=await withSurvey(receipt,dir);
    if(cached && !summary.coordinates && ext==='.ifc') {
      summary.coordinates=await sourceCoordinates(dir,summary,source).catch(()=>null);
    }
    const id=path.basename(dir);
    const previous=await getProject(id).catch(e=>{if(e.code!=='ENOENT')throw e});
    const manual=previous?.anchor?.method==='Manual placement';
    const model={...summary,id,name,factor:previous?.factor||2,original:summary.anchor,
      anchor:manual?previous.anchor:summary.anchor};
    await save(model);
    return {...model,cached};
  } finally {
    importing=false;
    await fsp.unlink(source).catch(()=>{});
  }
}
let working=false;
async function load(req,res) {
  let body='';
  for await (const part of req) {
    body+=part;
    if(body.length>1024*1024)throw clientError('Request too large.',413);
  }
  let input;
  try{input=JSON.parse(body)}catch{throw clientError('Invalid area.')}
  const {id,anchor:loc,factor,mode}=input||{};
  if(!['offline','download'].includes(mode))throw clientError('Select a tile source.');
  if(mode==='download' && process.env.OFFLINE_ONLY==='1')throw clientError('This installation is configured for offline use only.',403);
  const m=await getProject(id);
  const {anchor}=area(m.bounds,loc,factor);
  const ids=input.models??[id];
  if (!Array.isArray(ids) || !ids.includes(id) || new Set(ids).size!==ids.length ||
      ids.some(key=>typeof key!=='string'||(!hex.test(key) && !(key==='demo' && ids.length===1))))
    throw clientError('Invalid workspace model list.');
  // Recompute the shared envelope from trusted local records. Only the
  // rectangle is used for a confirmed public map index request.
  const {coverage,resolvePlacements}=await import('./public/workspace.js');
  const models=[];
  const preview=input.preview===true;
  for (const key of ids) {
    const member=key===id ? {...m,anchor:preview?m.anchor:anchor} : await getProject(key);
    models.push(member);
  }
  resolvePlacements(models);
  const selected=models.find(member=>member.id===id);
  if(preview && (!selected.provisional || Object.keys(anchor).some(k=>anchor[k]!==selected.anchor[k])))
    throw clientError('The matching site reference changed. Reopen the workspace.');
  for(const member of models)if(member.anchor)area(member.bounds,member.anchor,factor);
  const {origin,clip,envelope}=coverage(models,factor);
  if ((clip[2]-clip[0])*(clip[3]-clip[1])>100000000)
    throw clientError('Combined area exceeds 100 km². Open distant models separately.');

  if(working)throw clientError('A tile request is in progress. Try again shortly.',409);
  working=true;
  try {
    const method=m.original && Object.keys(anchor).every(k=>anchor[k]===m.original[k])?m.original.method:'Manual placement';
    const update=events(res);
    const result=await loadTiles({anchor:origin,envelope,mode,cacheDir:maps,localDir,nativeCacheDir,
      onProgress:e=>update({...e,progress:e.progress*.82})});
    let overviewUrl=null;
    if(result.tiles.length>160) {
      const {overview}=require('./lib/overview.cjs');
      const dest=path.join(maps,'overview');
      const bin=await overview(result.tiles,dest,e=>update({...e,progress:.82+.18*e.progress}));
      if(bin)overviewUrl='/api/overview/'+path.basename(bin);
    }
    if(!m.demo && !preview && (m.factor!==factor || !m.anchor || Object.keys(anchor).some(k=>anchor[k]!==m.anchor[k])))
      await save({...m,anchor:{...anchor,method},factor});
    return {...result,clip,envelope,overviewUrl,tiles:result.tiles.map(({file,...t})=>({...t,url:'/api/tile/'+path.basename(file)}))};
  } finally { working=false; }
}
async function handle(req,res) {
  const host=req.headers.host;
  const opening=req.method==='GET' && req.url==='/' && req.headers['sec-fetch-mode']==='navigate';
  if(!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host) ||
    (req.headers.origin && req.headers.origin!=='http://'+host) ||
    (!opening && req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])))
    throw localAccessError();
  const url=new URL(req.url,'http://localhost');
  const key=url.pathname;
  if(req.method==='POST') {
    if(req.headers['x-echobim']!=='1')throw localAccessError();
    let result;
    if(key==='/api/import')result=await useLibrary(()=>upload(req,res,url.searchParams.get('name')||''));
    else if(key==='/api/tiles') result=await useLibrary(()=>load(req,res));
    else if(key==='/api/frag-zip'||key==='/api/models/remove') {
      // A slow client must not hold the library lock while sending its selection.
      const body=await batch.selection(req);
      result=key==='/api/frag-zip' ? await useLibrary(()=>batch.prepare(body))
        : await useLibrary(()=>batch.remove(body),true);
    }
    else throw clientError('Unknown operation',404);
    return res.end(JSON.stringify({result})+'\n');
  }
  if(req.method!=='GET' && req.method!=='HEAD')throw clientError('Method not allowed.',405);
  if(key==='/api/health')return json(res,{ready:true});
  if(key==='/api/demo')return json(res,await demo());
  if(key==='/api/models')return json(res,await useLibrary(library));
  const coordinates=key.match(/^\/api\/models\/([a-f0-9]{64})\/coordinates$/);
  if(coordinates)return useLibrary(async()=>{
    const id=coordinates[1],record=await getProject(id);
    return json(res,await sourceCoordinates(path.join(cache,id),record));
  });
  const download=key.match(/^\/api\/frag-zip\/([a-f0-9-]{36})$/);
  if(download && req.method==='GET')return batch.stream(res,download[1]);
  const model=key.match(/^\/api\/models\/([a-f0-9]{64})\/(model\.json|geometry\.bin|source\.frag)$/);
  if(model) return useLibrary(()=>file(res,path.join(cache,model[1],model[2]),true));
  const example=key.match(/^\/api\/demo\/(model\.json|geometry\.bin|[0-8]\.glb)$/);
  if(example) {
    await demo();
    const i=Number(example[1][0]);
    return file(res,Number.isInteger(i)?sampleTiles[i].file:path.join(sample,example[1]));
  }
  if(key==='/vendor/basis/LICENSE' || key==='/vendor/basis/README.md')return file(res,path.join(root,'licenses','basis-'+path.basename(key)));
  if(/^\/api\/tile\/[a-f0-9]{64}\.glb$/.test(key))return file(res,path.join(maps,'glb',path.basename(key)),true);
  if(/^\/api\/overview\/[a-f0-9]{64}\.bin$/.test(key))return file(res,path.join(maps,'overview',path.basename(key)),true);
  if(/^\/vendor\/three\/three\.(core|module)\.js$/.test(key))return file(res,path.join(three,'build',path.basename(key)));
  if(/^\/vendor\/basis\/basis_transcoder\.(wasm|js)$/.test(key))return file(res,path.join(three,'examples/jsm/libs/basis',path.basename(key)));
  if(/^\/vendor\/addons\/([\w-]+\/)*[\w.-]+\.js$/.test(key))return file(res,path.join(three,'examples/jsm',key.slice(15)));
  if(['/LICENSE','/THIRD_PARTY.md'].includes(key)||/^\/licenses\/[\w.-]+$/.test(key))return file(res,path.join(root,key));
  if(key==='/')return file(res,path.join(web,'index.html'));
  if(/^\/[\w-]+\.(js|svg|css|html|png|ico|webmanifest)$/.test(key))return file(res,path.join(web,key));
  throw clientError('Not found',404);
}
async function start(port=Number(process.env.PORT||(process.env.IN_CONTAINER==='1'?4318:47382))) {
  await fsp.mkdir(projects,{recursive:true});
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Security-Policy',csp);
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    // WebKit sends Origin: null for same-origin POSTs from a no-referrer
    // document. Keep the local origin on this app only, never across origins.
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Cache-Control','no-store');
    handle(req,res).catch(e=>{
      if(res.destroyed)return;
      if(!res.headersSent)json(res,{error:message(e),code:e.localAccess?'LOCAL_ACCESS':undefined},e.status||(e.code==='ENOENT'?404:400));
      else if(res.getHeader('Content-Type')?.includes('ndjson'))res.end(JSON.stringify({error:message(e)})+'\n');
      else res.destroy();
    });
  });
  server.requestTimeout=15*60*1000;
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,process.env.IN_CONTAINER==='1'?'0.0.0.0':'127.0.0.1',()=>resolve(server));
  });
}
module.exports={start};
if(require.main===module)start().then(s=>console.log('EchoBIM Site on port '+s.address().port))
  .catch(error=>{console.error(error.message);process.exitCode=1});
