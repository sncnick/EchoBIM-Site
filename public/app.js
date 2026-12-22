import {renderLayers} from './layer-panel.js';
import {coverage,placementOffset,restoreWorkspace,packWorkspace,updateLayers,spotPercent,resolvePlacements,removeModels} from './workspace.js';
import {manageModels} from './model-batch.js';
import {installSectionFolds} from './section-folds.js';
import {installMapAdjust} from './map-adjust.js';
import {installCoordinates} from './coordinates.js';
import {icon} from './icons.js';
import {createScene} from './scene.js';

const $=s=>document.querySelector(s), $$=s=>Array.from(document.querySelectorAll(s));
const click=(id,cb)=>$('#'+id).addEventListener('click',cb);
const text=(s,value)=>$(s).textContent=value;
const number=(n,p=2)=>n.toLocaleString('en-US',{minimumFractionDigits:p,maximumFractionDigits:p,useGrouping:false});
const size=n=>n>1048576?number(n/1048576,1)+' MB':Math.ceil(n/1024)+' KB';
const elementCount=n=>n.toLocaleString('en-US')+(n===1?' element':' elements');
const fields=['east','north','height','rotation'];
const mobile=window.matchMedia('(max-width:760px)');
const pressed=(el,state)=>el.setAttribute('aria-pressed',String(state));
let model,scene,library=[],busy=false,box=false,tileStatus=null,noticeTimer,started,exampleContext;
let state={models:[],groups:[],factor:2},lastStream;
let detailTimer,detailVersion=0,refreshMapAdjust,coordinateLabels;
const layerKey='echobim-site:layers-v1';
const cacheKey='echobim-site:active';
installSectionFolds();
function notify(message,delay=5500,details=null) {
  clearTimeout(noticeTimer);
  $('#noticeDetails').hidden=!details;
  $('#noticeDetails').onclick=details;
  $('#notice').hidden=false;
  text('#noticeMessage',message);
  $('#noticeMessage').scrollTop=0;
  if(delay)noticeTimer=setTimeout(()=>$('#notice').hidden=true,delay);
}
click('noticeDismiss',()=>{
  $('#notice').hidden=true;
  $('#noticeDetails').onclick=null;
  $('#canvas').focus();
});
function reportFiles(total,failures,skipped,contextError) {
  const counts=[(total-failures.length-skipped.length)+' ready',failures.length+' failed'];
  if(skipped.length)counts.push(skipped.length+' skipped');
  const blocked=failures.some(f=>f.error.code==='LOCAL_ACCESS') || contextError?.code==='LOCAL_ACCESS';
  let message=counts.join(' · ');
  if(blocked)message+='. Local access denied. Reload this page and retry the remaining files.';
  else if(contextError)message+='. Map unavailable.';
  else if(failures.length===1 && failures[0].error.message?.length<=85)message+='. '+failures[0].error.message;
  notify(message,0,()=>{
    dialog('File report','<p id="reportSummary"></p><div id="importDetails" tabindex="0" role="region" aria-label="File issues"></div>');
    text('#reportSummary',message);
    const list=$('#importDetails');
    const groups=new Map();
    for(const {name,error} of failures){
      const reason=error.message||'Could not open this file.';
      if(!groups.has(reason))groups.set(reason,[]);
      groups.get(reason).push(name);
    }
    function addGroup(reason,names) {
      const heading=document.createElement('h3');
      heading.textContent=reason+' ('+names.length+')';
      const files=document.createElement('ul');
      for(const name of names) {
        const item=document.createElement('li');
        item.textContent=name;
        files.append(item);
      }
      list.append(heading,files);
    }
    for(const [reason,names] of groups)addGroup(reason,names);
    if(skipped.length)addGroup('Skipped after access was denied',skipped);
    if(contextError){
      const warning=document.createElement('p');
      warning.textContent=contextError.message;
      list.append(warning);
    }
  });
}
function progress(stage,p,detail='') {
  text('#progress strong',stage);
  text('#progress small',detail);
  $('#progress progress').value=p;
  $('#progress').hidden=false;
}
function enable() {
  if($('#modelLayers'))$('#modelLayers').inert=busy;
  for(const button of $$('#import,#picker,#manageLayers,#manageLibrary,#openLibrary,#edit,#refresh,#adjustMap,#fetch,#extent,[data-factor],[data-spot],#spotSize,#spotReset'))button.disabled=busy||!scene;
  if(!model)for(const b of $$('#edit,#refresh,#fetch,#extent,[data-factor]'))b.disabled=true;
}
function closePopovers(){
  for(const p of $$('.popover'))p.hidden=true;
  for(const b of $$('#picker,#camera,#coordMenuButton'))b.setAttribute('aria-expanded','false');
}
async function task(action) {
  if(busy || !scene)return;
  busy=true;
  started=performance.now();
  closePopovers();
  $('#notice').hidden=true;
  const tick=()=>text('#progress time',number((performance.now()-started)/1000,1)+' s');
  tick();
  const interval=setInterval(tick,100);
  enable();
  try{await action()}
  catch(err){notify(err.message||'Could not open this file.',0)}
  finally{clearInterval(interval);$('#progress').hidden=true;busy=false;enable()}
}
async function get(url) {
  const res=await fetch(url);
  const result=await res.json();
  if(!res.ok)throw Error(result.error||'Local request failed.');
  return result;
}
async function post(url,body,offset,span) {
  let response;
  try {
    response=await fetch(url,{method:'POST',body,headers:{'X-EchoBIM':'1'},
      mode:'same-origin',referrerPolicy:'same-origin',redirect:'error'});
  } catch (cause) {
    throw Error('Could not reach the local app. Restart EchoBIM Site and reload this page before retrying.',{cause});
  }
  if(!response.ok) {
    const failure=await response.json();
    const error=Error(failure.error||'Local request failed.');
    if(response.status===403 && failure.code==='LOCAL_ACCESS')error.code='LOCAL_ACCESS';
    throw error;
  }
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest='';
  while(true) {
    const chunk=await reader.read();
    if(chunk.done)throw Error('The local connection ended before loading completed.');
    const lines=(rest+chunk.value).split('\n');
    rest=lines.pop();
    for(const line of lines){
      if(!line)continue;
      const e=JSON.parse(line);
      if(e.error)throw Error(e.error);
      if(e.result)return e.result;
      const {progress:p,stage,done,total,bytes,name}=e.progress;
      const detail=[total?done+' / '+total:'',bytes?size(bytes):'',name].filter(Boolean).join(' · ');
      progress(stage,offset+span*p,detail);
    }
  }
}
function dialog(title,body) {
  closePopovers();
  text('#dialogtitle',title);
  $('#dialogbody').innerHTML=body;
  $('#modal').showModal();
  const cancel=$('#modal [data-cancel]');
  if(cancel)cancel.onclick=()=>$('#modal').close();
}
click('dismiss',()=>$('#modal').close());
$('#modal').addEventListener('cancel',e=>{
  if(e.target.hasAttribute('aria-busy'))e.preventDefault();
});
$('#modal').addEventListener('click',e=>{
  if(e.target!==$('#modal') || e.target.hasAttribute('aria-busy'))return;
  const r=e.target.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)$('#modal').close();
});
function settings() {
  const current=model.anchor||model.suggestedAnchor;
  const form=fields.map((f,i)=>'<label>'+['Easting (m)','Northing (m)','Lowest point (mPD)','Rotation (°)'][i]+
    '<input type="number" required name="'+f+'" step="any" min="'+[790000,790000,-10000,-360][i]+'" max="'+[880000,860000,10000,360][i]+'"></label>').join('');
  dialog('Model placement','<p>Set the centre of the full file bounds at the model’s lowest elevation. Positive angles rotate counterclockwise from grid east.</p>'+
    (model.suggestedAnchor?'<p class="caution">The file declares <b id="sourceCrs"></b>. Check the proposed HK1980 coordinates against your site survey before applying.</p>':'')+
    '<form><div class="fields">'+form+'</div><footer>'+
    (model.original?'<button type="button" id="reset">Use file grid</button>':'')+
    '<button type="button" data-cancel>Cancel</button><button class="primary">Apply locally</button></footer></form>');
  const set=a=>fields.forEach(f=>$('#dialogbody input[name='+f+']').value=a?.[f]??(['height','rotation'].includes(f)?0:''));
  set(current);
  if(model.suggestedAnchor)text('#sourceCrs',model.suggestedAnchor.sourceCrs);
  if($('#reset'))click('reset',()=>set(model.original));
  $('#dialogbody form').onsubmit=event=>{
    event.preventDefault();
    const a=Object.fromEntries([...new FormData(event.target)].map(([k,v])=>[k,Number(v)]));
    a.method=model.original && fields.every(k=>a[k]===model.original[k])?model.original.method:'Manual placement';
    $('#modal').close();
    task(()=>place(a,state.factor,'offline',0,model,true));
  };
}
function coords() {
  coordinateLabels.update(model);
  const a=model.anchor;
  for(const f of fields)text('#'+f,a?number(a[f],f==='rotation'?1:3)+(f==='rotation'?'°':''):'—');
  $('#method').innerHTML=icon(a?'pin':'info');
  $('#method').append(document.createTextNode(model.provisional?'Shared grid preview · Verify in Edit':
    a?a.method:model.suggestedAnchor?'Review conflicting coordinates':'Set a grid position to load tiles'));
  $('#method').classList.toggle('warning',!a||!!model.provisional);
  const levels=model.survey?.levels||[];
  const ground=levels.find(([name])=>/^(g\/?f|ground( floor)?|gfsl)$/i.test(name));
  const list=$('#storeys div');
  $('#storeys').hidden=!levels.length;
  text('#storeys summary','IFC levels'+(ground?' · '+ground[0]+' '+number(ground[1],3)+' m':' ('+levels.length+')'));
  list.replaceChildren();
  for(const [name,h] of levels) {
    const label=document.createElement('span'),value=document.createElement('span');
    label.textContent=name;
    value.textContent=number(h,3)+' m';
    list.append(label,value);
  }
  for(const b of $$('[data-factor]'))pressed(b,Number(b.dataset.factor)===state.factor);
  const [x,z,x2,z2]=coverage(state.models,state.factor).clip;
  text('#dimensions',number(x2-x,1)+' × '+number(z2-z,1)+' m');
  showBounds();
}
function showBounds() {
  const {clip,origin}=coverage(state.models,state.factor);
  const elevation=placementOffset(model.anchor,origin)[1]+model.bounds[1]+.02;
  scene.setBounds(box && model.anchor?[...clip,elevation]:null);
  pressed($('#extent'),box);
  $('#extent').title=box?'Hide coverage outline':'Show coverage outline';
}
function setLayer(key,visible){
  const layer=$('#'+key+'Layer');
  const eye=layer.querySelector('button');
  const slider=layer.querySelector('input');
  pressed(eye,visible);
  eye.innerHTML=icon(visible?'eye':'hidden');
  eye.title=(visible?'Hide ':'Show ')+layer.querySelector('strong').textContent;
  eye.setAttribute('aria-label',eye.title);
  layer.classList.toggle('off',!visible);
  if(slider)slider.disabled=!visible;
  scene.setVisible(key,visible);
  if(key!=='grid')spotControls();
}
function layers() {
  $('#layers').innerHTML='';
  for(const [key,name,symbol] of [['model','BIM model','cube'],['tiles','LandsD mesh','tiles'],['grid','Reference grid','grid']]){
    if(key==='model'&&!model.demo) {
      const tree=document.createElement('div');
      tree.id='modelLayers';
      tree.inert=busy;
      $('#layers').append(tree);
      drawTree();
      continue;
    }
    const layer=document.createElement('div');
    layer.id=key+'Layer';
    layer.className='layer';
    layer.innerHTML='<div class="row"><span class="symbol">'+icon(symbol)+'</span><strong class="grow">'+name+'</strong><button class="plain square"></button></div>'+
      (key==='grid'?'':'<div class="row level"><input aria-label="'+name+' opacity" type="range" min="0" max="100" value="100"><span>100%</span></div>');
    $('#layers').append(layer);
    const eye=layer.querySelector('button');
    eye.onclick=()=>setLayer(key,eye.getAttribute('aria-pressed')!=='true');
    const slider=layer.querySelector('input');
    if(slider){
      scene.setOpacity(key,1);
      slider.oninput=()=>{
        slider.nextElementSibling.textContent=slider.value+'%';
        slider.style.setProperty('--pct',slider.value+'%');
        scene.setOpacity(key,Number(slider.value)/100);
        spotControls();
      };
    }
    setLayer(key,key!=='grid');
  }
}
function updateTiles(result) {
  tileStatus=result;
  const n=result?.tiles.length||0;
  const demo=result?.demo;
  $('#adjustMap').hidden=!n||!!demo;
  refreshMapAdjust();
  const label=demo?'Example city':'LandsD mesh';
  const sources={local:'Local files',cache:'Web cache',desktop:'App cache',csdi:'CSDI batch'};
  const origins=(result?.origins||[]).map(key=>sources[key]).filter(Boolean);
  const source=$('#tileSource');
  source.hidden=!origins.length;
  source.textContent=origins.length>1?'Mixed local':origins[0]||'';
  source.title='Tile index · '+origins.join(' + ');
  text('#tilesLayer strong',label);
  $('#tilesLayer input').setAttribute('aria-label',label+' opacity');
  const visible=$('#tilesLayer button').getAttribute('aria-pressed')==='true';
  setLayer('tiles',visible);
  $('#tilecount').classList.toggle('loaded',!!n&&!result.partial);
  $('#tilecount').title=result?.missing?result.missing+' missing tiles or sub-indexes':'';
  text('#tilecount',n?n+(demo?' example tiles':n===1?' tile':' tiles')+(result.partial?' · partial':demo?'':n>160?' indexed':' loaded'):
    model.anchor?'No tiles in this area':'Position needed');
  text('#credit',demo?'Illustrative model and city · Synthetic data':result?.credit&&n?result.credit:'');
  $('#refresh').title=demo?'Look for LandsD tiles on this device':'Reload local tiles';
}
function streamStatus(status) {
  lastStream=status;
  if(!status.total) {
    clearTimeout(detailTimer);
    detailVersion++;
    text('#spotLoading','');
  }
  spotControls();
}
function spotControls() {
  const panel=$('#spotPanel');
  panel.hidden=!lastStream?.total || !model?.anchor;
  if(panel.hidden)return;
  const {resident,total,error}=lastStream;
  const {radius,count,visible}=scene.spotInfo(model.id);
  text('#spotCount',count+' visible');
  $('#spotHidden').hidden=visible;
  text('#spotName',model.name);
  $('#spotName').title=model.name;
  $('#spotMode').hidden=!!model.demo;
  const slider=$('#spotSize');
  const percent=spotPercent(model.spotSize);
  slider.value=percent;
  slider.style.setProperty('--pct',(percent-slider.min)/(slider.max-slider.min)*100+'%');
  slider.setAttribute('aria-valuetext',percent+'%, '+radius.toFixed(1)+' m radius');
  text('#spotValue',percent+'%');
  text('#stream',error || radius.toFixed(1)+' m radius');
  $('#stream').title=resident+' detailed · '+total+' local tiles';
}
// Update the GPU immediately. Only fetch local detail after the drag settles.
// Leave the rest of the workspace interactive during the background update.
function queueSpotDetail() {
  if(!tileStatus?.overviewUrl)return;
  clearTimeout(detailTimer);
  const version=++detailVersion;
  text('#spotLoading','');
  detailTimer=setTimeout(async()=>{
    try {
      await scene.refreshDetail((p,n,total)=>{
        if(version===detailVersion)text('#spotLoading',total?'Local tiles '+n+' / '+total:'');
      });
    } catch (err) {
      notify(err.message||'Could not update the local map.',0);
    } finally {
      if(version===detailVersion)text('#spotLoading','');
    }
  },200);
}
async function renderTiles(result,offset) {
  if(!result.tiles.length)scene.clearTiles();
  else await scene.loadTiles(result.tiles,(p,completed,target)=>progress('Rendering tiles',offset+(1-offset)*p,
    (completed??Math.round(p*result.tiles.length))+' / '+(target??result.tiles.length)+' tiles'),result.clip,result.overviewUrl);
  updateTiles(result);
  if(result.partial)notify(result.missing?result.missing+' tiles or indexes are missing from local storage.':'Only part of this area is available locally.',5500);
}
function saveLayers() {
  try {
    localStorage.setItem(cacheKey,model.id);
    if(!model.demo)localStorage.setItem(layerKey,packWorkspace(state));
  } catch {
    notify('Browser storage is unavailable. Layer changes will last for this session.');
  }
}
function drawTree() {
  const tree=$('#modelLayers');
  if(tree)renderLayers(tree,state,layerAction);
}
function activeHeader() {
  $('#emptyScene').hidden=true;
  model=state.models.find(item=>item.id===state.activeId);
  const extra=state.models.length-1;
  $('#panel').classList.toggle('multi',extra>0);
  text('#filename',model.name+(extra?'  +'+extra:''));
  $('#filename').title=model.name+' · '+elementCount(model.count);
  $('#sample').hidden=!model.demo;
  for(const b of $$('[data-spot]'))pressed(b,b.dataset.spot===(model.wholeSpot?'whole':'main'));
  document.title=model.name+' — EchoBIM Site';
  $('#export').hidden=!!model.demo;
  if(!model.demo) {
    $('#export').href='/api/models/'+model.id+'/source.frag';
    $('#export').download=model.name.replace(/\.(ifc|frag)$/i,'')+'.frag';
    $('#export').title='Save '+model.name+' as Frag';
    text('#export span',size(model.fragBytes));
  }
  drawTree();
  coords();
  saveLayers();
}
function align() {
  scene.alignModels(state);
  activeHeader();
  spotControls();
}
function emptyScene() {
  state={models:[],groups:[],factor:2};
  model=null;
  coordinateLabels.update(null);
  tileStatus=null;
  exampleContext=false;
  box=false;
  scene.clear();
  scene.setVisible('grid',false);
  $('#layers').replaceChildren();
  $('#panel').classList.remove('multi');
  $('#sample').hidden=$('#export').hidden=$('#spotPanel').hidden=true;
  $('#emptyScene').hidden=false;
  text('#filename','Local models');
  $('#filename').title='Open local models';
  text('#credit','');
  document.title='EchoBIM Site';
  try {
    localStorage.setItem(cacheKey,'empty');
    localStorage.removeItem(layerKey);
  } catch {notify('Browser storage is unavailable. The empty scene will last for this session.')}
}
function removeSelection(ids,permanent=false,cleanupPending=false) {
  return task(async()=>{
    const summary=ids.length+(ids.length===1?' model':' models')+
      (permanent?' deleted from the local library.':' removed from the scene. Local files kept.');
    if(permanent) {
      coordinateLabels.forget(ids);
      library=library.filter(m=>!ids.includes(m.id));
      // A demo can be open while the previous project is still restorable.
      if(model?.demo) {
        const previous=readSnapshot();
        if(previous?.models?.length) {
          previous.models=previous.models.filter(m=>!ids.includes(m.id));
          if(ids.includes(previous.activeId))previous.activeId=previous.models[0]?.id;
          try {localStorage.setItem(layerKey,JSON.stringify(previous))}catch{}
        }
      }
    }
    if(removeModels(state,ids)) {
      if(!state.models.length)emptyScene();
      else {
        scene.clearTiles();
        align();
        updateTiles(null);
        scene.fit(state.models.length>1?'all':'model');
        try {await loadContext()}
        catch(error){return notify(summary+' '+error.message,0)}
      }
    }
    notify(summary+(cleanupPending?' Some cache files could not be cleared.':''),cleanupPending?0:5000);
  });
}
function manage(initial,selectedIds,chooseOnly=false) {
  if(busy)return;
  manageModels({state,initial,selectedIds,chooseOnly,dialog,post,loadLibrary:()=>get('/api/models'),
    compare:ids=>coordinateLabels.compare(ids),
    add:items=>task(()=>openModels(items)),remove:removeSelection});
}
click('manageLayers',()=>manage(!model||model.demo?'library':'scene'));
click('manageLibrary',()=>manage('library'));
click('openLibrary',()=>manage('library'));
function layerAction(type,data) {
  if(busy)return;
  if(type==='add')return manage('library');
  if(type==='manage')return manage('scene',data.ids);
  if(type==='remove')return removeSelection([data.id]);
  updateLayers(state,type,data);
  if(type==='activate'){
    return layerActionFocus(data.id);
  }
  scene.syncLayers(state);
  coordinateLabels.visibility();
  spotControls();
  saveLayers();
  if(!('opacity' in data))drawTree();
}
async function place(anchor,factor,mode='offline',offset=0,item=model,confirm=false) {
  progress(mode==='download'?'Checking CSDI coverage':'Reading local maps',offset);
  const preview=!!item.provisional&&!confirm;
  const body={id:item.id,models:state.models.map(m=>m.id),anchor,factor,mode,preview};
  const result=await post('/api/tiles',JSON.stringify(body),offset,(1-offset)*.64);
  const wasPlaced=!!item.anchor;
  item.anchor=anchor;
  if(confirm) {
    delete item.provisional;
    resolvePlacements(state.models);
  }
  state.factor=factor;
  exampleContext=false;
  scene.clearTiles();
  align();
  if (!wasPlaced || confirm)scene.fit();
  updateTiles(null);
  if(model.demo)text('#credit','Synthetic building');
  await renderTiles(result,offset+(1-offset)*.64);
  if(!result.tiles.length)notify(mode==='download'?'CSDI returned no tiles for this area.':'No matching local tiles. Add a local tileset or download missing tiles.');
  if(model.demo)text('#credit','Synthetic building · '+(result.tiles.length?result.credit:'No site context'));
}
async function example(factor,initial=false) {
  state.factor=factor;
  coords();
  if(initial)await renderTiles(model,.72);
  else await renderTiles({...model,clip:coverage(state.models,factor).clip},.64);
}
function unplaced() {
  notify(model.suggestedAnchor?'Check the conflicting CRS in Edit before combining this model.':
    'This model is shown separately. Set its HK1980 position in Edit to align it with other layers.',9000);
  if(mobile.matches)$('main').classList.remove('closed');
}
async function loadContext() {
  if(model.demo)return example(state.factor,true);
  const located=model.anchor?model:state.models.find(item=>item.anchor);
  if(located)await place(located.anchor,state.factor,'offline',.72,located);
  if(!model.anchor){
    if(!located)setLayer('grid',true);
    unplaced();
  } else if(state.models.some(m=>!m.anchor)){
    notify('Unplaced models are shown separately. Select a model name and use Edit to set its grid coordinates.');
  } else if(state.models.some(m=>m.provisional)){
    const count=state.models.filter(m=>m.provisional).length;
    notify(count+' layer'+(count===1?'':'s')+' on a shared grid preview. Verify draft coordinates in Edit.',8500);
  }
}

