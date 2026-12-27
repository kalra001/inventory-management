import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// 2-step login with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…).
// Each login turns it on for itself; logins that never do so keep signing in with a password only.
export default function Security() {
  const [factors, setFactors] = useState(null) // verified TOTP factors
  const [setup, setSetup] = useState(null) // { id, qr, secret } while enrolling
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  async function load() {
    const { data, error: err } = await supabase.auth.mfa.listFactors()
    if (err) { setError(err.message); setFactors([]); return }
    setFactors((data?.totp ?? []).filter((f) => f.status === 'verified'))
    return data
  }

  useEffect(() => { load() }, [])

  async function start() {
    setBusy(true)
    setError(null)
    setMessage(null)
    // an earlier set-up that was never confirmed would block a new one: clear those first
    const { data: all } = await supabase.auth.mfa.listFactors()
    for (const f of all?.all ?? []) {
      if (f.factor_type === 'totp' && f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id })
    }
    const { data, error: err } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` })
    setBusy(false)
    if (err) { setError(err.message); return }
    setSetup({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret })
    setCode('')
  }

  async function confirm(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId: setup.id, code: code.trim() })
    setBusy(false)
    if (err) { setError('That code is not right. Wait for a new one in the app and try again.'); setCode(''); return }
    setSetup(null)
    setMessage('2-step login is on. From now on you will be asked for a code after your password.')
    load()
  }

  async function cancelSetup() {
    if (setup) await supabase.auth.mfa.unenroll({ factorId: setup.id })
    setSetup(null)
    setError(null)
  }

  async function turnOff(factorId) {
    if (!window.confirm('Turn off 2-step login for this login? It will go back to password only.')) return
    setBusy(true)
    setError(null)
    const { error: err } = await supabase.auth.mfa.unenroll({ factorId })
    setBusy(false)
    if (err) { setError(err.message); return }
    setMessage('2-step login is off.')
    load()
  }

  const on = (factors?.length ?? 0) > 0

  return (
    <div className="page">
      <h1>2-step login</h1>
      <p className="hint">Adds a 6-digit code from an app on your phone after the password. A stolen or guessed password alone will then not open the app. This only affects the login you are signed in with.</p>

      {factors === null && <p>Loading…</p>}

      {factors !== null && !setup && (
        <div className="panel" style={{ maxWidth: '36rem' }}>
          <p><strong>Status: {on ? 'ON' : 'OFF'}</strong></p>
          {!on && <button type="button" onClick={start} disabled={busy}>Turn on 2-step login</button>}
          {on && factors.map((f) => (
            <div key={f.id} style={{ marginBottom: '0.5rem' }}>
              <span className="hint">Authenticator app, added {String(f.created_at).slice(0, 10)}</span>{' '}
              <button type="button" className="danger" onClick={() => turnOff(f.id)} disabled={busy}>Turn off</button>
            </div>
          ))}
          {message && <p className="hint">{message}</p>}
          {error && <p className="error">{error}</p>}
        </div>
      )}

      {setup && (
        <form className="panel" style={{ maxWidth: '36rem' }} onSubmit={confirm}>
          <p><strong>1.</strong> Install an authenticator app (Google Authenticator or Microsoft Authenticator) and scan this code:</p>
          <img src={setup.qr} alt="QR code to scan in the authenticator app" width="200" height="200" style={{ background: '#fff', padding: '0.5rem' }} />
          <p className="hint">Cannot scan? Type this key into the app instead: <strong style={{ wordBreak: 'break-all' }}>{setup.secret}</strong></p>
          <p><strong>2.</strong> Type the 6-digit code the app now shows:</p>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6-digit code"
            required
          />
          {error && <p className="error">{error}</p>}
          <div>
            <button type="submit" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Confirm and turn on'}</button>{' '}
            <button type="button" onClick={cancelSetup} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}
