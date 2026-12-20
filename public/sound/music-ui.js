// Standalone song page. It never starts the Undertone modem.
(() => {
  const $ = id => document.getElementById(id);
  const priv = new Seal.Private(localStorage, RN.loadIdentity());
  const player = $('player');
  const compress = localStorage.getItem('rn.compress')==='1';
  let track, original, encoded, waveform, mic, worker, timer, wake, session = 0, busy = false;
  let snapshot = localStorage.getItem('rn.priv');
  const identity = localStorage.getItem('rn.id');
  const reset = () => priv.generation!==localStorage.getItem('rn.reset') || identity!==localStorage.getItem('rn.id');
  const stale = () => reset() || snapshot!==localStorage.getItem('rn.priv');
  function checkCurrent() {
    if (stale()) throw Error('Messages changed in another tab. Reload this page to continue.');
  }
  function updateSaved() {
    snapshot = localStorage.getItem('rn.priv');
    if (priv.fullErr) throw Error('Storage is full. Free some space and reload to save messages.');
  }
  const stamp = sec => Math.floor(sec/60)+':'+String(Math.floor(sec%60)).padStart(2,'0');
  function status(id, text, error=false) {
    $(id).textContent=text; $(id).classList.toggle('bad',error);
  }
  function setup() {
    $('unlock').hidden=priv.ready;
    $('studio').hidden=!priv.ready;
    if (!priv.ready) return;
    const list = priv.list();
    for (const entry of list) {
      const label = entry.group ? entry.name+' · group' : (entry.name===entry.tid.slice(2) ? 'Phone' : entry.name)+' · '+entry.tid.slice(2,6);
      $('recipient').add(new Option(label,entry.tid));
    }
    $('recipient').add(new Option('This device · private test','self'));
    // Don't silently address a message to the last person in the list.
    $('recipient').value = 'self';
    update();
    tab(location.hash==='#receive');
  }
  $('unlock').onsubmit = async e => {
    e.preventDefault(); const btn = $('unlock').querySelector('button'); btn.disabled=true;
    try {
      checkCurrent();
      if (await priv.unlock($('pass').value)) { checkCurrent(); $('pass').value=''; setup(); }
      else status('lockError','Check your passcode and try again.',true);
    } catch (error) { status('lockError',error.message,true); }
    finally { btn.disabled=false; }
  };

  function update() {
    const tid=$('recipient').value, text=$('text').value.trim(), group=tid.startsWith('g:');
    const count=RN.enc.encode(text).length, max=group?Seal.MAX_GTEXT:Seal.MAX_TEXT;
    const len=Seal.sizeForText(text,group,compress), needed=Song.seconds(len);
    const short = !!track && track.duration < needed;
    $('localNote').hidden = tid!=='self';
    $('repeatHint').hidden = !count || !len || short || !!encoded;
    const copies = track ? Math.floor(track.duration/needed) : 0;
    $('repeatHint').textContent = copies>=2
      ? 'Room for up to '+copies+' copies. Play at least two for better range.'
      : 'For better range, use at least '+Math.ceil(needed*2)+' seconds of music so two copies fit.';
    $('count').textContent = count+' / '+max+' bytes';
    $('count').classList.toggle('bad',count>max);
    $('duration').textContent = count>max ? 'Too long' : 'Needs '+Math.ceil(needed*10)/10+' s';
    $('duration').classList.toggle('bad',short || count>max);
    $('make').disabled = busy || !track || !len || count>max || !count || short || !!encoded;
    if (!busy && short) status('notice','Choose a longer song or shorten the message.',true);
  }
  function setBusy(on) {
    busy=on;
    for (const key of ['choose','change','text','recipient','receiveTab','encodeTab','open','listen']) $(key).disabled=on;
    update();
  }
  function tab(receive) {
    if (busy) return;
    stopMic();
    player.pause();
    $('send').hidden=receive; $('receive').hidden=!receive;
    $('encodeTab').setAttribute('aria-pressed',String(!receive));
    $('receiveTab').setAttribute('aria-pressed',String(receive));
    history.replaceState(null,'',receive?'#receive':'#encode');
  }
  $('encodeTab').onclick=()=>tab(false);
  $('receiveTab').onclick=()=>tab(true);
  window.addEventListener('hashchange',()=>tab(location.hash==='#receive'));

  function changeVersion(useEncoded, reset=false) {
    const src = useEncoded ? encoded : original;
    const at = reset ? 0 : player.currentTime, resume = !reset && !player.paused;
    player.pause();
    if (src) {
      player.src = src;
      if (at) player.currentTime=at;
      if (resume) player.play().catch(()=>{});
    } else { player.removeAttribute('src'); player.load(); }
    $('encoded').setAttribute('aria-pressed',String(useEncoded));
    $('original').setAttribute('aria-pressed',String(!useEncoded));
    draw();
  }
  function clearResult() {
    status('notice','');
    if (encoded) {
      changeVersion(false,true);
      URL.revokeObjectURL(encoded); encoded=null;
      $('result').hidden=$('compare').hidden=true;
      $('download').removeAttribute('href');
    }
    update();
  }
  $('original').onclick=()=>changeVersion(false);
  $('encoded').onclick=()=>changeVersion(true);
  $('text').oninput=clearResult;
  $('recipient').onchange=clearResult;

  // A thumbnail of the actual audio. No song is stored in localStorage.
  function draw() {
    if (!waveform || !track) return;
    const canvas=$('waveform'), ctx=canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    const pos=player.currentTime*waveform.length/track.duration;
    for (let i=0;i<waveform.length;i++) {
      const size=2+Math.min(61,waveform[i]*61);
      ctx.fillStyle=i<pos?'#77e5c4':player.src===encoded?'#b8a2ff':'#7988ab';
      ctx.fillRect(i*8,64-size,5,2*size);
    }
  }
  player.ontimeupdate=draw;
  function preview(audio) {
    const pcm=audio.getChannelData(0), n=132;
    waveform=new Float32Array(n);
    let high=.001;
    for (let j=0;j<n;j++) {
      const start=Math.floor(pcm.length*j/n), end=Math.floor(pcm.length*(j+1)/n);
      let energy=0;
      for (let i=start;i<end;i++) energy+=pcm[i]*pcm[i];
      waveform[j]=Math.sqrt(energy/Math.max(1,end-start)); high=Math.max(high,waveform[j]);
    }
    for (let j=0;j<n;j++) waveform[j]/=high;
  }
  async function decode(file) {
    if (!file.size || file.size>80000000) throw Error('Select an audio file up to 80 MB.');
    const Offline=window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx=new Offline(2,1,Song.fs);
    let audio;
    try { audio=await ctx.decodeAudioData(await file.arrayBuffer()); }
    catch (_) { throw Error('Couldn’t open this file. Try an unprotected MP3 or WAV.'); }
    if (audio.duration>360.1 || audio.sampleRate!==Song.fs || audio.numberOfChannels>2)
      throw Error('Choose a mono or stereo recording up to 6 minutes long.');
    if (audio.duration<Song.seconds(Song.lengths[0])) throw Error('The shortest message needs about 11 seconds of music.');
    return audio;
  }
  async function loadSong(file) {
    if (!file || busy) return;
    player.pause();
    setBusy(true); status('notice','Reading audio on this device…');
    try {
      const audio=await decode(file);
      clearResult();
      if (original) URL.revokeObjectURL(original);
      track=audio; original=URL.createObjectURL(file);
      $('filename').textContent=file.name;
      $('trackInfo').textContent=stamp(track.duration)+' · '+(track.numberOfChannels===2?'Stereo':'Mono');
      $('choose').hidden=true; $('track').hidden=false;
      preview(audio); changeVersion(false,true); status('notice','');
    } catch (e) { status('notice',e.message,true); }
    finally { setBusy(false); }
  }
  $('choose').onclick=$('change').onclick=()=>$('song').click();
  $('song').onchange=e=>{ loadSong(e.target.files[0]); e.target.value=''; };
  function dropZone(el,action) {
    el.ondragover=e=>{ e.preventDefault(); el.classList.add('over'); };
    el.ondragleave=()=>el.classList.remove('over');
    el.ondrop=e=>{ e.preventDefault(); el.classList.remove('over'); action(e.dataTransfer.files[0]); };
  }
  dropZone($('choose'),loadSong);
  function job(onDone,onFail) {
    const w=worker=new Worker('music-worker.js');
    w.onerror=()=>{ if (worker===w) onFail('Audio processing stopped. Try a shorter file.'); };
    w.onmessage=({data})=>{
      if (worker!==w) return;
      if (data.type==='error') onFail(data.message);
      else if (data.type==='verifying') status('notice','Checking the message in the finished WAV…');
      else if (data.type==='sync') {
        status('readStatus',(data.repair?'Reading extra error correction.':'Signal found.')+
          ' Keep playing for about '+Math.ceil(data.seconds)+' seconds.');
      } else if (data.type==='partial') {
        status('readStatus',(data.copies===1?'Heard part of the message':'Combining '+data.copies+' partial copies')+
          '. Keep listening and play the next copy, or replay the same WAV.');
      } else onDone(data);
    };
    return w;
  }
  function finish() { worker?.terminate(); worker=null; setBusy(false); }
  $('make').onclick=()=>{
    if ($('make').disabled) return;
    player.pause(); setBusy(true); status('notice','Encoding your song…');
    const fail=message=>{ finish(); status('notice',message,true); };
    try {
      checkCurrent();
      const draft=priv.prepareSong($('recipient').value,$('text').value.trim(),168,compress);
      const channels=Array.from({length:track.numberOfChannels},(_,k)=>track.getChannelData(k).slice());
      const w=job(result=>{
        try {
          checkCurrent();
          const wav=new Blob([result.buffer],{type:'audio/wav'});
          draft.commit(); updateSaved();
          encoded=URL.createObjectURL(wav);
          $('download').href=encoded;
          $('download').textContent='Save encoded WAV · '+(wav.size/1e6).toFixed(1)+' MB';
          $('resultInfo').textContent='First copy at '+stamp(result.start)+' · '+result.duration.toFixed(1)+' s each · '+
            result.copies+(result.copies===1?' copy':' copies')+
            (result.repair?' + '+result.repair.toFixed(1)+' s of extra error correction':'');
          $('playTip').textContent = $('recipient').value==='self'
            ? 'This is a test for this browser only. To reach another phone, choose its paired contact and encode again.'
            : 'Use v23.4 or later on both devices. Start Listen on the other phone and play Encoded. ' +
              (result.copies>1 ? 'Let at least two copies play if reception is weak.' :
                'Play through the end. If the message doesn’t arrive, replay the same WAV while Listen stays on.');
          $('result').hidden=$('compare').hidden=false;
          changeVersion(true,true); finish();
          status('notice','Edit the message or change the song to encode again.');
          $('track').scrollIntoView({block:'start'});
        } catch (error) { fail(error.message); }
      },fail);
      w.postMessage({type:'encode',channels,bytes:draft.blob},channels.map(x=>x.buffer));
    } catch (e) { fail(e.message); }
  };

  function resetRead() {
    $('inbox').hidden=true; $('message').textContent=$('author').textContent='';
    status('readStatus','');
  }
  function received({bytes}) {
    if (mic) stopMic();
    else finish();
    try {
      checkCurrent();
      if (!bytes) throw Error('No complete message found. Try the original encoded WAV.');
      if (Seal.Blobs.check(bytes)==='expired') throw Error('This message has expired.');
      if (priv.seen(RN.hex(Seal.blobId(bytes)))) throw Error('This message is already in Messages.');
      const got=priv.openSong(bytes);
      if (!got) throw Error('Message received. This browser couldn’t open it. Check that the sender chose your paired contact or group. A private test only opens in the original browser.');
      updateSaved();
      const sender=got.author||got.from, name=priv.contact(sender)?.name||'Phone '+(sender||'').slice(0,4);
      $('author').textContent=got.self?'Private test on this device':got.group?name+' · '+priv.s.groups[got.group].name:name;
      $('message').textContent=got.text; $('thread').hidden=!!got.self;
      $('inbox').hidden=false; status('readStatus',got.self?'Private test decoded.':'Verified and saved in Messages.');
    } catch (e) { status('readStatus',e.message,true); }
  }
  async function readFile(file) {
    if (busy || mic || !file) return;
    resetRead(); setBusy(true); status('readStatus','Looking for a message in the recording…');
    const fail=message=>{ finish(); status('readStatus',message,true); };
    try {
      const audio=await decode(file), pcm=Song.monoOf(Array.from({length:audio.numberOfChannels},(_,k)=>audio.getChannelData(k)));
      const mono=audio.numberOfChannels===1 ? pcm.slice() : pcm;
      job(received,fail).postMessage({type:'scan',pcm:mono},[mono.buffer]);
    } catch (e) { fail(e.message); }
  }
  $('open').onclick=()=>$('import').click();
  $('import').onchange=e=>{ readFile(e.target.files[0]); e.target.value=''; };
  dropZone($('open'),readFile);
  function stopMic(message='',error=false) {
    if (!mic) return;
    session++; clearTimeout(timer);
    wake?.release().catch(()=>{}); wake=null;
    mic.stop(); mic=null; finish();
    $('listen').setAttribute('aria-pressed','false');
    $('listen').querySelector('span').textContent='Listen';
    $('input').hidden=true;
    status('readStatus',message,error);
  }
  $('listen').onclick=async()=>{
    if (mic) return stopMic('Listening stopped.');
    if (busy) return;
    resetRead(); const id=++session;
    const fail=msg=>{ if (session!==id) return; if (mic) stopMic(msg,true); else status('readStatus',msg,true); };
    try {
      checkCurrent();
      const w=job(received,fail);
      let n=0, quiet=0, level=0, processing='';
      $('inputTime').textContent='0:00';
      $('inputAdvice').textContent='';
      $('level').firstElementChild.style.width='0%';
      mic=new MusicMic(block=>{
        if (session!==id) return;
        let sum=0;
        for (const sample of block) sum+=sample*sample;
        n+=block.length;
        const rms=Math.sqrt(sum/block.length);
        level=Math.max(rms,.84*level);
        quiet=level<.00025 ? quiet+block.length : 0;
        // The meter describes input amplitude, not how many bits decoded.
        const db=20*Math.log10(Math.max(1e-6,level));
        $('level').firstElementChild.style.width=Math.max(0,Math.min(100,(80+db)*1.25))+'%';
        $('inputTime').textContent=stamp(n/48000);
        const tip=quiet>3*48000 ? 'Very little sound is reaching the mic. Check its input and move it closer to the speaker.' : processing;
        if ($('inputAdvice').textContent!==tip) $('inputAdvice').textContent=tip;
        w.postMessage({type:'listen',pcm:block},[block.buffer]);
      },e=>fail(e.message));
      $('open').disabled=true; $('listen').setAttribute('aria-pressed','true');
      $('listen').querySelector('span').textContent='Stop listening';
      status('readStatus','Waiting for microphone access…');
      await mic.start();
      if (session!==id) return;
      if (mic.settings.noiseSuppression || mic.settings.echoCancellation)
        processing='This device is filtering microphone audio. That can reduce range.';
      $('input').hidden=false; status('readStatus','Listening. Play the encoded song from the beginning.');
      if (navigator.wakeLock) navigator.wakeLock.request('screen').then(lock=>{
        if (session===id) wake=lock;
        else lock.release().catch(()=>{});
      }).catch(()=>{});
      timer=setTimeout(()=>stopMic('No complete message heard. Try importing the WAV instead.'),370000);
    } catch (e) { fail(e.name==='NotAllowedError'?'Microphone access was denied. You can still read a file.':e.message); }
  };
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) stopMic('Listening paused. Tap Listen to start again.'); });
  window.addEventListener('pagehide',()=>{
    stopMic(); player.pause(); worker?.terminate();
    if (original) URL.revokeObjectURL(original);
    if (encoded) URL.revokeObjectURL(encoded);
  });
  window.addEventListener('pageshow',e=>{ if (e.persisted) location.reload(); });
  window.addEventListener('storage',e=>{
    if (reset() || e.key===null || (e.key==='rn.priv' && e.newValue===null)) {
      player.pause(); stopMic(); worker?.terminate(); location.reload();
    }
  });
  if ('serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('sw.js').catch(()=>{});
  setup();
})();
