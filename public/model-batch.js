import {icon} from './icons.js';
import {sceneStyle} from './workspace.js';

const $=id=>document.getElementById(id);
const count=n=>n+' model'+(n===1?'':'s');
const size=n=>n>=1073741824?(n/1073741824).toFixed(2)+' GB':n>=1048576?
  (n/1048576).toFixed(1)+' MB':Math.ceil(n/1024)+' KB';

function node(tag,css,text) {
  const el=document.createElement(tag);
  if(css)el.className=css;
  if(text!==undefined)el.textContent=text;
  return el;
}

function checkState(box,items,selected) {
  let n=0;
  for(const m of items)if(selected.has(m.id))n++;
  box.checked=n>0 && n===items.length;
  box.indeterminate=n>0 && n<items.length;
  box.disabled=!items.length;
}

// Layer selection never mutates the visible model or its placement. Use
// separate sets for the two scopes so a scene selection cannot become a
// permanent deletion simply by switching to the library.
export function manageModels({state,initial,dialog,loadLibrary,post,remove,add,selectedIds=[],compare,chooseOnly=false}) {
  const modal=$('modal');
  const sceneModels=state.models.filter(m=>!m.demo);
  const current=new Map(sceneModels.map(m=>[m.id,m]));
  const folders=new Map(state.groups.map(g=>[g.id,g]));
  const selections={scene:new Set(selectedIds),library:new Set()};
  let scope,selected,items,shown,checks,folderChecks,library,reading,previous,working=false;
  const inLibrary=()=>scope==='library';
  const inScene=m=>current.has(m.id);
  const visible=m=>{
    const layer=current.get(m.id);
    if(!layer)return false;
    return sceneStyle(layer,folders.get(layer.groupId),current.get(state.activeId)).visible;
  };
  const compareAction=compare?'<button id="batchCompare"'+(chooseOnly?' class="primary"':'')+'>'+
    icon('axes')+(chooseOnly?'Show labels':'Compare coordinates')+'</button>':'';
  dialog(chooseOnly?'Compare coordinates':'Manage layers',
    '<div id="batch">'+
      '<div id="batchChoose">'+
        (chooseOnly?'<p>Choose models in this scene. Labels follow layer and group visibility.</p>':
        '<div class="segments" role="group" aria-label="Model source">'+
          '<button id="batchScene">In scene ('+sceneModels.length+')</button>'+
          '<button id="batchLibrary">Local library</button>'+
        '</div>')+
        '<div class="batch-filters">'+
          '<div>'+icon('search')+'<input type="search" id="batchSearch" placeholder="Find model or group" aria-label="Find model or group" autocomplete="off"></div>'+
          '<select id="batchFilter" aria-label="Filter models"></select>'+
        '</div>'+
        '<div class="batch-line batch-head"><label><input type="checkbox" id="batchAll"><span id="batchMatches"></span></label>'+
          '<div><button id="batchInvert" title="Invert selection within the filter">Invert</button>'+
          '<button id="batchClear">Clear selection</button></div></div>'+
        '<div id="batchList" role="group" aria-label="Models"></div>'+
        '<div class="batch-line batch-summary"><span id="batchTotal" aria-live="polite"></span><span id="batchBytes"></span></div>'+
        '<div id="batchMessage" role="status"></div>'+
        '<small class="batch-hint">Shift-click to select a range. Filters keep earlier selections.</small>'+
        '<footer>'+(chooseOnly?'<button data-cancel>Cancel</button>'+compareAction:
          '<button id="batchRemove"></button>'+compareAction+
          '<button id="batchDownload">'+icon('download')+'Download Frag</button>'+
          '<button id="batchAdd" class="primary">'+icon('plus')+'Add to scene</button>')+'</footer>'+
      '</div>'+
      (chooseOnly?'':'<div id="batchConfirm" hidden><p id="removeNote"></p><ul id="removeNames"></ul>'+
        '<footer><button id="cancelRemove">Cancel</button><button id="confirmRemove"></button></footer></div>')+
    '</div>');
  const panel=$('batch');
  const live=()=>panel.isConnected && modal.open;
  const search=$('batchSearch'),filter=$('batchFilter'),list=$('batchList');
  const download=$('batchDownload'),removeButton=$('batchRemove'),addButton=$('batchAdd');
  const message=$('batchMessage'),compareButton=$('batchCompare');
  function picked() { return items.filter(m=>selected.has(m.id)); }
  function paint() {
    const set=picked(),outside=set.length-shown.filter(m=>selected.has(m.id)).length;
    checkState($('batchAll'),shown,selected);
    for(const [input,group] of folderChecks)checkState(input,group,selected);
    for(const box of checks)box.checked=selected.has(box.dataset.id);
    $('batchMatches').textContent=shown.length===items.length?'Select all ('+items.length+')':'Select matches ('+shown.length+')';
    $('batchTotal').textContent=set.length+' selected'+(outside?' · '+outside+' outside filter':'');
    $('batchClear').disabled=!set.length;
    $('batchInvert').disabled=!shown.length;
    if(compareButton) {
      compareButton.hidden=inLibrary();
      compareButton.disabled=inLibrary() || !set.length || working;
      compareButton.title='Show coordinate labels for '+count(set.length);
    }
    if(chooseOnly) {
      const hidden=set.filter(m=>!visible(m)).length;
      $('batchBytes').textContent=hidden?hidden+' hidden':'';
      return;
    }
    $('batchBytes').textContent=size(set.reduce((sum,m)=>sum+(m.fragBytes||0),0));
    const toAdd=set.filter(m=>!inScene(m));
    addButton.disabled=!toAdd.length || working;
    addButton.title=toAdd.length?'Add '+count(toAdd.length)+' to this scene':'Choose models outside this scene';
    download.disabled=removeButton.disabled=!set.length || working;
    download.title='Download '+count(set.length)+' as separate Frag files in one ZIP';
  }
  function selectMany(rows,value) {
    for(const item of rows) {
      if(value ?? !selected.has(item.id))selected.add(item.id);
      else selected.delete(item.id);
    }
    message.textContent='';
    paint();
  }
  function draw() {
    previous=null;
    const query=search.value.trim().toLowerCase();
    const type=filter.value;
    const groups=new Map([...folders.keys()].map(id=>[id,[]]));
    groups.set('',[]);
    for(const m of items) {
      const group=folders.get(current.get(m.id)?.groupId);
      if(query && !(m.name+' '+(group?.name||'')).toLowerCase().includes(query))continue;
      if(type==='visible' && !visible(m) || type==='hidden' && visible(m) ||
         type==='loaded' && !inScene(m) || type==='other' && inScene(m) ||
         (type==='ifc'||type==='frag') && !m.name.toLowerCase().endsWith('.'+type))continue;
      groups.get(group?.id||'').push(m);
    }
    checks=[]; folderChecks=[]; shown=[];
    const fragment=document.createDocumentFragment();
    for(const [key,rows] of groups) {
      if(!rows.length)continue;
      if(key || (folders.size && !inLibrary())) {
        const label=node('label','batch-group');
        const box=node('input');
        box.type='checkbox';
        box.dataset.group=key;
        box.onchange=()=>{previous=null;selectMany(rows,box.checked)};
        folderChecks.push([box,rows]);
        const text=folders.get(key)?.name||'Ungrouped';
        label.append(box,node('strong','',text),node('span','',rows.length));
        fragment.append(label);
      }
      for(const m of rows) {
        const label=node('label','batch-model');
        const box=node('input');
        box.type='checkbox';
        box.dataset.id=m.id;
        box.setAttribute('aria-label',m.name);
        const i=shown.push(m)-1;
        checks.push(box);
        box.onclick=e=>{
          const start=e.shiftKey && previous!==null?previous:i;
          previous=i;
          selectMany(shown.slice(Math.min(i,start),Math.max(i,start)+1),box.checked);
        };
        const title=node('span','batch-name',m.name);
        title.title=m.name;
        label.append(box,title);
        if(inLibrary() && inScene(m))label.append(node('small','batch-in','In scene'));
        if(!inLibrary() && !visible(m))label.append(node('small','batch-hidden','Hidden'));
        if(!chooseOnly)label.append(node('span','batch-size',size(m.fragBytes||0)));
        fragment.append(label);
      }
    }
    if(!shown.length)fragment.append(node('p','batch-empty',items.length?'No models match this filter.':
      inLibrary()?'Import IFC or Frag files to build your library.':'Select models from the local library to start a scene.'));
    if(inLibrary() && library && !items.length) {
      const open=node('button','outline','Import files');
      open.onclick=()=>{modal.close();$('file').click()};
      fragment.append(open);
    }
    list.replaceChildren(fragment);
    list.scrollTop=0;
    paint();
  }
  async function changeScope(next) {
    if(working)return;
    scope=next;
    selected=selections[scope];
    if(!chooseOnly) {
      $('batchScene').setAttribute('aria-pressed',String(!inLibrary()));
      $('batchLibrary').setAttribute('aria-pressed',String(inLibrary()));
      removeButton.innerHTML=inLibrary()?icon('trash')+'Delete…':icon('minus')+'Remove…';
      removeButton.title=inLibrary()?'Delete from local library':'Remove from scene';
      addButton.hidden=!inLibrary();
      download.classList.toggle('primary',!inLibrary());
    }
    search.value='';
    filter.replaceChildren(new Option('All models','all'));
    const filters=inLibrary()?[['Not in scene','other'],['In scene','loaded']]:[['Visible','visible'],['Hidden','hidden']];
    for(const [name,key] of [...filters,['IFC files','ifc'],['Frag files','frag']])filter.add(new Option(name,key));
    message.textContent='';
    items=inLibrary()?library||[]:sceneModels;
    draw();
    if(inLibrary() && !library) {
      list.textContent='Reading local library…';
      try {
        reading??=loadLibrary();
        library=await reading;
        if(!live())return;
        $('batchLibrary').textContent='Local library ('+library.length+')';
        if(inLibrary()){items=library;draw()}
      } catch(e) {
        reading=null;
        if(live() && inLibrary()){draw();message.textContent=e.message}
      }
    }
  }
  search.oninput=filter.onchange=draw;
  $('batchAll').onchange=e=>{previous=null;selectMany(shown,e.target.checked)};
  $('batchInvert').onclick=()=>{previous=null;selectMany(shown,null)};
  $('batchClear').onclick=()=>{selected.clear();previous=null;message.textContent='';paint()};
  if(compareButton)compareButton.onclick=()=>{
    const ids=picked().map(m=>m.id);
    if(inLibrary() || working || !ids.length)return;
    modal.close();
    compare(ids);
  };
  panel.onkeydown=e=>{
    if(modal.hasAttribute('aria-busy'))return;
    if(!chooseOnly && e.key==='Escape' && !$('batchConfirm').hidden) {
      e.preventDefault();
      cancelConfirm();
    } else if(!$('batchChoose').hidden) {
      if(e.target===search)return;
      if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='a') {
        e.preventDefault();
        previous=null;
        selectMany(shown,true);
      } else if(!chooseOnly && e.key==='Delete' && !removeButton.disabled) {
        e.preventDefault();
        removeButton.click();
      }
    }
  };
  if(chooseOnly) {
    changeScope('scene');
    return;
  }
  $('batchScene').onclick=()=>changeScope('scene');
  $('batchLibrary').onclick=()=>changeScope('library');
  addButton.onclick=()=>{
    const models=picked().filter(m=>!inScene(m));
    if(!models.length)return;
    modal.close();
    add(models);
  };
  download.onclick=async()=>{
    const ids=picked().map(m=>m.id);
    working=true;
    paint();
    message.textContent='Preparing ZIP…';
    try {
      const {url}=await post('/api/frag-zip',JSON.stringify({ids}),0,0);
      const anchor=document.createElement('a');
      anchor.href=url;
      anchor.download='EchoBIM-Fragments.zip';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      message.textContent='ZIP download requested for '+count(ids.length)+'.';
    } catch(e) {message.textContent=e.message}
    finally { working=false;if(live())paint(); }
  };
  function cancelConfirm() {
    $('batchChoose').hidden=false;
    $('batchConfirm').hidden=true;
    $('dialogtitle').textContent='Manage layers';
    removeButton.focus();
  }
  $('cancelRemove').onclick=cancelConfirm;
  removeButton.onclick=()=>{
    const rows=picked(),permanent=inLibrary();
    if(!rows.length)return;
    $('batchChoose').hidden=true;
    $('batchConfirm').hidden=false;
    $('dialogtitle').textContent=(permanent?'Delete ':'Remove ')+count(rows.length)+'?';
    $('removeNote').textContent=permanent?
      'This permanently deletes the selected Frag files, cached geometry and placements from the local library and removes their layers. Original files and map tiles stay on disk.':
      'Remove these layers from this scene? You can add them again from the local library.';
    $('removeNames').replaceChildren(...rows.map(m=>node('li','',m.name)));
    const button=$('confirmRemove');
    button.textContent=permanent?'Delete permanently':'Remove from scene';
    button.className=permanent?'batch-danger':'primary';
    $('cancelRemove').focus();
    button.onclick=async()=>{
      const dismiss=$('dismiss'),cancel=$('cancelRemove');
      modal.setAttribute('aria-busy','true');
      button.disabled=cancel.disabled=dismiss.disabled=true;
      button.textContent=permanent?'Deleting…':'Removing…';
      try {
        let cleanupPending=false;
        if(permanent) {
          const result=await post('/api/models/remove',JSON.stringify({
            ids:rows.map(m=>m.id),versions:rows.map(m=>m.updated),confirm:'delete-local-models'
          }),0,0);
          cleanupPending=result.cleanupPending;
        }
        if(live())modal.close();
        remove(rows.map(m=>m.id),permanent,cleanupPending);
      } catch(e) {
        if(live()){cancelConfirm();message.textContent=e.message}
      } finally {
        modal.removeAttribute('aria-busy');
        button.disabled=cancel.disabled=dismiss.disabled=false;
      }
    };
  };
  changeScope(initial);
}
