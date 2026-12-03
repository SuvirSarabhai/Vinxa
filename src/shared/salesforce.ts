import { z } from 'zod'
const field=z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/)
export const salesforceConfigSchema=z.object({
  origin:z.string().url().max(250).refine(value=>{try{const u=new URL(value);return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'&&/^[a-z0-9][a-z0-9.-]*\.my\.salesforce\.com$/i.test(u.hostname)}catch{return false}},'Use your HTTPS my.salesforce.com API instance origin, without a path.'),
  apiVersion:z.string().regex(/^v[4-9][0-9]\.0$/),objectName:field,externalIdField:field,parentField:field,contentField:field
}).strict().refine(value=>new Set([value.externalIdField,value.parentField,value.contentField]).size===3&&value.contentField!=='Name','Choose different fields; the content field cannot be Name.')
export type SalesforceConfig=z.infer<typeof salesforceConfigSchema>
export const salesforceViewSchema=z.object({configured:z.boolean(),config:salesforceConfigSchema.optional(),verifiedAt:z.number().optional()})
export const salesforceRecordId=z.string().regex(/^(?:[A-Za-z0-9]{15}|[A-Za-z0-9]{18})$/)
