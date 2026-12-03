const assert=require('node:assert/strict')
const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync}=require('node:fs')
const {execFileSync}=require('node:child_process')
const {join,resolve}=require('node:path')
const {tmpdir}=require('node:os')
const {_electron}=require('playwright-core')
async function main(){
  const folder=mkdtempSync(join(tmpdir(),'vinxa-import-smoke-')),profile=join(folder,'profile'),audio=join(folder,'source.wav'),artifacts=resolve('release/audio-import')
  mkdirSync(profile);mkdirSync(artifacts,{recursive:true})
  writeFileSync(join(profile,'phase5-speech.json'),JSON.stringify({twoStage:false,language:'en',model:'tiny.en',vadThreshold:.5,vadRelease:.35}))
  const speech="Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $f=New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono); $s.SetOutputToWaveFile($env:VINXA_AUDIO_FIXTURE_PATH,$f); $s.Speak('The team will review the project plan tomorrow. We need to test the database before the release.'); $s.Dispose()"
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',speech],{env:{...process.env,VINXA_AUDIO_FIXTURE_PATH:audio},windowsHide:true})
  writeFileSync(join(profile,'phase2-hotkeys.json'),JSON.stringify({start:'Ctrl+Alt+7',pause:'Ctrl+Alt+8',stop:'Ctrl+Alt+9'}))
  const env={...process.env,VINXA_BACKEND:'local',VINXA_SMOKE_USER_DATA:profile,VINXA_SPEECH_MODEL:'tiny.en',HF_HUB_OFFLINE:'1'}
  for(const key of ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','VINXA_CAPTURE_TEST'])delete env[key]
  const before=new Set(readdirSync(tmpdir()).filter(n=>n.startsWith('vinxa-audio-import-')))
  const source=readFileSync(audio),errors=[],checks=[];let desktop
  try{
    desktop=await _electron.launch({executablePath:require('electron'),args:[resolve('.')],env,timeout:30000})
    await desktop.evaluate(({dialog},path)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})},audio)
    const page=await desktop.firstWindow();page.on('pageerror',e=>errors.push(e.message))
    await page.getByRole('button',{name:'Tools',exact:true}).click()
    await page.getByRole('heading',{name:'Audio-to-Transcript',exact:true}).waitFor()
    await page.getByRole('button',{name:'Upload Audio',exact:true}).click()
    const tool=page.getByRole('region',{name:'Audio-to-Transcript',exact:true})
    await tool.getByText('source.wav',{exact:true}).waitFor()
    assert.equal((await page.evaluate(()=>window.vinxaMeetings.list())).meetings.length,0)
    await page.getByRole('button',{name:'Generate Transcript',exact:true}).click()
    let result
    for(let attempt=0;attempt<240;attempt++){
      result=await page.evaluate(()=>window.vinxaAudioImport.command({type:'view'}))
      if(['completed','failed','cancelled'].includes(result.status))break
      await page.waitForTimeout(500)
    }
    assert.equal(result.status,'completed',result.message);assert.ok(result.segments.length);assert.equal(result.model,'tiny.en')
    assert.equal((await page.evaluate(()=>window.vinxaMeetings.list())).meetings.length,0)
    checks.push('Tools upload and actual offline tiny.en transcription without creating a meeting')
    for(const format of ['txt','srt','vtt']){
      const output=join(artifacts,'transcript.'+format)
      await desktop.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},output)
      await page.getByRole('button',{name:'Export '+format.toUpperCase(),exact:true}).click()
      await page.getByRole('button',{name:'Export '+format.toUpperCase(),exact:true}).waitFor()
      for(let attempt=0;attempt<40;attempt++){try{if(readFileSync(output,'utf8').length)break}catch{}await page.waitForTimeout(50)}
      assert.ok(readFileSync(output,'utf8').length)
    }
    checks.push('TXT, SRT and VTT exported through native dialog workflow')
    await page.screenshot({path:join(artifacts,'tool.png'),fullPage:true})
    await page.getByRole('button',{name:'Save as Meeting',exact:true}).click()
    await page.getByRole('button',{name:'Open saved meeting',exact:true}).waitFor()
    const saved=await page.evaluate(()=>window.vinxaAudioImport.command({type:'view'}))
    const meeting=await page.evaluate(id=>window.vinxaMeetings.get(id),saved.savedMeetingId)
    assert.deepEqual(meeting.transcript.map(s=>s.text),result.segments.map(s=>s.text))
    assert.equal(meeting.insights,null)
    await page.getByRole('button',{name:'Open saved meeting',exact:true}).click()
    await page.getByRole('tab',{name:'Summary',exact:true}).waitFor()
    assert.ok(await page.locator('.saved-transcript article').count())
    assert.equal(await page.getByRole('tab').count(),5)
    checks.push('Explicit save retains exact recognized text and opens Part 1 workspace')
    assert.deepEqual(readFileSync(audio),source);assert.deepEqual(errors,[])
    assert.deepEqual(readdirSync(tmpdir()).filter(n=>n.startsWith('vinxa-audio-import-')&&!before.has(n)),[])
    checks.push('Source file unchanged and processing snapshot removed')
    console.log(JSON.stringify({passed:true,checks,profile},null,2))
  }finally{await desktop?.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
