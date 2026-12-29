/* One short sound. No media controls, notification, sender metadata or playback queue. */
function connectBellPlayer(onAvailability) {
  const clip = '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';
  let context, audio, loading, current, enabled=false, last=-Infinity;
  const ready=()=>!!(enabled && !document.hidden && audio && context?.state==='running');
  const report=()=>onAvailability(ready());
  const stop=()=>{
    if(current) { try { current.stop(); } catch {} current=null; }
  };
  async function unlock() {
    if(!enabled || ready() || document.hidden)return;
    try {
      if(!context) {
        const AudioEngine=window.AudioContext || window.webkitAudioContext;
        context=new AudioEngine({latencyHint:'interactive'});
        context.onstatechange=()=>{if(!ready())stop();report()};
      }
      const resumed=context.state==='running'?Promise.resolve():context.resume();
      if(!loading) {
        const bytes=Uint8Array.from(atob(clip),c=>c.charCodeAt(0));
        loading=context.decodeAudioData(bytes.buffer).then(buffer=>{audio=buffer})
          .catch(error=>{loading=null;throw error});
      }
      await Promise.all([resumed,loading]);
    } catch { /* Leave unavailable until the recipient can enable audio. */ }
    report();
  }
  function allow(value){
    enabled=!!value;
    if(enabled)return unlock();
    stop();report();
    if(context?.state==='running')context.suspend().catch(()=>{});
  }
  function receive(signal){
    if(signal?.sound!=='ting' || !ready() || performance.now()-last<2850)return;
    const note=context.createBufferSource();
    note.buffer=audio;
    note.connect(context.destination);
    note.onended=()=>{note.disconnect();if(current===note)current=null};
    note.start();current=note;last=performance.now();
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();report()});
  for(const kind of ['click','keydown','touchend']) {
    document.addEventListener(kind,()=>{if(enabled&&!ready())unlock()},{capture:true,passive:true});
  }
  return {allow,receive,ready};
}
