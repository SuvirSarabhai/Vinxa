import Database from 'better-sqlite3'
import { randomBytes, randomUUID, scrypt as derive, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { LocalSuggestion, LocalTask, LocalTeamView, LocalUser } from '../shared/local-team'

const scrypt = promisify(derive)
// Deliberately conservative demo extractor. Suggestions always require review.
export function extractLocalActions(text:string):{title:string;ownerName:string;due:string;quote:string}[] {
  return text.split(/(?<=[.!?])\s+/).flatMap(quote => {
    const match = quote.trim().match(/^([\p{L}][\p{L} '-]{0,70}?)\s+(?:will have to|has to|needs to|will|must)\s+(.+?)(?:\s+by\s+(.+?))?[.!?]*$/iu)
    if (!match || /\b(?:not|never|maybe|might)\b/i.test(match[2])) return []
    return [{ownerName:match[1].trim(),title:match[2].trim(),due:(match[3]??'').replace(/[.!?]+$/,'').trim(),quote}]
  })
}

export class LocalTeamStore {
  readonly db:Database.Database
  userId:string|null = null
  constructor(path:string) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,role TEXT NOT NULL,salt TEXT NOT NULL,hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS suggestions(id TEXT PRIMARY KEY,reviewer TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,ownerName TEXT NOT NULL,due TEXT NOT NULL,quote TEXT NOT NULL,meeting TEXT NOT NULL,resolved INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL,owner TEXT NOT NULL REFERENCES users(id),assignedBy TEXT NOT NULL REFERENCES users(id),due TEXT NOT NULL,status TEXT NOT NULL,quote TEXT NOT NULL,meeting TEXT NOT NULL,createdAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notices(id TEXT PRIMARY KEY,recipient TEXT NOT NULL REFERENCES users(id),taskId TEXT NOT NULL REFERENCES tasks(id),message TEXT NOT NULL,read INTEGER NOT NULL DEFAULT 0);`)
  }
  user():LocalUser|null { return this.userId ? (this.db.prepare('SELECT id,name,email,role FROM users WHERE id=?').get(this.userId) as LocalUser)??null : null }
  requireManager():LocalUser { const user=this.user();if(user?.role!=='manager')throw new Error('Sign in as the local demo manager.');return user }
  async signup(name:string,email:string,password:string):Promise<void> {
    const salt=randomBytes(16).toString('hex'), hash=(await scrypt(password,salt,64) as Buffer).toString('hex')
    const id=randomUUID()
    this.db.transaction(()=>{
      if(this.db.prepare('SELECT 1 FROM users WHERE email=?').get(email.toLowerCase()))throw new Error('This email already has a local account.')
      const role=this.db.prepare('SELECT 1 FROM users LIMIT 1').get()?'member':'manager'
      this.db.prepare('INSERT INTO users VALUES (?,?,?,?,?,?)').run(id,name,email.toLowerCase(),role,salt,hash)
    })()
    this.userId=id
  }
  async signin(email:string,password:string):Promise<void> {
    const user=this.db.prepare('SELECT * FROM users WHERE email=?').get(email.toLowerCase()) as (LocalUser&{salt:string;hash:string})|undefined
    const hash=await scrypt(password,user?.salt??'local-demo-invalid-account',64) as Buffer
    if(!user||!timingSafeEqual(hash,Buffer.from(user.hash,'hex')))throw new Error('Incorrect email or password.')
    this.userId=user.id
  }
  suggest(id:string,meeting:string,value:Omit<LocalSuggestion,'id'|'meeting'>,reviewer=this.userId):void {
    if(!reviewer||!(this.db.prepare("SELECT 1 FROM users WHERE id=? AND role='manager'").get(reviewer)))return
    this.db.prepare('INSERT OR IGNORE INTO suggestions(id,reviewer,title,ownerName,due,quote,meeting) VALUES (?,?,?,?,?,?,?)')
      .run(id,reviewer,value.title,value.ownerName,value.due,value.quote,meeting)
  }
  assign(title:string,owner:string,due:string,suggestion?:string):void {
    const manager=this.requireManager()
    this.db.transaction(()=>{
      const member=this.db.prepare('SELECT name FROM users WHERE id=?').get(owner) as {name:string}|undefined
      if(!member)throw new Error('Choose a local team member.')
      const source=suggestion?this.db.prepare('SELECT * FROM suggestions WHERE id=? AND reviewer=? AND resolved=0').get(suggestion,manager.id) as LocalSuggestion|undefined:undefined
      if(suggestion&&!source)throw new Error('Suggestion has already been reviewed or is unavailable.')
      const id=randomUUID()
      this.db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(id,title,owner,manager.id,due,'pending',source?.quote??'',source?.meeting??'',Date.now())
      this.db.prepare('INSERT INTO notices(id,recipient,taskId,message) VALUES (?,?,?,?)').run(randomUUID(),owner,id,`${manager.name} assigned you: ${title}`)
      if(source)this.db.prepare('UPDATE suggestions SET resolved=1 WHERE id=?').run(source.id)
    })()
  }
  status(id:string,status:LocalTask['status']):void {
    const user=this.user(); if(!user)throw new Error('Sign in first.')
    this.db.transaction(()=>{
      const task=this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id) as LocalTask|undefined
      if(!task||(user.role!=='manager'&&task.owner!==user.id))throw new Error('This action is not assigned to you.')
      this.db.prepare('UPDATE tasks SET status=? WHERE id=?').run(status,id)
      if(task.status!==status&&task.assignedBy!==user.id)this.db.prepare('INSERT INTO notices(id,recipient,taskId,message) VALUES (?,?,?,?)').run(randomUUID(),task.assignedBy,id,`${user.name} marked ${task.title}: ${status}`)
    })()
  }
  view():LocalTeamView {
    const user=this.user()
    return {user,firstAccount:!this.db.prepare('SELECT 1 FROM users LIMIT 1').get(),
      users:user?this.db.prepare('SELECT id,name,email,role FROM users ORDER BY name').all() as LocalUser[]:[],
      tasks:user?(user.role==='manager'?this.db.prepare('SELECT * FROM tasks ORDER BY createdAt DESC').all():this.db.prepare('SELECT * FROM tasks WHERE owner=? ORDER BY createdAt DESC').all(user.id)) as LocalTask[]:[],
      suggestions:user?.role==='manager'?this.db.prepare('SELECT * FROM suggestions WHERE reviewer=? AND resolved=0 ORDER BY rowid DESC').all(user.id) as LocalSuggestion[]:[],
      notices:user?this.db.prepare('SELECT id,taskId,message,read FROM notices WHERE recipient=? ORDER BY rowid DESC LIMIT 100').all(user.id) as LocalTeamView['notices']:[]}
  }
  close():void { this.db.close() }
}
