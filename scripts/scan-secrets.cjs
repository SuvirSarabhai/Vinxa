// Read-only scan. Matches are reported by file/rule only, never by secret value.
const {execFileSync}=require('node:child_process')
const {readFileSync,statSync,readdirSync,lstatSync}=require('node:fs')
const {resolve,join,relative,extname}=require('node:path')
const root=resolve(__dirname,'..'),files=new Set(),findings=[]
for(const name of execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean)){
 const file=resolve(root,name),part=relative(root,file)
 if(!part.startsWith('..')&&['.ts','.tsx','.js','.cjs','.json','.yaml','.yml','.md','.txt','.toml','.ini','.ps1','.cmd','.nsh','.env'].includes(extname(file)))files.add(file)
}
const args=process.argv.slice(2),logs=args.includes('--logs')?args[args.indexOf('--logs')+1]:undefined
function walk(path){for(const name of readdirSync(path)){const file=join(path,name),info=lstatSync(file);if(info.isSymbolicLink())continue;if(info.isDirectory())walk(file);else if(/\.(?:log|jsonl)$/.test(name))files.add(file)}}
if(logs)walk(resolve(logs))
const rules=[['provider-token',/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|hf_[A-Za-z0-9]{25,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/],['bearer-literal',/Bearer\s+[A-Za-z0-9!_.-]{30,}/]]
for(const file of files){
 try{
  if(statSync(file).size>10*1024*1024){findings.push({file:relative(root,file),rule:'oversized-file-needs-manual-review'});continue}
  const text=readFileSync(file,'utf8')
  for(const [rule,pattern]of rules)if(pattern.test(text))findings.push({file:relative(root,file),rule})
  for(const match of text.matchAll(/(?:apiKey|api_key|accessToken)\s*[:=]\s*['"]([^'"\r\n]{20,})['"]/g))if(!/^(?:test|fixture|dummy|example|fake|private-|your[-_ ]|<)/i.test(match[1]))findings.push({file:relative(root,file),rule:'possible-plaintext-credential'})
 }catch{findings.push({file:relative(root,file),rule:'unreadable-file'})}
}
console.log(JSON.stringify({scannedFiles:files.size,status:findings.length?'REVIEW REQUIRED':'NO PATTERN MATCHES',findings,limits:'Pattern scan only; manually review exports/logs and use a dedicated secret scanner before publishing. No matched secret values are printed.'},null,2))
if(findings.length)process.exitCode=1
