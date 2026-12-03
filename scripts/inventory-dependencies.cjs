// Read-only inventory. Run audits separately; an inventory is not a vulnerability scan.
const {readFileSync,writeFileSync,mkdirSync,readdirSync,realpathSync,existsSync}=require('node:fs')
const {join,resolve}=require('node:path')
const root=resolve(__dirname,'..'),output=join(root,'release','dependency-review')
const packages=[]
const pnpm=join(root,'node_modules','.pnpm')
if(existsSync(pnpm))for(const entry of readdirSync(pnpm)){
 const modules=join(pnpm,entry,'node_modules');if(!existsSync(modules))continue
 for(const name of readdirSync(modules)){
  const names=name.startsWith('@')?readdirSync(join(modules,name)).map(child=>name+'/'+child):[name]
  for(const full of names){
   const path=join(modules,full,'package.json')
   try{const actual=realpathSync(path),value=JSON.parse(readFileSync(actual,'utf8'));if(!packages.some(item=>item.name===value.name&&item.version===value.version))packages.push({name:value.name,version:value.version,declaredLicense:value.license??null,repository:value.repository??null})}catch{}
  }
 }
}
mkdirSync(output,{recursive:true})
writeFileSync(join(output,'node-inventory.json'),JSON.stringify({generatedAt:new Date().toISOString(),format:'Vinxa dependency inventory v1',vulnerabilityAuditPerformed:false,packages:packages.sort((a,b)=>String(a.name).localeCompare(String(b.name)))},null,2))
console.log(`Wrote inventory for ${packages.length} installed Node package versions to release/dependency-review. Review missing licenses; run pnpm audit separately.`)
