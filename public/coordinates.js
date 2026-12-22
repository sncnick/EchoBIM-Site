import {Vector4} from 'three';
import {coordinateComparison} from './coordinate-compare.js';
import {icon} from './icons.js';
import {coordinateValues,degrees} from './coordinate-values.js';

const $=id=>document.getElementById(id);
const modes=['source','grid','rotation'];
const labels={source:'coordSource',grid:'coordGrid',rotation:'coordRotation'};
const sources={base:'Project base point',building:'IFC building',site:'IFC site',export:'IFC export',manual:'Revit reference'};
const key='echobim-site:coordinates-v1';
const refKey=id=>key+':'+id;
const num=n=>(Math.abs(n)<.0005?0:n).toFixed(3);
const deg=n=>(Math.abs(n)<.005?0:n).toFixed(2)+'°';
const signed=n=>(n>=.005?'+':'')+deg(n);
function read(k) {
  try {return JSON.parse(localStorage.getItem(k))}catch{return null}
}
function valid(ref) {
  return ref?.xyz?.length===3 && Array.isArray(ref.xyz) && ref.xyz.every(Number.isFinite) && Number.isFinite(ref.angle);
}
function numbers(names,xyz) {
  return '<div class="coord-values">'+xyz.map((v,i)=>'<span><b>'+names[i]+'</b>'+num(v)+'</span>').join('')+'</div>';
}
function line(id,symbol,title,detail,values='') {
  $(id).innerHTML='<div>'+icon(symbol)+'<strong>'+title+'</strong><span>'+detail+'</span></div>'+values;
}

