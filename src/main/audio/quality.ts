import type { AudioSourceName } from '../../shared/contracts'
export class AudioQuality {
  private states=new Map<AudioSourceName,{quiet:number;clipped:number;lastWarning:number}>()
  inspect(source:AudioSourceName,pcm:Uint8Array,gain=1):string|null{
    const samples=new DataView(pcm.buffer,pcm.byteOffset,pcm.byteLength)
    let sum=0,full=0,peak=0
    for(let offset=0;offset<pcm.byteLength;offset+=2){const value=Math.abs(samples.getInt16(offset,true)/32768);sum+=value*value;peak=Math.max(peak,value);if(value/Math.max(.01,gain)>=.999)full++}
    const count=pcm.byteLength/2,rms=Math.sqrt(sum/Math.max(1,count)),duration=count/16000
    const state=this.states.get(source)??{quiet:0,clipped:0,lastWarning:-Infinity}
    state.quiet=rms<.001?state.quiet+duration:0
    state.clipped=full/Math.max(1,count)>.01?state.clipped+duration:0
    this.states.set(source,state)
    const clock=performance.now(),name=source==='mic'?'Microphone':'System audio'
    if(clock-state.lastWarning<60_000)return null
    if(state.clipped>=2){state.lastWarning=clock;return `${name} has sustained clipping (peak ${peak.toFixed(2)}). Lower its input/output volume; clipped words cannot be restored by transcription.`}
    if(state.quiet>=10){state.lastWarning=clock;return `${name} is very quiet or silent (RMS ${rms.toFixed(4)}). If you expect speech, check its device and volume. Silence can also be normal.`}
    return null
  }
  reset(){this.states.clear()}
}
