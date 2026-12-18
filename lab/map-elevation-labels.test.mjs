import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../map.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/^export /gm,'');
const rect = {width:240,height:160,left:0,top:0};
const local = {active:true,mapGroup:3,mapNum:27,x:18,y:18,elevation:3,screenX:120,screenY:80};
const peer = {playerId:'aaaa0000',nickname:'Parceiro',mapGroup:3,mapNum:27,x:19,y:18,elevation:3};

function draw(localState, remote, native) {
  let markers;
  const document = {createElement:()=>({style:{setProperty(){}}})};
  const render = vm.runInNewContext(source+'\nrender',{document});
  const canvas = {getBoundingClientRect:()=>rect};
  const screen = {getBoundingClientRect:()=>rect,querySelector:()=>canvas};
  render({replaceChildren:(...items)=>{markers=items;}}, screen, localState,
    new Map([[remote.playerId,remote]]), native);
  return markers.map(item=>item.textContent);
}

for(const native of [false,true]){
  test('partner labels match accessible floors in '+(native?'native':'fallback')+' map view',()=>{
    assert.equal(draw(local,{...peer,elevation:2},native).length,0,'the partner is below the ledge');
    assert.equal(draw(local,peer,native).length,1,'the partner is beside the player');
    assert.equal(draw(local,{...peer,elevation:0},native).length,1,'elevation zero connects floors');
    assert.equal(draw({...local,elevation:0},peer,native).length,1,'elevation zero works both ways');
    assert.equal(draw(local,{...peer,mapNum:28},native).length,0,'the partner changed route');
  });
}