// Build each new mesh once. Commit the collection only after there is at least
// one usable model, then issue one local tile lookup for the whole batch.
async function openModels(items,{restore,solo=false,offset=0,failures=[],skipped=[]}={}) {
  const demo=items[0]?.demo;
  const replace=!!(demo||model?.demo||solo||restore||!model);
  const next=replace
    ? {models:[],groups:restore?.groups||[],factor:restore?.factor||items[0]?.factor||2,mapOffset:restore?.mapOffset}
    : {...state,models:[...state.models]};
  const total=items.length+failures.length+skipped.length;
  const added=[];
  for (const [i,item] of items.entries()) {
    const existing=next.models.find(m=>m.id===item.id);
    if(existing) {
      // A fresh IFC upload can fill in a legacy Frag's missing reference.
      if(item.coordinates)existing.coordinates=item.coordinates;
      continue;
    }
    const base=item.demo?'/api/demo/':'/api/models/'+item.id+'/';
    try {
      await scene.loadModel({...item,manifestUrl:base+'model.json',geometryUrl:base+'geometry.bin'},
        p=>progress('Drawing model',offset+(.72-offset)*(i+p)/items.length,item.name+' · '+elementCount(item.count)));
      next.models.push({visible:true,opacity:1,groupId:'',wholeSpot:false,spotSize:100,...item});
      added.push(item);
    } catch(e) {
      failures.push({name:item.name,error:e});
    }
  }
  if(!added.length) {
    if(failures.length)return reportFiles(total,failures,skipped);
    layerActionFocus(items[0].id);
    return;
  }
  resolvePlacements(next.models);
  const preferred=restore?.activeId||added.find(m=>m.anchor)?.id||added[0].id;
  next.activeId=next.models.find(m=>m.id===preferred)?.id||next.models[0].id;
  state=next;
  exampleContext=!!demo;
  box=false;
  scene.clearTiles();
  align();
  if(replace)layers();
  updateTiles(null);
  if(replace)scene.view('iso');
  scene.fit(state.models.length>1?'all':'model');
  if(!failures.some(f=>f.error.code==='LOCAL_ACCESS')) {
    try{await loadContext()}
    catch(error){
      if(!failures.length)throw error;
      return reportFiles(total,failures,skipped,error);
    }
  }
  if(failures.length)reportFiles(total,failures,skipped);
}
function layerActionFocus(id) {
  state.activeId=id;
  align();
  scene.fit();
  if(!model.anchor)unplaced();
  else if(!model.visible || !model.opacity || state.groups.some(g=>g.id===model.groupId && (!g.visible||!g.opacity)))
    notify('This model is hidden. Check its visibility and group opacity.');
  else $('#notice').hidden=true;
}
function download() {
  if(!model.anchor)return settings();
  const a=model.anchor;
  const [west,south,east,north]=coverage(state.models,state.factor).envelope;
  dialog('Download missing tiles',
    '<p>Send the selected HK1980 extent to CSDI and request missing public tile data from LandsD. Model files, names and elevation stay on this device.</p>'+
    '<div class="summary">Easting &nbsp; '+number(west,2)+' – '+number(east,2)+' m<br>Northing &nbsp; '+number(south,2)+' – '+number(north,2)+' m</div>'+
    (model.demo?'<p>This example uses a synthetic position. Downloading will replace its surroundings with actual map data.</p>':'')+
    '<footer><button data-cancel>Cancel</button><button class="primary" id="confirm">Download tiles</button></footer>');
  click('confirm',()=>{$('#modal').close();task(()=>place(a,state.factor,'download'))});
}
click('edit',settings);
click('fetch',download);
click('refresh',()=>model.anchor?task(()=>place(model.anchor,state.factor)):settings());
click('extent',()=>{box=!box;showBounds()});
for(const button of $$('[data-spot]'))button.onclick=()=>{
  const whole=button.dataset.spot==='whole';
  if(busy || !model || whole===model.wholeSpot)return;
  model.wholeSpot=whole;
  align();
  scene.fit();
  queueSpotDetail();
};
function setSpotSize(percent) {
  if(busy || !model || percent===model.spotSize)return;
  model.spotSize=spotPercent(percent);
  scene.resizeSpot(model);
  spotControls();
  saveLayers();
  queueSpotDetail();
}
$('#spotSize').oninput=e=>setSpotSize(e.target.valueAsNumber);
click('spotReset',()=>setSpotSize(100));
for(const button of $$('[data-factor]'))button.onclick=()=>{
  const factor=Number(button.dataset.factor);
  if(!model.anchor){if(state.models.some(m=>m.anchor))return settings();state.factor=factor;coords();saveLayers();return}
  if(factor===state.factor && !exampleContext)return;
  task(async()=>{
    if(exampleContext)await example(factor);
    else await place(model.anchor,factor);
    box=true;showBounds();
    scene.fit('all');
  });
};
function pick(input,menu) {
  const open=menu.hidden;
  closePopovers();
  input.setAttribute('aria-expanded',String(open));
  menu.hidden=!open;
  return open;
}
async function showCatalog() {
  if(!pick($('#picker'),$('#projects')))return;
  try{
    library=await get('/api/models');
    const list=$('#catalog');
    list.replaceChildren();
    if(model?.demo && readSnapshot()?.models?.length){
      const previous=document.createElement('button');
      previous.innerHTML=icon('layers')+'Restore model layers';
      previous.onclick=()=>task(()=>restoreScene(library));
      list.append(previous);
    }
    for(const item of [...library,{id:'demo',name:'Harbour Towers · Example'}]){
      const row=document.createElement('div');
      row.className='model-entry';
      const included=state.models.some(m=>m.id===item.id);
      const entry=document.createElement('button');
      entry.innerHTML=icon(included?'target':item.id==='demo'?'cube':'plus')+'<span></span>';
      entry.querySelector('span').textContent=item.name;
      entry.title=(included?'Focus ':item.id==='demo'?'Open ':'Add ')+item.name;
      pressed(entry,item.id===model?.id);
      entry.onclick=()=>task(async()=>{
        if(included)layerActionFocus(item.id);
        else await openModels([item.id==='demo'?await get('/api/demo'):item]);
      });
      row.append(entry);
      if(model && !model.demo && item.id!=='demo' && (state.models.length>1||!included)){
        const alone=document.createElement('button');
        alone.className='solo';
        alone.textContent='Open alone';
        alone.title='Replace the scene with '+item.name;
        alone.onclick=()=>task(()=>openModels([item],{solo:true}));
        row.append(alone);
      }
      list.append(row);
    }
  }catch(e){notify(e.message)}
}
click('picker',showCatalog);
click('browse',()=>{closePopovers();$('#file').click()});
function importFiles(input) {
  const files=Array.from(input);
  if(!files.length)return;
  return task(async()=>{
    const ready=[],failures=[],skipped=[];
    for(const [index,file] of files.entries()){
      const offset=.50*index/files.length;
      progress('Reading local files',offset,(index+1)+' / '+files.length+' · '+file.name);
      try{
        if(!/\.(ifc|frag)$/i.test(file.name))throw Error('Choose an IFC or Frag model.');
        if(!file.size||file.size>512*1024*1024)throw Error('Choose a non-empty model up to 512 MiB.');
        const result=await post('/api/import?name='+encodeURIComponent(file.name),file,offset,.50/files.length);
        ready.push(result);
      }catch(error){
        failures.push({name:file.name,error});
        if(error.code==='LOCAL_ACCESS'){
          for(const remaining of files.slice(index+1))skipped.push(remaining.name);
          break;
        }
      }
    }
    if(!ready.length)return reportFiles(files.length,failures,skipped);
    await openModels(ready,{offset:.5,failures,skipped});
    if(!failures.length && ready.length===1 && ready[0].anchor && tileStatus?.tiles.length && !tileStatus.partial)
      notify((ready[0].cached?'Reused local cache':'Model ready')+' · '+elementCount(ready[0].count)+' · '+number((performance.now()-started)/1000,1)+' s');
  });
}
click('import',()=>$('#file').click());
$('#file').onchange=e=>{importFiles(e.target.files);e.target.value=''};
document.addEventListener('dragover',e=>{
  e.preventDefault();
  if(!busy && !$('#modal').open && e.dataTransfer.types.includes('Files'))$('#drop').hidden=false;
});
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('#drop').hidden=true});
document.addEventListener('drop',e=>{
  e.preventDefault();$('#drop').hidden=true;
  if(!$('#modal').open)importFiles(e.dataTransfer.files);
});
click('closepanel',()=>$('main').classList.add('closed'));
click('expand',()=>$('main').classList.remove('closed'));
if(mobile.matches)$('main').classList.add('closed');
mobile.onchange=e=>$('main').classList.toggle('closed',e.matches);
click('camera',()=>pick($('#camera'),$('#cameraMenu')));
click('coordMenuButton',()=>pick($('#coordMenuButton'),$('#coordMenu')));
for(const b of $$('[data-view]'))b.onclick=()=>{scene.view(b.dataset.view);closePopovers()};
function projection(name) {
  scene.setProjection(name);
  for(const b of $$('[data-projection]')){
    pressed(b,b.dataset.projection===name);
    if(b.dataset.projection===name)text('#cameraName',b.textContent);
  }
  closePopovers();
}
for(const b of $$('[data-projection]'))b.onclick=()=>projection(b.dataset.projection);
click('zoomIn',()=>scene.zoom(1.25));
click('zoomOut',()=>scene.zoom(.8));
click('fit',()=>scene.fit('model'));
click('fitAll',()=>scene.fit('all'));
click('home',()=>{projection('perspective');scene.view('iso');scene.fit('model')});
click('compass',()=>scene.view('top'));
click('full',async()=>{
  try{
    if(document.fullscreenElement)await document.exitFullscreen();
    else if($('#viewport').requestFullscreen)await $('#viewport').requestFullscreen();
    else $('main').classList.toggle('closed');
  }catch{notify('Full screen is unavailable in this browser.')}
});
document.onfullscreenchange=()=>{
  const full=!!document.fullscreenElement;
  $('#full').title=full?'Exit full screen':'Full screen';
  $('#full').setAttribute('aria-label',$('#full').title);
};
document.addEventListener('pointerdown',e=>{
  if(!e.target.closest('#picker,#camera,#coordMenuButton,.popover'))closePopovers();
  if(mobile.matches && e.target.closest('#canvas'))$('main').classList.add('closed');
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape')closePopovers();
  if($('#modal').open || e.metaKey || e.ctrlKey || e.altKey || e.target.matches('input,select,textarea'))return;
  if(e.key==='?')$('#help').click();
  if(e.target!==$('#canvas') && ['f','t','i','n','+','=','-'].includes(e.key.toLowerCase())) {
    $('#canvas').focus();
    $('#canvas').dispatchEvent(new KeyboardEvent('keydown',{key:e.key}));
    e.preventDefault();
  }
});
click('help',()=>dialog('Using EchoBIM Site',
  '<p>Coordinates beside the camera marks the base centre. Open its arrow and select Choose… to compare models or All visible to follow all visible layers. Active returns to the focused model. Point at a comparison label to trace its marker. Scroll the list when space is tight.</p>'+
  '<p>Toggle Revit / IFC, HK1980 and rotation independently. X is the source axis and N is grid north. Positive angles run counterclockwise from grid east. Δ shows the change since import. Set Revit reference changes the active model’s readout only.</p>'+
  '<p>Choose Layers → Manage to select models, groups or search results. Shift-click selects a range. Download Frag creates one ZIP. Remove keeps files in the local library. Local library also lets you add several models together or permanently delete local copies.</p>'+
  '<p>Click a section heading to fold it. Use the double chevron in Site setup to collapse or expand all sections.</p>'+
  '<p>Lowest point includes basements and piles. Open IFC levels to see the original floor heights. The ≈ symbol identifies a draft layer previewed against a matching project grid. Verify it in Coordinates → Edit. LandsD tiles → Align moves the map only.</p>'+
  '<p>Add IFC or compressed Frag 3.x files together by dropping them into the view. Select a layer name to focus its spotlight, coordinates and Frag export. Use Open alone in the top menu for a separate scene.</p><p>Create a folder with New group. Drag a model onto it or use the model menu. Group opacity multiplies the member’s own opacity. Models without grid coordinates stay separate until placed.</p>'+
  '<p>Coverage scales each side of the rotated footprint. Use Extent to preview it. App cache uses the desktop tile cache. Web cache and Local files use the web workspace and tiles folder. Only Download missing tiles contacts CSDI for tile-based batch access.</p>'+
  '<p>Every visible, placed model has a spotlight. Hide a layer or group to hide its circles. Select a model name in Layers to adjust its Size or reset to 100%. Main body focuses on the building or cluster. Whole model includes the site. Each model remembers both settings. Press F to centre the view on the selected model.</p>'+
  [['Orbit','Drag'],['Pan','Shift + drag'],['Zoom','Scroll or pinch'],['Fit model','F'],['Isometric / Top / Front','I / T / N']].map(([k,v])=>'<div class="row shortcut">'+k+'<kbd>'+v+'</kbd></div>').join('')+
  '<p>For offline use, place georeferenced LandsD ZIPs or unpacked tilesets in the local tiles folder. Open the model again or reload tiles.</p>'));
