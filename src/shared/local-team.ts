import { z } from 'zod'

export const localTeamChannel = 'local-team:command'
const text = z.string().trim().min(1).max(300)
export const localTeamCommand = z.discriminatedUnion('type', [
  z.object({type:z.literal('view')}),
  z.object({type:z.literal('signup'),name:text,email:z.email().max(250),password:z.string().min(8).max(128)}),
  z.object({type:z.literal('signin'),email:z.email().max(250),password:z.string().min(1).max(128)}),
  z.object({type:z.literal('signout')}),
  z.object({type:z.literal('assign'),title:text,owner:text,due:z.string().trim().max(200),suggestion:z.string().optional()}),
  z.object({type:z.literal('status'),id:text,status:z.enum(['pending','in-progress','done'])}),
  z.object({type:z.literal('read'),id:text}),
  z.object({type:z.literal('dismiss'),id:text}),
  z.object({type:z.literal('sample'),text:z.string().trim().min(1).max(2000)}),
  z.object({type:z.literal('import'),meetingId:text})
])
export type TeamCommand = z.infer<typeof localTeamCommand>
export interface LocalUser { id:string; name:string; email:string; role:'manager'|'member' }
export interface LocalTask { id:string; title:string; owner:string; assignedBy:string; due:string; status:'pending'|'in-progress'|'done'; quote:string; meeting:string; createdAt:number }
export interface LocalSuggestion { id:string; title:string; ownerName:string; due:string; quote:string; meeting:string }
export interface LocalTeamView {
  user:LocalUser|null; users:LocalUser[]; tasks:LocalTask[]; suggestions:LocalSuggestion[];
  notices:{id:string;taskId:string;message:string;read:number}[]; firstAccount:boolean
}
export interface LocalTeamApi { command(input:TeamCommand):Promise<LocalTeamView> }
