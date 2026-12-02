require('./register-typescript.cjs')
const {readFileSync,writeFileSync}=require('node:fs')
const {resolve}=require('node:path')
const {evaluateNotes}=require('../src/main/insights/evaluation.ts')
const input=process.argv[2],output=process.argv[3]
if(!input){console.error('Usage: pnpm evaluate:intelligence annotations-and-results.json [report.json]\nSupply at least five annotated meetings with actual generated notes. See docs/meeting-intelligence.md.');process.exitCode=1}
else{
  const report=evaluateNotes(JSON.parse(readFileSync(resolve(input),'utf8')))
  if(output)writeFileSync(resolve(output),JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify(report,null,2))
}
