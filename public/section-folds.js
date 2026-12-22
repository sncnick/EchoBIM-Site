import {icon} from './icons.js';

const storageKey='echobim-site:folds-v1';
const sections={coordinates:'coords',tiles:'factors',spotlight:'spotMode',layers:'layers'};

export function installSectionFolds() {
  const panel=document.querySelector('#panel');
  if (!panel || panel.querySelector('#foldAll')) return;
  let saved;
  try { saved=JSON.parse(localStorage.getItem(storageKey)); } catch {}

  const controls=[];
  const all=document.createElement('button');
  all.type='button';
  all.id='foldAll';
  all.className='square plain';
  all.innerHTML='<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path/></svg>';
  panel.querySelector('#closepanel').before(all);

  const empty=document.querySelector('#emptyScene');
  const hasOpen=()=>controls.some(c=>(empty.hidden || c.key==='layers') && !c.section.hidden && !c.body.hidden);
  function updateAll() {
    const expanded=hasOpen();
    all.title=expanded?'Collapse all sections':'Expand all sections';
    all.setAttribute('aria-label',all.title);
    all.querySelector('path').setAttribute('d',expanded?
      'M6 4l6 6 6-6M6 20l6-6 6 6':'M6 9l6-6 6 6M6 15l6 6 6-6');
  }
  function save() {
    updateAll();
    const state=Object.fromEntries(controls.map(c=>[c.key,c.body.hidden]));
    try { localStorage.setItem(storageKey,JSON.stringify(state)); } catch {}
  }
  for (const [key,anchor] of Object.entries(sections)) {
    const section=panel.querySelector('#'+anchor).closest('section');
    const header=section.firstElementChild;
    const heading=header.querySelector('h2');
    const name=heading.textContent;
    const toggle=document.createElement('button');
    toggle.type='button';
    toggle.dataset.fold=key;
    toggle.className='section-toggle';
    toggle.append(heading.previousElementSibling,name);
    toggle.insertAdjacentHTML('beforeend',icon('down'));
    heading.replaceChildren(toggle);

    // Only the wrapper changes visibility. Keep live status, menu actions
    // and each child's own hidden state under their original controllers.
    const body=document.createElement('div');
    body.id='fold-'+key;
    while (header.nextSibling) body.append(header.nextSibling);
    section.append(body);
    toggle.setAttribute('aria-controls',body.id);
    function fold(closed) {
      body.hidden=closed;
      section.classList.toggle('is-folded',closed);
      toggle.title=(closed?'Expand ':'Collapse ')+name;
      toggle.setAttribute('aria-expanded',String(!closed));
    }
    fold(saved?.[key]===true);
    controls.push({section,body,fold,key});
    toggle.onclick=()=>{
      fold(!body.hidden);
      save();
    };
  }
  all.onclick=()=>{
    const close=hasOpen();
    for (const control of controls) control.fold(close);
    save();
  };
  // The spotlight panel is conditional on local tile availability.
  const observer=new MutationObserver(updateAll);
  observer.observe(empty,{attributeFilter:['hidden']});
  for (const {section} of controls) observer.observe(section,{attributeFilter:['hidden']});
  updateAll();
}
