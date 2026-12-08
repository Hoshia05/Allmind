export const SOUND_NAMES = Object.freeze(['deal','flip','check','call','raise','fold','tick','tickLast','showdown','winChat','winStan','split']);
const specs = {
 deal:[.32,'card',[0,.075,.15,.225]], flip:[.23,'card',[0,.06,.12]], check:[.18,'knock',[0,.075]],
 call:[.28,'chip',[0,.045,.095]], raise:[.43,'chip',[0,.045,.09,.14,.20,.26]], fold:[.3,'card',[0,.035]],
 tick:[.085,'tone',[0],520], tickLast:[.13,'tone',[0],660], showdown:[1.05,'chord',[0,.16,.32],392],
 winChat:[1.15,'melody',[0,.16,.32,.50],523], winStan:[1.05,'melody',[0,.18,.36],392], split:[.95,'chord',[0,.2],440]
};
function samples(name, rate) {
 const [duration,kind,starts,base=0]=specs[name];
 const out=new Float32Array(Math.floor(duration*rate)); let seed=0x12345678, smooth=0;
 for(let i=0;i<out.length;i++) {
  const t=i/rate; seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  const noise=seed/2147483648-1; smooth+=.18*(noise-smooth); let v=0;
  for(let j=0;j<starts.length;j++) {
   const x=t-starts[j]; if(x<0) continue;
   if(kind==='card') v+=smooth*Math.exp(-x*25)*.18;
   if(kind==='chip') v+=(smooth*.12+Math.sin(2*Math.PI*(850+j*47)*x)*.045)*Math.exp(-x*35);
   if(kind==='knock') v+=(smooth*.10+Math.sin(2*Math.PI*170*x)*.12)*Math.exp(-x*28);
   if(kind==='tone') v+=Math.sin(2*Math.PI*base*x)*Math.min(1,x*180)*Math.exp(-x*35)*.14;
   if(kind==='melody' || kind==='chord') {
    const ratios=kind==='melody'?(name==='winChat'?[1,1.25,1.5,2]:[1.5,1.25,1]):[1,1.25,1.5];
    const f=base*ratios[j%ratios.length]; v+=Math.sin(2*Math.PI*f*x)*Math.min(1,x*35)*Math.exp(-x*4)*.075;
   }
  }
  out[i]=v;
 }
 return out;
}
function build(ctx,name,volume,track) {
 const data=samples(name,ctx.sampleRate), buffer=ctx.createBuffer(1,data.length,ctx.sampleRate);
 buffer.copyToChannel(data,0); const source=ctx.createBufferSource(), gain=ctx.createGain();
 source.buffer=buffer; gain.gain.value=volume; source.connect(gain); gain.connect(ctx.destination);
 if(track) { track.add(source); source.onended=()=>{track.delete(source); source.disconnect(); gain.disconnect()}; }
 source.start(); return source;
}
export function createPokerSynth({AudioContextCtor=globalThis.AudioContext}={}) {
 let context,closed=false; const active=new Set();
 return {
  play(name,volume=1) { if(closed || !Object.hasOwn(specs,name)) return; context ||= new AudioContextCtor(); build(context,name,Math.max(0,Math.min(1,Number.isFinite(volume)?volume:0)),active); if(context.state==='suspended') void context.resume(); },
  stopAll() { for(const source of active) { try { source.stop(); } catch {} } active.clear(); },
  close() { if(closed) return; this.stopAll(); closed=true; if(context) return context.close(); }
 };
}
export async function renderSound(name,{sampleRate=44100,OfflineAudioContextCtor=globalThis.OfflineAudioContext}={}) {
 if(!Object.hasOwn(specs,name)) return new Float32Array(0);
 const ctx=new OfflineAudioContextCtor(1,Math.floor(specs[name][0]*sampleRate),sampleRate); build(ctx,name,1); return (await ctx.startRendering()).getChannelData(0);
}
