const {_electron}=require('playwright-core')
const {mkdtempSync,mkdirSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join,resolve}=require('node:path')
const assert=require('node:assert/strict')
async function main(){
  const profile=mkdtempSync(join(tmpdir(),'vinxa-local-team-')),artifacts=resolve('release/local-team-smoke')
  mkdirSync(artifacts,{recursive:true})
  const env={...process.env,VINXA_BACKEND:'demo',VINXA_SMOKE_USER_DATA:profile}
  for(const name of ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','VINXA_CAPTURE_TEST'])delete env[name]
  let app
  const errors=[]
  const launch=async()=>{
    app=await _electron.launch({executablePath:require('electron'),args:[resolve('.')],env,timeout:60000})
    const page=await app.firstWindow();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message))
    await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Actions',exact:true}).click()
    return page
  }
  const fill=async(page,email,password)=>{await page.getByLabel('Email',{exact:true}).fill(email);await page.getByLabel('Password',{exact:true}).fill(password)}
  try{
    let page=await launch()
    await page.getByLabel('Name',{exact:true}).fill('Manager')
    await fill(page,'manager@example.com','manager-password')
    await page.getByRole('button',{name:'Sign up',exact:true}).click()
    await page.getByRole('heading',{name:'Manager',exact:true}).waitFor()
    await page.getByRole('button',{name:'Sign out / switch account',exact:true}).click()
    await page.getByRole('button',{name:'Create account',exact:true}).click()
    await page.getByLabel('Name',{exact:true}).fill('Navra')
    await fill(page,'navra@example.com','navra-password')
    await page.getByRole('button',{name:'Sign up',exact:true}).click()
    await page.getByRole('heading',{name:'Assigned to me',exact:true}).waitFor()
    await page.getByRole('button',{name:'Sign out / switch account',exact:true}).click()
    await page.getByRole('button',{name:'Use existing account',exact:true}).click()
    await fill(page,'manager@example.com','manager-password')
    await page.getByRole('button',{name:'Sign in',exact:true}).click()
    await page.getByText('Try without recording or import a saved meeting',{exact:true}).click()
    await page.getByRole('button',{name:'Extract demo suggestion',exact:true}).click()
    const suggestion=page.locator('form').filter({has:page.getByRole('heading',{name:'Review suggested action',exact:true})})
    await suggestion.waitFor()
    assert.equal(await suggestion.getByLabel('Due (as stated)',{exact:true}).inputValue(),'September')
    await suggestion.getByRole('button',{name:'Confirm assignment',exact:true}).click()
    await page.getByRole('heading',{name:'complete the integration',exact:true}).waitFor()
    await page.screenshot({path:join(artifacts,'manager.png'),fullPage:true})
    await page.getByRole('button',{name:'Sign out / switch account',exact:true}).click()
    await fill(page,'navra@example.com','navra-password')
    await page.getByRole('button',{name:'Sign in',exact:true}).click()
    await page.getByLabel('Status: complete the integration',{exact:true}).selectOption('done')
    await page.waitForFunction(async()=>(await window.vinxaLocalTeam.command({type:'view'})).tasks[0]?.status==='done')
    await page.screenshot({path:join(artifacts,'navra.png'),fullPage:true})
    await app.close();app=undefined
    page=await launch()
    await fill(page,'manager@example.com','manager-password')
    await page.getByRole('button',{name:'Sign in',exact:true}).click()
    await page.getByLabel('Status: complete the integration',{exact:true}).waitFor()
    assert.equal(await page.getByLabel('Status: complete the integration',{exact:true}).inputValue(),'done')
    assert.ok((await page.evaluate(()=>window.vinxaLocalTeam.command({type:'view'}))).notices.some(n=>n.message.includes('Navra marked')))
    assert.deepEqual(errors,[])
    console.log('PASS: local signup, signin, extraction, assignment, member completion, notifications and restart persistence. Artifacts: '+artifacts)
  }finally{if(app)await app.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1})
