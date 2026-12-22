import {icon} from './icons.js';

function element(tag,classes,text) {
  const node=document.createElement(tag);
  node.className=classes;
  if (text!==undefined) node.textContent=text;
  return node;
}

function button(classes,label,symbol,action,text) {
  const node=element('button',classes);
  node.type='button';
  node.title=label;
  node.setAttribute('aria-label',label);
  if (symbol) node.innerHTML=icon(symbol);
  if (text) node.append(text);
  node.onclick=action;
  return node;
}

// The model tree shows each member's own settings. A hidden folder masks
// its children without changing their visibility and opacity controls.
export function renderLayers(container,{models,groups,activeId},onAction) {
  const focused=container.contains(document.activeElement) && document.activeElement.dataset.layerKey;
  const panel=element('div','lp');
  const bar=element('div','lp-bar');
  const add=button('lp-add','Add models','plus',()=>onAction('add',{}),'Add models');
  const create=button('lp-new','New group','folder',()=>editGroup(bar,create),'New group');
  bar.append(add,create);
  panel.append(bar);
  let closeDetails,dragged;

  function editGroup(after,trigger,group) {
    closeDetails?.();
    const form=element('form','lp-editor');
    const input=element('input','');
    input.placeholder='Group name';
    input.setAttribute('aria-label','Group name');
    input.maxLength=80;
    input.required=true;
    input.value=group?.name||'';
    const submit=button('lp-submit',group?'Save group name':'Create group','check');
    submit.type='submit';
    const cancel=button('lp-cancel','Cancel','x',()=>closeDetails());
    form.append(input,submit,cancel);
    closeDetails=()=>{
      form.remove();
      closeDetails=null;
      trigger.focus({preventScroll:true});
    };
    form.onsubmit=e=>{
      e.preventDefault();
      const name=input.value.trim();
      const duplicate=groups.some(g=>g.id!==group?.id && g.name.toLowerCase()===name.toLowerCase());
      input.setCustomValidity(!name?'Enter a group name.':duplicate?'Choose a different group name.':'');
      if (!input.reportValidity()) return;
      closeDetails();
      if (group) onAction('updateGroup',{id:group.id,name});
      else onAction('createGroup',{name});
    };
    input.oninput=()=>input.setCustomValidity('');
    after.after(form);
    input.focus();
    input.select();
  }

  function toggleDetails(row,trigger,item,isGroup) {
    const open=trigger.getAttribute('aria-expanded')==='true';
    closeDetails?.();
    if (open) return;
    const details=element('div','lp-details');
    const {id,name}=item;
    trigger.setAttribute('aria-expanded','true');
    closeDetails=()=>{
      details.remove();
      trigger.setAttribute('aria-expanded','false');
      closeDetails=null;
      trigger.focus({preventScroll:true});
    };
    if (isGroup) {
      const rename=button('lp-rename','Rename group','edit',()=>editGroup(row,trigger,item),'Rename');
      const ungroup=button('lp-remove','Remove group and keep all models','x',
        ()=>onAction('removeGroup',{id}),members.get(id).length?'Ungroup':'Remove');
      if(members.get(id).length) {
        const manage=button('lp-manage','Select all models in '+name,'select',
          ()=>onAction('manage',{ids:members.get(id).map(m=>m.id)}),'Select group');
        details.append(manage);
      }
      details.append(rename,ungroup);
    } else {
      details.append(element('span','lp-file',name));
      if (groups.length) {
        const label=element('label','lp-assignment','Group');
        const move=element('select','lp-move');
        move.append(new Option('Ungrouped',''));
        for (const g of groups) move.append(new Option(g.name,g.id));
        move.value=item.groupId||'';
        move.onchange=()=>onAction('updateModel',{id,groupId:move.value});
        label.append(move);
        details.append(label);
      }
      const remove=button('lp-remove','Remove from scene','x',()=>onAction('remove',{id}),'Remove from scene');
      remove.title='Keep this model in the local library';
      details.append(remove);
    }
    row.append(details);
    details.scrollIntoView({block:'nearest'});
  }
  panel.onkeydown=e=>{
    if (e.key==='Escape' && closeDetails) {
      closeDetails();
      e.stopPropagation();
    }
    if (e.target.matches('select,input')) e.stopPropagation();
  };

  function dropTarget(target,groupId) {
    target.ondragover=e=>{
      if (!dragged) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect='move';
      target.classList.add('lp-over');
    };
    target.ondragleave=e=>{
      if (!target.contains(e.relatedTarget)) target.classList.remove('lp-over');
    };
    target.ondrop=e=>{
      if (!dragged) return;
      e.preventDefault();
      e.stopPropagation();
      const {id,groupId:previous}=dragged;
      finishDrag();
      if ((previous||'')!==groupId) onAction('updateModel',{id,groupId});
    };
  }
  function finishDrag() {
    dragged=null;
    panel.classList.remove('lp-dragging');
    panel.querySelectorAll('.lp-over').forEach(n=>n.classList.remove('lp-over'));
  }

  const members=new Map(groups.map(g=>[g.id,[]]));
  const ungrouped=[];
  for (const m of models) (members.get(m.groupId)||ungrouped).push(m);
  function layer(item,isGroup,parent) {
    const {name,id}=item,visible=item.visible!==false;
    const active=!isGroup && id===activeId;
    const row=element('div','lp-row');
    row.dataset[isGroup?'groupId':'modelId']=id;
    row.classList.toggle('lp-off',!visible);
    row.classList.toggle('lp-active',active);
    const action=isGroup?'updateGroup':'updateModel';
    const change=patch=>onAction(action,{id,...patch});
    const line=element('div','lp-line');
    const title=button('lp-name',name,isGroup?'folder':active?'target':'cube',
      ()=>isGroup?change({collapsed:!item.collapsed}):onAction('activate',{id}));
    const label=element('span','lp-label');
    // Long coordination names can share both prefix and suffix. Keep the
    // spatial, floor and discipline fields visible even in narrow groups.
    const chars=Array.from(name);
    const parts=name.replace(/\.(ifc|frag)$/i,'').split('-');
    if(!isGroup && chars.length>20 && parts.length>=6 && parts.slice(2,5).every(Boolean)) {
      label.append(element('span','lp-prefix',parts.slice(0,2).join('-')),
        element('span','lp-suffix','-'+parts.slice(2,5).join('-')));
    } else if (!isGroup && chars.length>20) {
      label.append(element('span','lp-prefix',chars.slice(0,-9).join('')),element('span','lp-suffix',chars.slice(-9).join('')));
    } else label.append(element('span','lp-prefix',name));
    title.append(label);
    if (isGroup) {
      title.insertAdjacentHTML('afterbegin',icon('down'));
      title.append(element('span','lp-count',members.get(id).length));
      title.setAttribute('aria-expanded',String(!item.collapsed));
      title.title=(item.collapsed?'Expand ':'Collapse ')+name;
      if (item.collapsed && members.get(id).some(m=>m.id===activeId)) {
        row.classList.add('lp-active');
        title.title+=' · Contains active model';
      }
    } else {
      if (active) title.setAttribute('aria-current','true');
      title.title='Focus '+name;
      if(item.provisional) {
        title.title+=' · Shared grid preview, verify coordinates in Edit';
        title.append(element('span','lp-count','≈'));
        row.dataset.alignment='preview';
      }
      title.draggable=true;
      title.ondragstart=e=>{
        dragged=item;
        e.dataTransfer.effectAllowed='move';
        e.dataTransfer.setData('application/x-echobim-layer',id);
        panel.classList.add('lp-dragging');
      };
      title.ondragend=finishDrag;
    }
    const eye=button('lp-eye',(visible?'Hide ':'Show ')+name,visible?'eye':'hidden',
      ()=>change({visible:!visible}));
    eye.setAttribute('aria-pressed',String(visible));
    if (parent?.visible===false) eye.title+=' · Group hidden';
    line.append(title,eye);
    const more=button('lp-more','Options for '+name,null,()=>toggleDetails(row,more,item,isGroup),'•••');
    more.setAttribute('aria-expanded','false');
    line.append(more);
    for (const control of line.children) control.dataset.layerKey=id+'-'+control.className;
    const level=element('div','row level lp-level');
    const slider=element('input','');
    const pct=element('span','');
    slider.type='range';
    slider.min=0;
    slider.max=100;
    slider.value=Math.round((item.opacity??1)*100);
    slider.setAttribute('aria-label',name+' opacity');
    slider.disabled=!visible;
    function paint() {
      pct.textContent=slider.value+'%';
      slider.style.setProperty('--pct',pct.textContent);
      slider.setAttribute('aria-valuetext',pct.textContent);
    }
    slider.oninput=()=>{
      paint();
      change({opacity:Number(slider.value)/100});
    };
    paint();
    level.append(slider,pct);
    row.append(line,level);
    return row;
  }

  for (const g of groups) {
    const folder=element('div','lp-folder');
    const items=members.get(g.id);
    folder.append(layer(g,true));
    if (!g.collapsed) {
      const body=element('div','lp-members');
      if (!items.length) body.append(element('div','lp-empty','Drop models here'));
      for (const m of items) body.append(layer(m,false,g));
      folder.append(body);
    }
    dropTarget(folder,g.id);
    panel.append(folder);
  }
  if (groups.length) {
    const outside=element('div','lp-ungrouped');
    outside.append(element('div','lp-caption','Ungrouped'));
    outside.classList.toggle('lp-empty-root',!ungrouped.length);
    for (const m of ungrouped) outside.append(layer(m,false));
    dropTarget(outside,'');
    panel.append(outside);
  } else for (const m of ungrouped) panel.append(layer(m,false));
  container.replaceChildren(panel);
  if (focused) [...panel.querySelectorAll('[data-layer-key]')].find(n=>n.dataset.layerKey===focused)?.focus({preventScroll:true});
}
