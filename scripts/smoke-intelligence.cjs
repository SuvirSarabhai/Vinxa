require('./register-typescript.cjs')
const assert=require('node:assert/strict')
const {createServer}=require('node:http')
const {mkdtempSync,mkdirSync,writeFileSync,readFileSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join,resolve}=require('node:path')
const {randomUUID}=require('node:crypto')
const {_electron}=require('playwright-core')
const {MeetingStore}=require('../src/main/db/repository.ts')
const {notesSettingsSchema}=require('../src/shared/meetings.ts')

async function main(){
  const profile=mkdtempSync(join(tmpdir(),'vinxa-intelligence-ui-')),artifacts=resolve('release/intelligence-ui')
  mkdirSync(artifacts,{recursive:true})
  const report={passed:false,profile,checks:[],errors:[],requests:[],notes:'Real Electron/SQLite/PDF, synthetic transcripts and mock Ollama responses. No live-model quality claim.'}
  const store=new MeetingStore(profile),id=randomUUID(),other=randomUUID()
  for(const [i,meetingId] of [id,other].entries()){
    store.create(meetingId,{title:i ? 'Other Vinxa review' : 'Vinxa intelligence fixture',microphoneEnabled:true,systemAudioEnabled:false,microphoneDeviceId:null},Date.now()-60000+i)
    store.saveFinal({id:'source-'+i,meetingId,source:'mic',speakerId:'you',text:i ? 'Vinxa beta review is Monday.' : 'The API compatibility risk needs review before release. Navya will send the Vinxa plan on Friday. We agreed to ship the beta.',startMs:1000,endMs:5000,isFinal:true})
    store.recording(meetingId,'completed',Date.now())
    store.replaceInsights(meetingId,{summary:'Initial Vinxa summary',notes:[{title:'Release planning',bullets:[{text:'The API compatibility risk needs review before release.',sourceIds:['source-'+i]}]}],decisions:[{text:'Ship beta',atMs:1000}],actionItems:[{task:'Send plan',owner:'Navya',due:'Friday',status:'pending'}]},'fixture','mock',{summary:'source-'+i,decisions:['source-'+i],actions:['source-'+i]})
  }
  store.setSetting('notes',JSON.stringify(notesSettingsSchema.parse({ollamaModel:'vinxa-intelligence-mock'})))
  store.close()
  writeFileSync(join(profile,'phase2-hotkeys.json'),JSON.stringify({start:'Ctrl+Alt+7',pause:'Ctrl+Alt+8',stop:'Ctrl+Alt+9'}))
  let requests=[]
  const server=createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json')
    if(req.url==='/api/tags'){res.end(JSON.stringify({models:[{name:'vinxa-intelligence-mock'}]}));return}
    let raw='';for await(const chunk of req)raw+=chunk
    const body=JSON.parse(raw);requests.push(body)
    const prompt=body.messages.at(-1).content
    let content
    if(body.format.properties.citationIds){
      content=prompt.includes('unanswerablebudget') ? {status:'not-found',markdown:'Not found in saved transcript evidence.',citationIds:[]} :
        {status:'answered',markdown:'# Vinxa plan\n\n- Navya will send the plan.\n\n| Task | Owner |\n| --- | --- |\n| Send plan | Navya |\n\n```text\nVinxa\n```\n\n<script>alert(1)</script>\n\n![leak](https://evil.example/leak)\n\n[Review link](https://example.com)',citationIds:['1']}
    }else{
      const source=body.format.properties.summarySourceId.enum[0]
      content={summary:'Regenerated Vinxa summary',summarySourceId:source,notes:[{title:'Generated topic',bullets:[{text:'Generated note bullet',sourceIds:[source]}]}],decisions:[{text:'Ship beta',sourceId:source}],actionItems:[{task:'Send plan',owner:'Navya',due:null,status:'pending',sourceId:source}]}
    }
    res.end(JSON.stringify({message:{content:JSON.stringify(content)},done:true}))
  })
  const isolatedHTTP=process.env.VINXA_SMOKE_IN_PROCESS_HTTP==='1'
  await new Promise((resolveListen,reject)=>{server.once('error',reject);server.listen(isolatedHTTP?0:11434,'127.0.0.1',resolveListen)})
  let desktop
  try{
    const env={...process.env,VINXA_BACKEND:'local',VINXA_SMOKE_USER_DATA:profile,VINXA_SIDECAR_SOURCE:resolve('.'),HF_HUB_OFFLINE:'1'}
    for(const key of ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','VINXA_CAPTURE_TEST'])delete env[key]
    desktop=await _electron.launch({executablePath:require('electron'),args:[resolve('.')],env,timeout:30000})
    if(isolatedHTTP)await desktop.evaluate((_electron,port)=>{
      const original=globalThis.fetch
      globalThis.fetch=(input,init)=>{
        const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url)
        return original(url.origin==='http://127.0.0.1:11434'?'http://127.0.0.1:'+port+url.pathname+url.search:input,init)
      }
    },server.address().port)
    const page=await desktop.firstWindow()
    page.on('pageerror',e=>report.errors.push(e.message));page.on('request',req=>{if(/^https?:/.test(req.url()))report.requests.push(req.url())})
    const pass=text=>{report.checks.push(text);console.log('PASS:',text)}
    await page.getByRole('button',{name:'Meetings',exact:true}).click()
    await page.locator('.saved-meeting-list article').filter({hasText:'Vinxa intelligence fixture'}).getByRole('button',{name:'Open meeting'}).click()
    assert.equal(await page.getByRole('tab').count(),5)
    await page.getByRole('button',{name:'Edit summary',exact:true}).click()
    await page.getByRole('textbox',{name:'Summary',exact:true}).fill('Edited summary retained')
    await page.getByRole('button',{name:'Save edits',exact:true}).click()
    await page.getByText('Edited summary retained',{exact:true}).waitFor()
    await page.getByRole('tab',{name:'Notes',exact:true}).click()
    await page.getByRole('button',{name:'Edit notes',exact:true}).click()
    await page.getByRole('textbox',{name:'Note bullet',exact:true}).fill('Edited roadmapneedle for Vinxa')
    await page.getByRole('button',{name:'Save edits',exact:true}).click()
    await page.getByText('Edited roadmapneedle for Vinxa',{exact:true}).waitFor()
    assert.equal(await page.locator('.topic-notes .note-citations, .topic-notes time').count(),0)
    assert.equal(await page.getByRole('complementary',{name:'Meeting transcript',exact:true}).isVisible(),true)
    await page.locator('#passage-source-0 time').getByText('00:01').waitFor()
    pass('Five document tabs, inline editing, clean notes, and persistent transcript display')
    await page.getByRole('tab',{name:'Actions',exact:true}).click()
    await page.getByRole('button',{name:'Edit actions',exact:true}).click()
    await page.getByLabel('Owner',{exact:true}).fill('Aarav')
    await page.getByLabel('Due date',{exact:true}).fill('2026-12-04')
    await page.getByRole('button',{name:'Save edits',exact:true}).click()
    await page.getByText('Aarav: Send plan (Due: 2026-12-04)',{exact:true}).waitFor()
    await page.locator('.meeting-header summary').filter({hasText:/^Meeting options/}).click()
    await page.getByRole('button',{name:'Meeting tools and review',exact:true}).click()
    await page.getByRole('button',{name:'Mark as reviewed',exact:true}).click()
    await page.getByRole('button',{name:'Mark unreviewed',exact:true}).waitFor()
    await page.getByRole('button',{name:'Back to library',exact:true}).click()
    await page.getByLabel('Review status').selectOption('reviewed')
    assert.equal(await page.locator('.saved-meeting-list article').count(),1)
    await page.getByRole('button',{name:'Open meeting',exact:true}).click()
    pass('Editable owners/dates and persisted review filter')
    await page.getByText('Generation options',{exact:true}).click()
    await page.getByRole('button',{name:'Regenerate all notes',exact:true}).click()
    await page.waitForFunction(async id=>(await window.vinxaMeetings.get(id)).meeting.notesStatus==='completed',id)
    let saved=await page.evaluate(id=>window.vinxaMeetings.get(id),id)
    assert.equal(saved.insights.summary,'Edited summary retained')
    assert.equal(saved.insights.notes[0].bullets[0].text,'Edited roadmapneedle for Vinxa')
    assert.equal(saved.actions[0].owner,'Aarav')
    await page.getByRole('tab',{name:'Summary',exact:true}).click()
    await page.getByRole('checkbox',{name:/Replace edited text on regeneration/}).check()
    await desktop.evaluate(({dialog})=>{globalThis.confirmations=0;dialog.showMessageBox=async()=>{globalThis.confirmations++;return {response:0}}})
    await page.getByRole('button',{name:'Regenerate summary',exact:true}).click()
    for(let attempt=0;attempt<100 && await desktop.evaluate(()=>globalThis.confirmations)===0;attempt++) await new Promise(resolveWait=>setTimeout(resolveWait,25))
    assert.equal(await desktop.evaluate(()=>globalThis.confirmations),1)
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='Regenerate summary'&&!button.disabled))
    assert.equal((await page.evaluate(id=>window.vinxaMeetings.get(id),id)).insights.summary,'Edited summary retained')
    await desktop.evaluate(({dialog})=>{dialog.showMessageBox=async()=>{globalThis.confirmations++;return {response:1}}})
    await page.getByRole('button',{name:'Regenerate summary',exact:true}).click()
    await page.getByText('Regenerated Vinxa summary',{exact:true}).waitFor()
    assert.equal(await desktop.evaluate(()=>globalThis.confirmations),2)
    await page.locator('.meeting-header summary').filter({hasText:/^Meeting options/}).click()
    await page.getByRole('button',{name:'Meeting tools and review',exact:true}).click()
    await page.getByRole('button',{name:'Undo notes change',exact:true}).click()
    await page.getByText('Edited summary retained',{exact:true}).waitFor()
    pass('Regeneration keeps edits by default; native cancel/confirm and persisted undo work')
    await page.bringToFront()
    await desktop.evaluate(({BrowserWindow})=>{const main=BrowserWindow.getAllWindows().find(window=>window.getTitle()!=='Vinxa Transcript'&&window.isVisible());main?.focus()})
    await page.locator('summary').filter({hasText:/^Copy/}).click()
    await page.getByRole('button',{name:'Copy notes',exact:true}).click()
    await page.getByText('Notes copied as plain text.',{exact:true}).waitFor()
    assert.match(await desktop.evaluate(({clipboard})=>clipboard.readText()),/Edited roadmapneedle/)
    await page.locator('summary').filter({hasText:/^Copy/}).click()
    await page.getByRole('button',{name:'Copy Markdown',exact:true}).click()
    await page.getByText('Notes copied as Markdown.',{exact:true}).waitFor()
    const copied=await desktop.evaluate(({clipboard})=>clipboard.readText())
    assert.match(copied,/## Notes/)
    for(const [format,name] of [['Markdown','notes.md'],['PDF','notes.pdf']]){
      const path=join(artifacts,name)
      await desktop.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},path)
      await page.locator('.meeting-header summary').filter({hasText:/^Export/}).click()
      await page.getByRole('button',{name:'Export '+format,exact:true}).click()
      await page.getByText('Export saved: '+path,{exact:true}).waitFor()
    }
    assert.ok(readFileSync(join(artifacts,'notes.md'),'utf8').replace(/\r\n/g,'\n').includes(copied.replace(/\r\n/g,'\n')))
    assert.match(readFileSync(join(artifacts,'notes.pdf')).subarray(0,8).toString(),/^%PDF-/)
    await page.getByRole('tab',{name:'Notes',exact:true}).click()
    await page.screenshot({path:join(artifacts,'topic-notes.png'),fullPage:true})
    pass('Clipboard matches Markdown export; real PDF saved with topic notes')
    await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Ask Vinxa',exact:true}).click()
    const ask=page.getByRole('region',{name:'Ask Vinxa',exact:true})
    await ask.getByRole('textbox',{name:'Ask question'}).fill('What is the Vinxa plan?')
    await ask.getByRole('button',{name:'Ask Vinxa',exact:true}).click()
    await ask.getByRole('heading',{name:'Vinxa plan',exact:true}).waitFor()
    assert.equal(await ask.locator('table').count(),1)
    assert.equal(await ask.locator('img,script,iframe').count(),0)
    const citationWidth=await ask.locator('.segment > div').first().evaluate(node=>node.getBoundingClientRect().width)
    assert.ok(citationWidth>400,'Evidence must use the answer panel width, not the transcript time column')
    await desktop.evaluate(({dialog,shell})=>{globalThis.openedLinks=0;dialog.showMessageBox=async()=>({response:0});shell.openExternal=async()=>{globalThis.openedLinks++}})
    await ask.getByRole('button',{name:'Review link',exact:true}).click()
    await ask.getByText('Link opening cancelled.',{exact:true}).waitFor()
    assert.equal(await desktop.evaluate(()=>globalThis.openedLinks),0)
    await ask.getByRole('textbox',{name:'Ask question'}).fill('When is it due?')
    await ask.getByRole('button',{name:'Ask Vinxa',exact:true}).click()
    await page.waitForFunction(()=>document.querySelectorAll('.ask-turn').length===2)
    const askRequests=requests.filter(r=>r.format.properties.citationIds)
    assert.match(askRequests.at(-1).messages.at(-1).content,/What is the Vinxa plan/)
    await ask.screenshot({path:join(artifacts,'ask-answer.png')})
    await ask.locator('.ask-turn').last().locator('.segment button').first().click()
    await page.locator('.saved-transcript .search-match').waitFor()
    await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Ask Vinxa',exact:true}).click()
    await ask.getByLabel('Ask meeting scope').waitFor()
    await ask.getByLabel('Ask meeting scope').selectOption(id)
    await ask.getByRole('textbox',{name:'Ask question'}).fill('Vinxa unanswerablebudget')
    await ask.getByRole('button',{name:'Ask Vinxa',exact:true}).click()
    await ask.getByText('Not found in saved transcript evidence.',{exact:true}).waitFor()
    const scoped=requests.filter(r=>r.format.properties.citationIds).at(-1).messages.at(-1).content
    assert.ok(scoped.includes(id));assert.ok(!scoped.includes(other))
    assert.deepEqual(report.requests,[]);assert.deepEqual(report.errors,[])
    await page.screenshot({path:join(artifacts,'ask-vinxa.png'),fullPage:true})
    pass('Safe GFM, no remote media requests, confirmed links, follow-ups, exact citation navigation, scope and not-found')
    await desktop.close();desktop=undefined
    const reopened=new MeetingStore(profile)
    try{saved=reopened.get(id);assert.equal(saved.insights.summary,'Edited summary retained');assert.equal(saved.actions[0].owner,'Aarav');assert.equal(saved.intelligence.origins.notes,'edited')}finally{reopened.close()}
    pass('Edits and provenance survive Electron shutdown and database reopen')
    report.passed=true
  }catch(e){report.failure=String(e);const page=desktop?.windows()[0];if(page){await page.screenshot({path:join(artifacts,'failure.png'),fullPage:true}).catch(()=>{});report.body=await page.locator('body').innerText().catch(()=>'')}throw e}
  finally{await desktop?.close();await new Promise(resolveClose=>server.close(resolveClose));writeFileSync(join(artifacts,'report.json'),JSON.stringify(report,null,2))}
  console.log(JSON.stringify(report,null,2))
}
main().catch(e=>{console.error(e);process.exitCode=1})
