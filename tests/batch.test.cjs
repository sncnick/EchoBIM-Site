'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {directoryLocation,directory,unpack}=require('../lib/csdi-batch.cjs');

test('batch operations on the local model library',async t=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'echo-batch-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  Object.assign(process.env,{DATA_DIR:data,TILE_DIR:path.join(data,'empty'),NATIVE_CACHE:'',
    OFFLINE_ONLY:'1',IN_CONTAINER:'0'});
  const server=await require('../server.cjs').start(0);
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const headers={'X-EchoBIM':'1',Origin:origin};
  const post=(url,body,h=headers)=>fetch(origin+url,{method:'POST',headers:h,body:JSON.stringify(body)});
  const zip='/api/frag-zip',remove='/api/models/remove';
  const record=id=>path.join(data,'projects',id+'.json');
  const folder=id=>path.join(data,'models',id);
  const [a,b,c,missing]=['a','b','c','d'].map(ch=>ch.repeat(64));
  const models=[a,b,c].map((id,i)=>({id,name:['Roof.ifc','Base.frag','Keep.ifc'][i],
    updated:123-i,survey:{project:'Test',levels:[]}}));
  for(const m of models) {
    fs.writeFileSync(record(m.id),JSON.stringify(m));
    fs.mkdirSync(folder(m.id),{recursive:true});
    fs.writeFileSync(path.join(folder(m.id),'source.frag'),'frag-'+m.id);
  }
  const original=path.join(data,'Roof.ifc'),tile=path.join(data,'maps','kept.glb');
  fs.mkdirSync(path.dirname(tile));
  fs.writeFileSync(tile,'map');
  fs.writeFileSync(original,'original');
  const selection={ids:[a,b],versions:models.slice(0,2).map(m=>m.updated),confirm:'delete-local-models'};
  const list=async()=>await (await fetch(origin+'/api/models')).json();

  await t.test('invalid, mixed and stale selections never remove the valid subset',async()=>{
    for(const action of [zip,remove]) {
      assert.equal((await post(action,selection,{Origin:origin})).status,403);
      assert.equal((await post(action,selection,{...headers,Origin:'null'})).status,403);
      for(const ids of [[],[a,a],[a,'demo'],[a,'../'],[a,null],[a,missing]]) {
        const response=await post(action,{...selection,ids});
        assert.equal(response.status,ids.includes(missing)?404:400);
      }
    }
    assert.equal((await post(remove,{...selection,confirm:undefined})).status,400);
    assert.equal((await post(remove,{...selection,versions:[123]})).status,400);
    assert.equal((await post(remove,{...selection,versions:[123,120]})).status,409);
    assert.deepEqual(await list(),models);
  });

  await t.test('a single-use ZIP reserves every chosen model and streams only those files',async()=>{
    const response=await post(zip,{ids:[b,a]});
    assert.equal(response.status,200);
    const {result:{url}}=await response.json();
    assert.match(url,/^\/api\/frag-zip\/[a-f0-9-]{36}$/);
    assert.equal((await post(remove,{...selection,ids:[c,a],versions:[121,123]})).status,409);
    assert.deepEqual(await list(),models);
    const download=await fetch(origin+url);
    assert.equal(download.status,200);
    assert.equal(download.headers.get('content-type'),'application/zip');
    const bytes=Buffer.from(await download.arrayBuffer());
    const {start,count,end}=await directoryLocation({size:bytes.length},bytes);
    const entries=directory(bytes.subarray(start,end),count,start);
    assert.deepEqual([...entries.keys()],['Base.frag','Roof.frag']);
    assert.equal(unpack(bytes,entries.get('Base.frag'),0).toString(),'frag-'+b);
    assert.equal(unpack(bytes,entries.get('Roof.frag'),0).toString(),'frag-'+a);
    assert.equal((await fetch(origin+url)).status,404);
  });

  await t.test('confirmed removal preserves the original IFC, map and unselected model',async()=>{
    const response=await post(remove,selection);
    assert.equal(response.status,200);
    assert.deepEqual((await response.json()).result,{removed:[a,b],cleanupPending:false});
    assert.deepEqual(await list(),[models[2]]);
    for(const id of [a,b]) {
      assert.ok(!fs.existsSync(record(id)));
      assert.ok(!fs.existsSync(folder(id)));
    }
    assert.equal(fs.readFileSync(path.join(folder(c),'source.frag'),'utf8'),'frag-'+c);
    assert.equal(fs.readFileSync(original,'utf8'),'original');
    assert.equal(fs.readFileSync(tile,'utf8'),'map');
    assert.ok(!fs.readdirSync(data).some(name=>name.startsWith('.remove-')));
  });
});

test('removing layers resets shared grid previews and selects a visible placed model',async()=>{
  const {restoreWorkspace,resolvePlacements,removeModels,packWorkspace}=await import('../public/workspace.js');
  const anchor={east:837500,north:821000,height:4,rotation:0};
  const survey={project:'Test A',levels:[['0mPD',0],['GF',4],['1/F',9]]};
  const base={anchor,bounds:[-4,0,-2,4,8,2],survey};
  const library=[{...base,id:'ref',original:{...anchor,method:'HK1980 coordinates'}},
    {...base,id:'draft',anchor:null,suggestedAnchor:anchor},{...base,id:'hidden',groupId:'g'},
    {...base,id:'transparent',opacity:0},{...base,id:'visible'},{...base,id:'other'}];
  const state=restoreWorkspace(library,{models:library,groups:[{id:'g',name:'MEP',visible:false}],activeId:'ref'});
  resolvePlacements(state.models);
  assert.equal(state.models[1].provisional,'ref');
  assert.equal(removeModels(state,['absent']),false);
  assert.equal(removeModels(state,['ref','other']),true);
  assert.equal(state.activeId,'visible');
  assert.equal(state.models[0].anchor,null);
  assert.equal(state.models[0].provisional,undefined);
  assert.equal(state.models[1].groupId,'g');
  assert.equal(state.groups[0].visible,false);
  assert.equal(removeModels(state,['hidden']),true);
  assert.equal(state.activeId,'visible');
  assert.equal(removeModels(state,['draft','transparent','visible']),true);
  assert.equal(state.activeId,undefined);
  assert.deepEqual(state.models,[]);
  assert.deepEqual(restoreWorkspace(library,JSON.parse(packWorkspace(state))).models,[]);
});
