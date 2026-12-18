import {test} from 'node:test';
import assert from 'node:assert/strict';
import { buildDuelSave, checksum } from './duel-fixture.mjs';
test('synthetic FireRed save labels all sectors and verifies Gen 3 footer checksum', () => {
  const save=buildDuelSave(0); assert.equal(save.length,0x20000);
  const sizes=[0xf24,0xf80,0xf80,0xf80,0xee8,0xf80,0xf80,0xf80,0xf80,0xf80,0xf80,0xf80,0xf80,0x7d0];
  for(let i=0;i<14;i++) {
    const sector=save.subarray(i*4096,(i+1)*4096);
    assert.equal(sector.readUInt16LE(0xff4),i);
    assert.equal(sector.readUInt32LE(0xff8),0x08012025);
    assert.equal(sector.readUInt16LE(0xff6),checksum(sector.subarray(0,sizes[i])));
  }
});
test('different identities and parties; both use the Cable Club map with Pokédex',()=>{
 const a=buildDuelSave(0), b=buildDuelSave(1);
 assert.notDeepEqual(a.subarray(0,8),b.subarray(0,8));
 for(const file of [a,b]){
   assert.deepEqual([...file.subarray(0x1004,0x1007)],[6,6,255]);
   assert.equal(file[0x1034],1);
   assert.ok(file[0x2000+0xee0+(0x829>>3)-0xf80] & (1<<(0x829&7)));
 }
 assert.notDeepEqual(a.subarray(0x1038,0x109c),b.subarray(0x1038,0x109c));
 assert.throws(()=>buildDuelSave(2));
});