click('about',()=>dialog('EchoBIM Site 0.6.1',
  '<p>Local IFC and Frag viewer for Hong Kong 1980 Grid. Models, placements and cached maps are stored on this device.</p>'+
  '<p>Harbour Towers is an illustrative example. Verify model units, site coordinates and elevation against project control points before relying on a placement.</p>'+
  '<p>Node.js · Three.js · That Open Fragments · web-ifc</p><a href="/LICENSE" target="_blank" rel="noopener">License</a><a href="/THIRD_PARTY.md" target="_blank" rel="noopener">Third-party notices</a>'));
function cameraChange(view){
  const {heading,scale}=view;
  coordinateLabels?.project(view);
  $('#dial').setAttribute('transform','rotate('+(-heading)+' 30 30)');
  if(!(scale>0))return;
  const aim=scale*85,base=Math.pow(10,Math.floor(Math.log10(aim)));
  const length=[5,2,1].find(v=>v*base<=aim)*base;
  text('#scale span',length>=1000?length/1000+' km':length>=1?length+' m':Math.round(length*100)+' cm');
  $('#scale div').style.width=(length/scale)+'px';
}
function readSnapshot(){
  try{return JSON.parse(localStorage.getItem(layerKey))}catch{return null}
}
async function restoreScene(saved){
  const restore=restoreWorkspace(saved,readSnapshot());
  if(restore.models.length)await openModels(restore.models,{restore});
  else await openModels([await get('/api/demo')]);
}
try {
  scene=createScene($('#canvas'),cameraChange,streamStatus);
  coordinateLabels=installCoordinates({dialog,scene,notify,close:closePopovers,
    getState:()=>state,choose:ids=>manage('scene',ids,true),
    load:id=>get('/api/models/'+id+'/coordinates')});
  refreshMapAdjust=installMapAdjust({dialog,scene,getState:()=>state,save:()=>{saveLayers();queueSpotDetail()}});
  await task(async()=>{
    progress('Opening local workspace',0);
    const saved=await get('/api/models');
    let id;
    try{id=localStorage.getItem(cacheKey)}catch{}
    const last=saved.find(m=>m.id===id);
    if(id==='empty')emptyScene();
    else if(id!=='demo' && readSnapshot()?.models?.length)await restoreScene(saved);
    else await openModels([last||await get('/api/demo')]);
  });
} catch(error) {
  enable();
  notify('3D view requires WebGL 2. Check browser graphics acceleration. '+error.message,0);
}
