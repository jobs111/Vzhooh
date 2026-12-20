// Keep full-song processing and microphone analysis off the UI thread.
// Only audio and sealed bytes cross this boundary. No contacts or keys.
importScripts('chirp.js','air.js','music.js');

function render(channels, bytes) {
  const result = Song.encode(channels, bytes);
  const nc = channels.length, n = channels[0].length;
  let peak = 1;
  for (const x of channels) for (let i=0;i<n;i++) peak = Math.max(peak,Math.abs(x[i]));
  if (!Number.isFinite(peak)) throw Error('Invalid audio samples.');
  const size = 2*n*nc;
  const buffer = new ArrayBuffer(44+size), view = new DataView(buffer);
  const label = (at,s) => { for (let i=0;i<s.length;i++) view.setUint8(at+i,s.charCodeAt(i)); };
  const u32 = (at,x) => view.setUint32(at,x,true);
  const u16 = (at,x) => view.setUint16(at,x,true);
  label(0,'RIFF'); u32(4,36+size); label(8,'WAVEfmt '); u32(16,16); u16(20,1); u16(22,nc);
  u32(24,Song.fs); u32(28,Song.fs*nc*2); u16(32,2*nc); u16(34,16);
  label(36,'data'); u32(40,size);
  const gain = 32767/peak;
  let pos = 44;
  for (let i=0;i<n;i++) for (let k=0;k<nc;k++,pos+=2)
    view.setInt16(pos, Math.round(channels[k][i]*gain), true);

  // Run the very same blind decoder as the receiving phone, reading back
  // quantized samples from the WAV. Don't save a message on failed encoding.
  postMessage({type:'verifying'});
  const reader = new Song.Reader(), block = new Float32Array(16384);
  let found;
  pos=44;
  for (let j=0;j<n && !found;j+=block.length) {
    const count = Math.min(n-j,block.length);
    for (let i=0;i<count;i++) {
      let sum=0;
      for (let k=0;k<nc;k++,pos+=2) sum+=view.getInt16(pos,true);
      block[i]=sum/(nc*32768);
    }
    found = reader.push(block.subarray(0,count));
  }
  if (!found || found.length!==bytes.length || !found.every((v,i)=>v===bytes[i]))
    throw Error('The message didn’t survive this recording. Try a fuller section with steady music or another track.');
  postMessage({type:'rendered',buffer,...result},[buffer]);
}
let mic;
onmessage = e => {
  try {
    const {type,channels,bytes,pcm} = e.data;
    if (type==='encode') return render(channels,bytes);
    if (type==='scan') {
      const found = new Song.Reader().push(pcm);
      postMessage({type:'read',bytes:found});
    } else if (type==='listen') {
      if (!mic) mic = new Song.Reader(
        info => postMessage({type:'sync',...info}),
        info => postMessage({type:'partial',...info})
      );
      const found = mic.push(pcm);
      if (found) postMessage({type:'read',bytes:found});
    }
  } catch (error) { postMessage({type:'error',message:error.message}); }
};
