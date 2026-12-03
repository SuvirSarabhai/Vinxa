# Consent and data-protection review record

Status: not externally reviewed. This checklist is not legal advice and is not a
claim of compliance with any recording or data-protection law.

Before wider distribution, an appropriate reviewer must assess the intended
jurisdictions, participant notification/consent flow, retention and deletion,
cloud speech/notes disclosures, Salesforce transmission, rights requests,
provider terms and exports/backups. Record the reviewer, date, release hash,
jurisdictions, evidence and required changes here after the review actually
occurs. Do not fill those fields with a fictitious approval.

Current product controls include explicit consent before capture, an independent
Vinxa microphone-mute notice, local/cloud mode disclosure, provider-specific notes
consent records, cloud-request constraints, explicit CRM-send review, off-by-default
retention with preview, per-meeting deletion, and typed profile reset.

Windows EFS is the current optional storage-encryption implementation. SQLCipher
and per-meeting AES-GCM are a different architecture and are not claimed by that
implementation. Users must understand EFS certificate/account key loss and that
external exports and independently copied backups are outside app deletion.
