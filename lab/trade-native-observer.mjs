import { isUint8Array } from 'node:util/types';
import { nativeRom, nativeSymbols } from '../native-profile.js';

// Generated from arm-none-eabi-nm for this exact native ROM SHA-256 (13b270…).
// TradeMenuResources offsets and link commands match PikalaxALT/firered-speedchoice
// src/trade.c, and are exercised against a real mGBA run in the lab tests.
// This observer must receive the same already-pinned, private scratch engine.
const TRADE_MENU=0x0804d64c;
const RESOURCES=0x02031da8;
const Y_N=3;
const POST_CHOICE=100;
const MASTER_NEXT=9;
const YES=0xbbbb;
const NO_OR_REJECTED=0xbbcc;
const MASTER_ACCEPT=0xccdd;
const MASTER_DECLINE=0xddee;
const stateMinimum=0x61000;
const iwram=address=>0x19000+address-0x03000000;
const ewram=address=>0x21000+address-0x02000000;
const slotIn=(slot,count)=>slot>=0 && slot<count && count>=2 && count<=6 ? slot : null;

export function readNativeTradeMenu(bytes) {
  if (!isUint8Array(bytes) || bytes.byteLength<stateMinimum) return null;
  const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (d.getUint32(0,true)>>>8!==0x010000 || d.getUint32(0x1c,true)!==0x45525042 ||
      (d.getUint32(iwram(nativeSymbols.main)+4,true)&~1)!==TRADE_MENU) return null;
  const address=d.getUint32(ewram(RESOURCES),true);
  if (address<0x02000000 || address>0x02040000-0x82 || address%4!==0) return null;
  const resource=ewram(address);
  return {
    menu:d.getUint8(resource+0x6f),
    localSlot:slotIn(d.getUint8(resource+0x35),d.getUint8(resource+0x36)),
    remoteSlot:slotIn(d.getUint8(resource+0x7e)-6,d.getUint8(resource+0x37)),
    command:d.getUint16(resource+0x80,true),
  };
}

function mirrored(frames) {
  return frames.every((frame,seat)=>frame?.localSlot!==null && frame?.localSlot!==undefined &&
    frame.localSlot===frames[seat^1]?.remoteSlot);
}

// Sample immediately after each emulated frame, for one native invitation only.
// No call here advances time, injects input, mutates a save, or calls any store.
// An approval report is NOT a completed trade: both subsequent native exports
// must separately show a newer generation and the exact selected exchange.
export function createNativeTradeObserver({engine,rom}={}) {
  if(rom!==nativeRom || typeof engine?.snapshot!=='function')throw TypeError('Expected the pinned native trade engine');
  let phase='waiting';
  let slots=[null,null];
  let approvals=[false,false];
  let previous;

  const report=()=>Object.freeze({phase,slots:Object.freeze([...slots]),approvals:Object.freeze([...approvals])});

  return Object.freeze({
    sample(){
      if (['approved','declined','indeterminate'].includes(phase)) return report();
      const current=[0,1].map(seat=>readNativeTradeMenu(engine.snapshot(seat)));
      const matches=mirrored(current);
      if (phase==='waiting') {
        if (matches && current.every(frame=>frame.menu===Y_N)) {
          slots=current.map(frame=>frame.localSlot);
          phase='confirming';
          previous=current;
        }
        return report();
      }
      if(!matches || current.some((frame,seat)=>frame.localSlot!==slots[seat])){
        phase='indeterminate';
        return report();
      }

      for(const seat of [0,1]){
        const frame=current[seat];
        if (previous[seat].menu!==Y_N || frame.menu!==POST_CHOICE) continue;
        if (frame.command===NO_OR_REJECTED){
          phase='declined'; // The game uses the same command for a rejection.
          return report();
        }
        if(frame.command===YES)approvals[seat]=true;
      }
      if(current[0].menu===8 && current[0].command===MASTER_DECLINE){
        phase='declined';
      }else if(current[0].menu===MASTER_NEXT && current[0].command===MASTER_ACCEPT){
        phase=approvals.every(Boolean)?'approved':'indeterminate';
      }else if(current.some(frame=>![Y_N,POST_CHOICE].includes(frame.menu))){
        // Missing or reordered sampling can never fabricate a safe result.
        phase='indeterminate';
      }
      previous=current;
      return report();
    }
  });
}
