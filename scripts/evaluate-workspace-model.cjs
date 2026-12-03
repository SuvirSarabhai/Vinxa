// Explicit local-only evaluation. Never reads credentials or calls a cloud model.
require('./register-typescript.cjs')
const fs=require('node:fs')
const {generateNotes}=require('../src/main/insights/service.ts')
const {OllamaNotesProvider}=require('../src/main/insights/ollama.ts')
const {workspaceFixtures,timestampReview}=require('../src/main/insights/workspace-fixtures.ts')
const {actionSentence}=require('../src/shared/notes-format.ts')
async function main(){
  const model=process.argv[2], selection=process.argv[3] || 'all'
  if(!model)throw new Error('Pass an installed local Ollama model explicitly.')
  const report={model,provider:'ollama',fixtures:[],cloud:'UNVERIFIED: no paid provider calls requested for this evaluation'}
  for(const [name,transcript] of Object.entries(workspaceFixtures)){
    if(selection!=='all' && name!==selection)continue
    const started=Date.now()
    const result=await generateNotes(new OllamaNotesProvider(model,60000),transcript,6000,AbortSignal.timeout(60000),'en',{mic:'Navya',system:'Remote',you:'Navya'})
    const actions=result.insights?.actionItems.map(actionSentence) ?? []
    const quotes=[...(result.sources?.decisionQuotes??[]),...(result.sources?.actionQuotes??[])]
    report.fixtures.push({name,status:result.status,message:result.message,elapsedMs:Date.now()-started,
      actionsValid:actions.every(s=>/^[^:\n]+: .+/.test(s)),quotesValid:quotes.every(q=>transcript.some(s=>s.text.includes(q))),
      timestampReview:timestampReview(JSON.stringify(result.insights??{})),result})
  }
  fs.writeFileSync('tmp-task-local-model-evaluation.json',JSON.stringify(report,null,2))
  console.log(JSON.stringify(report.fixtures.map(({name,status,message,elapsedMs})=>({name,status,message,elapsedMs})),null,2))
}
main().catch(error=>{console.error(error.message);process.exitCode=1})
