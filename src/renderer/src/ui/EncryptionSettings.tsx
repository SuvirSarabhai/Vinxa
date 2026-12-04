import { useEffect, useState } from 'react'
import { SettingStatus } from './SettingStatus'
import { LoadingSpinner } from './Loading'

export function EncryptionSettings() {
  const [status, setStatus] = useState('Checking profile protection…'), [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void window.vinxaPhase5.request({ type: 'overview' }).then(value => { if (active) setStatus(value.encryption ?? 'Protection could not be verified.') })
      .catch(() => { if (active) setError('Profile protection could not be checked.') })
    return () => { active = false }
  }, [])
  return <section className="panel"><h2>Local encryption</h2><p>{status}</p><SettingStatus quiet name="encryption" />
    <p className="field-help">Optional Windows EFS protects the profile on a supported Windows edition and NTFS drive. Custom recording folders and exports need their own protection.</p>
    <details className="settings-details"><summary>Before enabling encryption</summary><p>Back up your Windows EFS certificate with <code>cipher /x</code>. Losing that certificate can make encrypted files unrecoverable. Encryption is applied and verified after you quit and reopen Vinxa.</p></details>
    <div className="form-actions"><button disabled={busy} aria-busy={busy} onClick={async () => {
      setBusy(true); setError('')
      try { const value = await window.vinxaPhase5.request({ type: 'encryption' }); setStatus(value.message) }
      catch { setError('Encryption could not be requested. Stop recording and try again.') }
      finally { setBusy(false) }
    }}>{busy && <LoadingSpinner />}Enable EFS on next launch</button></div>
    {error && <p className="error" role="alert">{error}</p>}
  </section>
}