export function installCoordinates({dialog,scene,load,notify,close,getState,choose}) {
  const overlay=$('coordOverlay'),card=$('coordCard'),tools=$('coordTools');
  const toggle=$('coordToggle'),buttons=[...$('coordMenu').querySelectorAll('[data-coord]')];
  const saved=read(key);
  const selected=new Set(modes.filter(k=>Array.isArray(saved?.selected) && saved.selected.includes(k)));
  if(!selected.size)for(const k of modes)selected.add(k);
  const comparison=coordinateComparison();
  const refs=new Map(),pending=new Set(),failed=new Set();
  let scope=['chosen','all'].includes(saved?.scope)?saved.scope:'active';
  let ids=new Set(Array.isArray(saved?.ids)?saved.ids:[]);
  let on=saved?.on===true,item,manual,values,multi=false,shown=[],lastView,refreshFrame;
  function reference(id) {
    if(!refs.has(id)) {
      const ref=read(refKey(id));
      refs.set(id,valid(ref)?ref:null);
    }
    return refs.get(id);
  }
  // Only probe legacy caches as needed, in a small queue. Recheck the
  // current selection before starting more work after a model is hidden.
  function readSources() {
    if(!on || !item || item.demo || !(selected.has('source') || selected.has('rotation')))return;
    for(const m of multi?shown:[item]) {
      if(pending.size>=2)break;
      if(reference(m.id) || m.coordinates || failed.has(m) || pending.has(m))continue;
      pending.add(m);
      load(m.id).then(result=>{
        if(result)m.coordinates??=result;
        else failed.add(m);
      }).catch(()=>failed.add(m)).finally(()=>{
        pending.delete(m);
        if(on && item && !refreshFrame)refreshFrame=requestAnimationFrame(()=>{
          refreshFrame=null;
          if(on && item)render();
        });
      });
    }
  }
  function row(m,index) {
    const ref=reference(m.id);
    const v=coordinateValues(m,ref);
    const {kind,xyz,grid,orientation,delta,preview}=v;
    const origin=kind==='export' && m.coordinates?.revit?'Revit · IFC export':sources[kind];
    const reading=!m.coordinates && !ref && !failed.has(m);
    let html='';
    if(selected.has('grid')) {
      const label=preview?'Preview':!grid?'Unplaced':grid.method==='Manual placement'?'Manual':'';
      html+='<div class="compare-grid"><strong>HK1980</strong>'+
        (label?'<em>'+label+'</em>':'')+(grid?'<span>H <b>'+num(grid.height)+'</b> mPD</span>':'')+'</div>';
      if(grid)html+=numbers('EN',[grid.east,grid.north]);
    } else if(preview)html+='<div class="compare-grid"><em>Shared grid preview</em></div>';
    if(selected.has('rotation')) {
      const relative=orientation===null && kind!=='export';
      const angle=reading?'Reading…':orientation!==null?deg(orientation):relative?deg(v.angle):'Unplaced';
      html+='<div class="compare-angle">'+icon('angle')+(relative?'X / IFC X':'X / east')+' <b>'+angle+'</b>'+
        (!reading && delta!==null?'<span title="Change since import">Δ '+signed(delta)+'</span>':'')+'</div>';
    }
    if(selected.has('source')) {
      html+='<div class="compare-source"><strong>'+origin+'</strong><span>'+(reading?'Reading…':xyz?'m':'Unavailable')+'</span></div>';
      if(!reading && xyz)html+=numbers('XYZ',xyz);
    }
    return {m,index,anchor:scene.labelAnchor(m.id),angle:!reading && selected.has('rotation')?orientation??v.angle:null,html};
  }
  function visibleModels() {
    return getState().models.filter(m=>(scope==='all' || ids.has(m.id)) && scene.labelAnchor(m.id));
  }
  function visibility() {
    if(!item || item.demo || scope==='active')return;
    const visible=visibleModels();
    if(visible.length!==shown.length || visible.some((m,i)=>m!==shown[i]))render();
  }
  function render() {
    const show=!!item && on;
    tools.hidden=!item;
    toggle.setAttribute('aria-pressed',String(on));
    toggle.title=(on?'Hide':'Show')+' model coordinates';
    multi=!!item && !item.demo && scope!=='active';
    card.hidden=multi;
    if(multi)$('coordDrawing').style.display='none';
    for(const b of buttons) {
      const enabled=on && selected.has(b.dataset.coord);
      b.setAttribute('aria-pressed',String(enabled));
      $(labels[b.dataset.coord]).hidden=!enabled;
    }
    shown=multi?visibleModels():[];
    $('coordModels').hidden=!item || !!item.demo;
    for(const [id,mode] of [['coordActive','active'],['coordVisible','all'],['coordChoose','chosen']])
      $(id).setAttribute('aria-pressed',String(scope===mode));
    const count=scope==='chosen'?shown.length+' / '+ids.size+' visible':scope==='all'?shown.length+' visible':'';
    $('coordCount').textContent=count;
    const badge=$('coordBadge');
    badge.hidden=!multi || !show;
    badge.textContent=shown.length;
    if(!show || (multi && !shown.length))overlay.hidden=true;
    readSources();
    if(show && multi) {
      const order=new Map(getState().models.map((m,i)=>[m.id,i]));
      comparison.set(shown.map(m=>row(m,order.get(m.id))));
    } else comparison.set([]);
    if(!item)return;
    const m=item;
    const sample=m.demo;
    $('coordSetup').hidden=!!sample;
    values=coordinateValues(m,manual);
    const {kind,xyz,grid,orientation,delta,preview}=values;
    const sourceCrs=m.coordinates?.crs || m.suggestedAnchor?.sourceCrs;
    const info=sample?'Illustrative example only.':
      manual?'Using your Revit reference for this model.':
      kind==='base'?'Revit project base point identified in the IFC.':
      'No explicit Revit base point. Using '+sources[kind]+' coordinates. Set a reference to use Revit values.';
    $('coordInfo').textContent=multi?
      (shown.length?'E/N in metres · H in mPD. Δ is the rotation change since import.':'No selected models are visible. Check layer visibility and grid placement.')+
      ' Active model · '+m.name:info+(sourceCrs?' File CRS · '+sourceCrs:'');
    if(!show)return;
    if(multi){refreshProjection();return}
    $('coordName').textContent=m.name;
    const sourceTitle=sample?'Example model':kind==='export' && m.coordinates?.revit?'Revit · IFC export':sources[kind];
    const coords=sample?[0,0,0]:xyz;
    line('coordSource','axes',sourceTitle,coords?'m':pending.has(m)?'Reading…':'Unavailable',
      coords?numbers('XYZ',coords):'');
    const method=sample?'Example':preview?'Preview':!grid?'Unplaced':grid.method==='Manual placement'?'Manual':'EPSG:2326';
    line('coordGrid','grid','HK1980 grid',method,grid?numbers('ENH',[grid.east,grid.north,grid.height]):'');
    const status=orientation===null?(kind==='export'?'Unplaced':deg(values.angle)):deg(orientation);
    const north=values.trueNorth;
    line('coordRotation','angle',!grid && kind!=='export'?'X from IFC X':'X from grid east',status,
      (orientation===null?'':'<div class="coord-delta">Change since import <b>'+signed(delta)+'</b></div>')+
      (Number.isFinite(north)?'<div class="coord-delta">True N from IFC Y · CW <b>'+deg(north)+'</b></div>':''));
    const note=grid && selected.has('grid')?' · E/N m · H mPD':'';
    $('coordFoot').textContent='Base centre'+note+(!selected.has('grid') && preview?' · Preview':'');
    refreshProjection();
  }
  function save() {
    try {localStorage.setItem(key,JSON.stringify({on,selected:[...selected],scope,ids:[...ids]}))}catch{}
  }
  function compare(selection,mode='chosen') {
    if(mode==='chosen')ids=new Set(selection);
    scope=mode;
    on=true;
    close();
    change();
    if(multi && !shown.length)notify('No selected models are visible. Check the layers and their grid placement.');
  }
  $('coordActive').onclick=()=>compare(null,'active');
  $('coordVisible').onclick=()=>compare(null,'all');
  $('coordChoose').onclick=()=>{
    close();
    choose(scope==='all'?shown.map(m=>m.id):ids.size?[...ids]:[item.id]);
  };
  function change() {
    save();
    render();
  }
  toggle.onclick=()=>{
    close();
    on=!on;
    if(on)failed.clear();
    change();
  };
  $('coordAll').onclick=()=>{
    on=true;
    for(const k of modes)selected.add(k);
    change();
  };
  for(const b of buttons)b.onclick=()=>{
    const k=b.dataset.coord;
    if(!on)selected.clear();
    if(selected.has(k))selected.delete(k);
    else selected.add(k);
    on=selected.size>0;
    if(!on)selected.add(k);
    change();
  };
  function update(model) {
    if(item!==model)overlay.hidden=true;
    item=model;
    manual=model?reference(model.id):null;
    if(!model?.demo) {
      const current=new Set(getState().models.map(m=>m.id));
      const before=ids.size;
      for(const id of ids)if(!current.has(id))ids.delete(id);
      if(before!==ids.size || (scope==='chosen' && !ids.size)) {
        if(!ids.size && scope==='chosen')scope='active';
        save();
      }
    }
    render();
  }
  $('coordSetup').onclick=()=>{
    const target=item;
    const {xyz,angle,grid}=values;
    const fields=['X (m)','Y (m)','Z (m)','X from grid east (°)'];
    dialog('Revit reference',
      '<p id="refName"></p><p>Enter the Revit coordinates of the centre of the model bounds at its lowest elevation. Use metres and a positive angle counterclockwise from '+(grid?'grid east':'the exported IFC X axis')+'.</p>'+
      '<form id="refForm"><div class="fields">'+fields.map((label,i)=>'<label>'+label+'<input required name="ref'+i+'" type="number" step="any"></label>').join('')+'</div>'+
      '<p>Saved in this browser for this model. This changes the readout only.</p>'+
      '<footer>'+(manual?'<button type="button" id="refReset">Use file</button>':'')+
      '<button data-cancel type="button">Cancel</button><button class="primary">Apply</button></footer></form>');
    $('refName').textContent=target.name;
    const inputs=[...$('refForm').querySelectorAll('input')];
    if(!grid)inputs[3].parentNode.firstChild.textContent='X from IFC X (°)';
    if(xyz)xyz.forEach((n,i)=>inputs[i].value=manual?n:num(n));
    inputs[3].value=Number(degrees(angle+(grid?.rotation||0)).toFixed(6));
    function apply(ref) {
      try {
        if(ref)localStorage.setItem(refKey(target.id),JSON.stringify(ref));
        else localStorage.removeItem(refKey(target.id));
      } catch {notify('Browser storage unavailable. Reference changes apply to this session only.')}
      refs.set(target.id,ref);
      manual=ref;
      $('modal').close();
      on=true;
      selected.add('source');
      change();
    }
    if($('refReset'))$('refReset').onclick=()=>apply(null);
    $('refForm').onsubmit=e=>{
      e.preventDefault();
      const [x,y,z,a]=inputs.map(i=>i.valueAsNumber);
      apply({xyz:[x,y,z],angle:degrees(a-(grid?.rotation||0))});
    };
  };

  // Camera changes supply a new view. Readout-only changes reuse its
  // projection rather than rendering the entire site on every cache hit.
  function refreshProjection() {
    if(lastView)project(lastView);
    else scene.redraw();
  }
  const p=new Vector4(),dir=new Vector4();
  const mark=$('coordMark'),leader=$('coordLeader'),drawing=$('coordDrawing');
  const axis=$('coordAxis'),north=$('coordNorth'),foot=$('coordFoot');
  const notice=$('notice');
  // Refresh the position when a toast appears or expires, even at rest.
  new MutationObserver(()=>{if(on)refreshProjection()}).observe(notice,{attributeFilter:['hidden']});
  function project(view) {
    lastView=view;
    if(!on || !item)return;
    const {camera,width:w,height:h}=view;
    if(multi) {
      overlay.hidden=!shown.length;
      const top=notice.hidden?72:notice.offsetTop+notice.offsetHeight+10;
      overlay.classList.toggle('near-scale',comparison.project(camera,w,h,top));
      return;
    }
    const anchor=scene.labelAnchor(item.id);
    overlay.hidden=!anchor;
    if(!anchor)return;
    const projectClip=v=>v.applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
    projectClip(p.set(anchor.x,anchor.y,anchor.z,1));
    const x=(1+p.x/p.w)*w/2,y=(1-p.y/p.w)*h/2;
    const inside=p.w>0 && Math.abs(p.z)<=p.w && x>=0 && x<=w && y>=0 && y<=h;
    drawing.style.display=inside?'':'none';
    foot.classList.toggle('offscreen',!inside);
    const cw=card.offsetWidth,ch=card.offsetHeight;
    const left=10,right=Math.max(left,w-cw-(w<=760?58:72)),bottom=Math.max(8,h-ch-24);
    const top=Math.min(bottom,65);
    const first=notice.hidden?top:Math.min(bottom,notice.offsetTop+notice.offsetHeight+10);
    const toLeft=inside && (x>w*.53 || (x+62>right && x-cw-left>=58));
    const dx=inside?Math.min(right,Math.max(left,toLeft?x-cw-74:x+74)):left;
    let dy=inside?Math.min(bottom,Math.max(first,y-ch-61)):bottom;
    if(inside && dx<x+57 && dx+cw>x-57 && dy+ch>y-57) {
      if(y+42<=bottom)dy=Math.max(first,y+42);
      else if(y-ch-57>=top)dy=y-ch-57;
      else dy=y>h/2?top:bottom;
    }
    overlay.classList.toggle('near-scale',dx<132 && dy+ch>h-78);
    card.style.transform='translate('+Math.round(dx)+'px,'+Math.round(dy)+'px)';
    if(!inside)return;
    mark.setAttribute('transform','translate('+x+' '+y+')');
    const tick=Math.min(dx+cw-14,Math.max(dx+14,x));
    const joinY=Math.min(dy+ch-14,Math.max(dy+14,y));
    leader.setAttribute('d','M'+x+' '+y+' L'+tick+' '+joinY);
    function arrow(group,angle,length,visible) {
      if(visible) {
        const a=angle*Math.PI/180;
        projectClip(dir.set(Math.cos(a),0,-Math.sin(a),0));
        const vx=(dir.x*p.w-p.x*dir.w)*w,vy=(-dir.y*p.w+p.y*dir.w)*h;
        const d=Math.hypot(vx,vy);
        visible=d>1e-8;
        if(visible) {
          group.firstElementChild.setAttribute('transform','rotate('+Math.atan2(vy,vx)*180/Math.PI+')');
          group.lastElementChild.setAttribute('x',(length+10)*vx/d);
          group.lastElementChild.setAttribute('y',(length+10)*vy/d+4);
        }
      }
      group.style.display=visible?'':'none';
    }
    arrow(north,90,40,!!values.grid && (selected.has('grid')||selected.has('rotation')));
    arrow(axis,values.orientation??values.angle,24,selected.has('source')||selected.has('rotation'));
  }
  function forget(ids) {
    for(const id of ids) {
      refs.delete(id);
      try{localStorage.removeItem(refKey(id))}catch{}
    }
  }
  return {update,project,forget,compare,visibility};
}
