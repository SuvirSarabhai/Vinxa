import { open,stat } from 'node:fs/promises'
import { extname } from 'node:path'
/** The existing offline and cloud adapters share this PCM input contract. */
export async function inspectImportAudio(path:string) {
  if(extname(path).toLowerCase()!=='.wav')throw new Error('Choose a WAV file: mono, 16 kHz, 16-bit PCM. Other formats are not supported yet.')
  const info=await stat(path)
  if(!info.isFile() || info.size<44)throw new Error('The selected audio is empty or unreadable.')
  if(info.size>116*1024*1024)throw new Error('Choose a recording of at most one hour (116 MB).')
  const file=await open(path,'r')
  try {
    const header=Buffer.alloc(12);await file.read(header,0,12,0)
    if(header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE'||header.readUInt32LE(4)+8!==info.size)throw new Error('The WAV file is corrupt or incomplete.')
    let offset=12,format=false,dataOffset=0,dataSize=0
    while(offset+8<=info.size){
      const chunk=Buffer.alloc(8);await file.read(chunk,0,8,offset)
      const size=chunk.readUInt32LE(4),name=chunk.toString('ascii',0,4),start=offset+8
      if(start+size>info.size)throw new Error('The WAV file contains truncated audio.')
      if(name==='fmt '){
        const fmt=Buffer.alloc(16);if(size<16)throw new Error('Invalid WAV format.')
        await file.read(fmt,0,16,start)
        if(fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(2)!==1||fmt.readUInt32LE(4)!==16000||fmt.readUInt32LE(8)!==32000||fmt.readUInt16LE(12)!==2||fmt.readUInt16LE(14)!==16)throw new Error('Convert this file to mono, 16 kHz, 16-bit PCM WAV before uploading.')
        format=true
      }
      if(name==='data'){if(dataOffset)throw new Error('Multiple WAV audio chunks are unsupported.');dataOffset=start;dataSize=size}
      offset=start+size+(size%2)
    }
    if(offset!==info.size||!format||!dataSize||dataSize%2)throw new Error('The WAV file is empty or malformed.')
    if(dataSize>3600*32000)throw new Error('Choose a recording of at most one hour.')
    return {size:info.size,durationMs:dataSize/32,dataOffset,dataSize,mtimeMs:info.mtimeMs}
  } finally {await file.close()}
}
