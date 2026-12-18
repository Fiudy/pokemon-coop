// Independent lossless packets: dropping a stale frame never corrupts the next one.
export const frameSize = 240 * 160 * 4;
export const pixelProtocol = 'pokecoop-rle1';
const pixels = frameSize / 4;
export function encodeDuelFrame(src) {
  if (!ArrayBuffer.isView(src) || src.byteLength !== frameSize) return null;
  const bytes = new Uint8Array(src.buffer,src.byteOffset,frameSize);
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const colors = new Uint32Array(aligned.buffer,aligned.byteOffset,pixels);
  const out = new Uint8Array(frameSize);
  out.set([0x50,0x32]);
  let i=0, j=2;
  while(i<pixels) {
    let run=1;
    while(run<128 && i+run<pixels && colors[i]===colors[i+run]) run++;
    if(run>=2) {
      if(j+5>=frameSize) return src;
      out[j++]=0x80|(run-1);
      out.set(bytes.subarray(i*4,i*4+4),j);
      j+=4; i+=run;
      continue;
    }
    const start=i++;
    while(i-start<128 && i<pixels && (i+1===pixels || colors[i]!==colors[i+1])) i++;
    const len=i-start;
    if(j+1+len*4>=frameSize) return src;
    out[j++]=len-1;
    out.set(bytes.subarray(start*4,i*4),j);
    j+=len*4;
  }
  return out.subarray(0,j);
}
export function decodeDuelFrame(input) {
  const src = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  if (!ArrayBuffer.isView(src) || src.BYTES_PER_ELEMENT!==1) return null;
  if (src.byteLength===frameSize) return src;
  if (src.byteLength<7 || src.byteLength>frameSize || src[0]!==0x50 || src[1]!==0x32) return null;
  const out=new Uint8Array(frameSize);
  const dst=new Uint32Array(out.buffer);
  let i=2,j=0;
  while(i<src.byteLength) {
    const code=src[i++], count=(code&127)+1;
    if(j+count>pixels) return null;
    if(code&128) {
      if(i+4>src.byteLength) return null;
      // Use the dst platform byte order by writing the first pixel's bytes.
      out.set(src.subarray(i,i+4),j*4);
      dst.fill(dst[j],j+1,j+count);
      i+=4;
    } else {
      if(i+count*4>src.byteLength) return null;
      out.set(src.subarray(i,i+count*4),j*4);
      i+=count*4;
    }
    j+=count;
  }
  return j===pixels ? out : null;
}