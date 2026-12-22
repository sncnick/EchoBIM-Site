const zero={east:0,north:0,height:0};
const axes=[
  ['east','East','west','east'],
  ['north','North','south','north'],
  ['height','Height','down','up']
];

export function installMapAdjust({dialog,scene,getState,save}) {
  const button=document.querySelector('#adjustMap');
  const modal=document.querySelector('#modal');
  button.setAttribute('aria-haspopup','dialog');

  function refreshMapAdjust() {
    const offset=getState().mapOffset||zero;
    scene.shiftMap(offset);
    const summary=axes.filter(([key])=>offset[key]).map(([key,label])=>{
      const value=offset[key];
      return label[0]+' '+(value>0?'+':'')+value;
    }).join(' · ');
    button.textContent='Align';
    if (summary) {
      const detail=document.createElement('span');
      detail.textContent=summary+' m';
      button.append(detail);
    }
    button.title='Align map tiles'+(summary?' · '+summary+' m':'');
  }

  button.addEventListener('click',()=>{
    const rows=axes.map(([key,label,minus,plus])=>
      '<div class="row"><label for="shift-'+key+'">'+label+' (m)</label>'+
      '<button type="button" data-step="-1" aria-label="Move tiles '+minus+' by 0.1 m">−</button>'+
      '<input id="shift-'+key+'" name="'+key+'" type="number" min="-100" max="100" required step="any">'+
      '<button type="button" data-step="1" aria-label="Move tiles '+plus+' by 0.1 m">+</button></div>'
    ).join('');
    dialog('Align map tiles','<form id="mapAdjustForm">'+
      '<p>Positive values move the map east, north or up. Models stay fixed.</p>'+
      rows+'<small>±100 m per axis · Use − and + for 0.1 m steps.</small>'+
      '<footer><button type="button" id="resetMap">Reset to zero</button>'+
      '<button type="button" data-cancel>Cancel</button><button class="primary">Apply</button></footer></form>');
    const form=modal.querySelector('#mapAdjustForm');
    function fill(offset) {
      for (const [key] of axes) form.elements[key].value=offset[key];
    }
    function read() {
      return Object.fromEntries(axes.map(([key])=>[key,form.elements[key].valueAsNumber]));
    }
    function preview() {
      if (form.checkValidity()) scene.shiftMap(read());
    }
    fill(getState().mapOffset||zero);
    form.addEventListener('input',preview);
    for (const step of form.querySelectorAll('[data-step]')) {
      step.onclick=()=>{
        const input=step.parentElement.querySelector('input');
        const next=(input.valueAsNumber||0)+Number(step.dataset.step)*.1;
        input.value=Number(Math.max(-100,Math.min(100,next)).toFixed(9));
        preview();
      };
    }
    form.querySelector('#resetMap').onclick=()=>{
      fill(zero);
      preview();
    };
    form.onsubmit=event=>{
      event.preventDefault();
      getState().mapOffset=read();
      save();
      modal.close();
    };
    // Every exit path reapplies the committed offset, including Escape,
    // the header close button and clicks outside the dialog.
    modal.addEventListener('close',refreshMapAdjust,{once:true});
  });
  return refreshMapAdjust;
}
