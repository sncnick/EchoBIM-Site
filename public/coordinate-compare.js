import {Vector4} from 'three';
import {coordinateSlots} from './coordinate-layout.js';

const $=id=>document.getElementById(id);
const palette=['#007569','#4258aa','#a24b13','#853c84','#116d99','#9a364e','#526f26','#6651ad'];
const svg=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);

// A readout belongs to a model, even if several share precisely the same
// base centre. Never offset a target to make room for its label.
export function coordinateComparison() {
  const container=$('coordCompare'),list=$('coordList'),links=$('coordLinks');
  const p=new Vector4(),direction=new Vector4();
  let entries=[],layout,highlight;
  // Dense mode shares one scrollbar across the two sides. Trace only the
  // hovered or focused card, so a stack of origins stays readable.
  function trace() {
    if(!layout?.dense || !highlight)return;
    const row=highlight.card.getBoundingClientRect(),bounds=list.getBoundingClientRect();
    const screen=links.getBoundingClientRect();
    const y=Math.min(row.bottom,bounds.bottom)-Math.max(row.top,bounds.top);
    const docked=layout.wide;
    const x=docked?(row.left<screen.left+screen.width/2?row.right:row.left):row.left+row.width/2;
    const edge=docked?Math.max(row.top,bounds.top)+y/2:Math.max(row.top,bounds.top);
    highlight.end=y>0?' L'+(x-screen.left)+' '+(edge-screen.top):'';
    if(highlight.end && highlight.from)highlight.leader.setAttribute('d',highlight.from+highlight.end);
    else highlight.leader.removeAttribute('d');
  }
  list.onscroll=trace;
  function emphasize(entry) {
    if(highlight && layout?.dense) {
      highlight.end='';
      highlight.leader.setAttribute('d','');
    }
    highlight=entry;
    links.classList.toggle('tracing',!!entry);
    for(const row of entries)row.link.classList.toggle('traced',row===entry);
    if(entry) {
      links.append(entry.link);
      trace();
    }
  }
  function create(m,index) {
    const card=document.createElement('div'),link=svg('g'),leader=svg('path'),mark=svg('g');
    card.className='coord-entry';
    card.setAttribute('role','listitem');
    card.dataset.id=m.id;
    card.tabIndex=0;
    card.innerHTML='<div class="coord-caption"><b></b><strong></strong></div><div class="coord-data"></div>';
    card.querySelector('b').textContent=index+1;
    card.querySelector('strong').textContent=m.name;
    const color=palette[index%palette.length];
    card.style.setProperty('--tone',color);
    link.style.color=color;
    leader.setAttribute('class','coord-trace');
    mark.innerHTML='<circle r="5"/><path d="M6 0H21M15 -3.5L21 0 15 3.5"/>';
    link.append(leader,mark);
    const entry={id:m.id,index,card,link,leader,mark,content:card.lastElementChild,from:''};
    card.onpointerenter=card.onfocus=()=>emphasize(entry);
    card.onpointerleave=card.onblur=()=>{if(highlight===entry)emphasize(null)};
    return entry;
  }
  function set(rows) {
    container.hidden=!rows.length;
    // Preserve focus and scroll position while earlier Frag caches finish
    // reading their individual export frames.
    if(entries.length!==rows.length || rows.some(({m,index},i)=>m.id!==entries[i].id || index!==entries[i].index)) {
      emphasize(null);
      entries=rows.map(({m,index})=>create(m,index));
      list.replaceChildren(...entries.map(e=>e.card));
      links.replaceChildren(...entries.map(e=>e.link));
    }
    for(let i=0;i<rows.length;i++) {
      const e=entries[i],r=rows[i];
      e.anchor=r.anchor;
      e.angle=r.angle;
      if(e.html!==r.html) {
        e.html=r.html;
        e.content.innerHTML=r.html;
      }
    }
    layout=null;
  }
  function arrange(w,h,top) {
    // Measure once on content / viewport changes, never during an orbit.
    const scroll=list.scrollTop;
    container.classList.remove('dense','wide');
    const width=entries[0].card.offsetWidth;
    const heights=entries.map(e=>e.card.offsetHeight);
    const slots=coordinateSlots(w,top,h-32,width,heights);
    container.classList.toggle('dense',!slots);
    const wide=!slots && w>=700;
    if(!slots) {
      container.classList.toggle('wide',wide);
      list.style.maxHeight=Math.max(85,Math.min(wide?h:h*.41,h-top-31))+'px';
    }
    for(const [i,e] of entries.entries()) {
      const slot=slots?.[i];
      e.card.style.transform=slot?'translate('+slot.x+'px,'+slot.y+'px)':'';
      e.end=slot?' L'+slot.edge+' '+(slot.y+heights[i]/2):'';
    }
    layout={w,h,top,dense:!slots,wide,nearScale:!slots || slots.some((s,i)=>s.x<130 && s.y+heights[i]>h-78)};
    if(!slots)list.scrollTop=scroll;
    trace();
  }
  function project(camera,w,h,top) {
    if(!entries.length)return false;
    if(!layout || layout.w!==w || layout.h!==h || layout.top!==top)arrange(w,h,top);
    const clip=v=>v.applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
    for(const e of entries) {
      const a=e.anchor;
      clip(p.set(a.x,a.y,a.z,1));
      const inside=p.w>0 && Math.abs(p.z)<=p.w && Math.abs(p.x)<=p.w && Math.abs(p.y)<=p.w;
      e.link.style.display=inside?'':'none';
      if(e.inside!==inside) {
        e.inside=inside;
        e.card.classList.toggle('outside',!inside);
        e.card.title=inside?'':'Base centre outside the view';
      }
      if(!inside){e.from='';continue}
      const x=(1+p.x/p.w)*w/2,y=(1-p.y/p.w)*h/2;
      e.from='M'+x+' '+y;
      if(e.end)e.leader.setAttribute('d',e.from+e.end);
      else e.leader.removeAttribute('d');
      const tick=e.mark.lastElementChild;
      let angle=0;
      if(e.angle!=null) {
        const r=e.angle*Math.PI/180;
        clip(direction.set(Math.cos(r),0,-Math.sin(r),0));
        const dx=(direction.x*p.w-p.x*direction.w)*w,dy=(-direction.y*p.w+p.y*direction.w)*h;
        tick.style.display=Math.hypot(dx,dy)>1e-8?'':'none';
        angle=Math.atan2(dy,dx)*180/Math.PI;
      } else tick.style.display='none';
      e.mark.setAttribute('transform','translate('+x+' '+y+') rotate('+angle+')');
    }
    return layout.nearScale;
  }
  return {set,project};
}
