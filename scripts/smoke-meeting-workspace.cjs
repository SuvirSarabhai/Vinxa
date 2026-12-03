require('./register-typescript.cjs')
const assert = require('node:assert/strict')
const {mkdtempSync,mkdirSync,writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join,resolve} = require('node:path')
const {randomUUID} = require('node:crypto')
const {_electron} = require('playwright-core')
const {MeetingStore} = require('../src/main/db/repository.ts')
const {MeetingAudioSpool} = require('../src/main/audio/spool.ts')

async function main() {
  const profile=mkdtempSync(join(tmpdir(),'vinxa-workspace-'))
  const artifacts=resolve('release/meeting-workspace'); mkdirSync(artifacts,{recursive:true})
  const store=new MeetingStore(profile), id=randomUUID()
  const config={title:'Workspace acceptance fixture',microphoneEnabled:true,systemAudioEnabled:true,microphoneDeviceId:null}
  store.create(id,config,Date.now()-60000)
  for(let i=0;i<100;i++) store.saveFinal({id:'segment-'+i,meetingId:id,source:i%2?'mic':'system',speakerId:null,text:'Discussion passage '+i+' describes compatibility requirements and unresolved dependencies.',startMs:i*200,endMs:(i+1)*200,isFinal:true})
  const spool=await MeetingAudioSpool.create(profile,id,config)
  for(const source of ['mic','system']) for(let i=0;i<300;i++) await spool.append(source,new Uint8Array(3200),{startSample:i*1600})
  store.audio(id,await spool.finalize()); store.recording(id,'completed',Date.now())
  store.replaceInsights(id,{summary:Array.from({length:30},(_,i)=>'## Topic '+i+'\n\nThe compatibility review identified operational dependencies that require investigation before the next release.').join('\n\n'),notes:[{title:'Initial compatibility review',bullets:[{text:'The requirements and schema dependencies remain unresolved pending a compatibility review.',sourceIds:['segment-0']}]}],decisions:[],actionItems:[]},'fixture','fixture',{summary:'segment-0',decisions:[],actions:[]})
  store.db.prepare('INSERT INTO bookmarks VALUES(?,?,?,?)').run(randomUUID(),id,10000,'Review dependency')
  const before=JSON.stringify(store.get(id).transcript);store.close()
  writeFileSync(join(profile,'phase2-hotkeys.json'),JSON.stringify({start:'Ctrl+Alt+7',pause:'Ctrl+Alt+8',stop:'Ctrl+Alt+9'}))
  const env={...process.env,VINXA_BACKEND:'local',VINXA_SMOKE_USER_DATA:profile,HF_HUB_OFFLINE:'1'}
  for(const key of ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','VINXA_CAPTURE_TEST']) delete env[key]
  let desktop; const checks=[],errors=[]
  try {
    desktop=await _electron.launch({executablePath:require('electron'),args:[resolve('.')],env,timeout:30000})
    const page=await desktop.firstWindow();page.on('pageerror',e=>errors.push(e.message))
    await page.getByRole('button',{name:'Meetings',exact:true}).click()
    await page.getByRole('button',{name:'Open meeting',exact:true}).click()
    await page.getByRole('heading',{name:'Workspace acceptance fixture'}).waitFor()
    await page.waitForFunction(()=>document.querySelector('audio')?.readyState>=1)
    checks.push('Saved audio metadata loaded through the managed protocol')
    for(const [width,height] of [[1280,800],[853,480]]) {
      await desktop.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),[width,height])
      await page.waitForTimeout(150)
      const state=await page.evaluate(()=>{
        const box=s=>document.querySelector(s).getBoundingClientRect().toJSON()
        return {width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,player:box('.saved-audio-player'),transcript:box('.saved-transcript'),content:box('.meeting-content-scroll')}
      })
      assert.ok(state.scrollWidth<=state.width+1,JSON.stringify(state))
      assert.ok(state.scrollHeight<=state.height+1,JSON.stringify(state))
      assert.ok(state.player.bottom<=state.height && state.transcript.height>60 && state.content.height>60,JSON.stringify(state))
      await page.locator('.saved-transcript').evaluate(node=>node.scrollTop=200)
      const position=await page.locator('.saved-transcript').evaluate(node=>node.scrollTop)
      for(const tab of ['Notes','Decisions','Actions','Bookmarks','Summary']) {
        await page.getByRole('tab',{name:tab,exact:true}).click()
        assert.equal(await page.locator('.saved-transcript').evaluate(node=>node.scrollTop),position)
      }
      assert.equal(await page.getByRole('tab').count(),5)
      assert.equal(await page.getByRole('tab',{name:'Transcript',exact:true}).count(),0)
      await page.screenshot({path:join(artifacts,`${width}x${height}.png`)})
      checks.push(`${width}x${height}: fixed shell, visible player, independent transcript, five persistent tabs`)
    }
    await page.getByRole('searchbox',{name:'Search transcript'}).fill('passage 50 ')
    assert.equal(await page.locator('.saved-transcript article').count(),1)
    await page.getByRole('button',{name:'Seek to 00:10',exact:true}).click()
    await page.waitForFunction(()=>Math.abs(document.querySelector('audio').currentTime-10)<.2)
    await page.locator('audio').evaluate(node=>node.play())
    await page.waitForFunction(()=>document.querySelector('audio').currentTime>10.1)
    await page.locator('audio').evaluate(node=>node.pause())
    assert.equal(await page.locator('audio').evaluate(node=>node.paused),true)
    await page.getByRole('slider',{name:'Playback volume'}).fill('0.5')
    assert.equal(await page.locator('audio').evaluate(node=>node.volume),0.5)
    await page.getByRole('combobox',{name:'Playback speed'}).selectOption('1.5')
    assert.equal(await page.locator('audio').evaluate(node=>node.playbackRate),1.5)
    await page.getByRole('tab',{name:'Bookmarks',exact:true}).click()
    await page.getByRole('button',{name:/Review dependency/}).click()
    await page.waitForFunction(()=>Math.abs(document.querySelector('audio').currentTime-10)<.2)
    assert.equal(JSON.stringify((await page.evaluate(id=>window.vinxaMeetings.get(id),id)).transcript),before)
    assert.deepEqual(errors,[])
    checks.push('Transcript search, timestamp seek, play/pause, volume, playback speed, bookmark seek and unchanged saved transcript')
    console.log(JSON.stringify({passed:true,checks,profile},null,2))
  } finally { await desktop?.close() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
