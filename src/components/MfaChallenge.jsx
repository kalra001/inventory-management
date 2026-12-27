import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// Shown after a correct password when the login has an authenticator app set up.
// Once the code is accepted the session becomes aal2 and the app opens by itself.
export default function MfaChallenge() {
  const [factorId, setFactorId] = useState(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.auth.mfa.listFactors().then(({ data, error: err }) => {
      if (err) { setError(err.message); return }
      const f = (data?.totp ?? []).find((x) => x.status === 'verified')
      if (f) setFactorId(f.id)
      else setError('No authenticator app found for this login.')
    })
  }, [])

  async function verify(e) {
    e.preventDefault()
    if (!factorId) return
    setBusy(true)
    setError(null)
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() })
    setBusy(false)
    if (err) {
      setError(err.message.toLowerCase().includes('invalid') ? 'That code is not right. Wait for a new one in the app and try again.' : err.message)
      setCode('')
    }
  }

  return (
    <div className="login-page">
      <form className="login-form" onSubmit={verify}>
        <h1>Enter your code</h1>
        <p className="hint">Open your authenticator app and type the 6-digit code for Inventory.</p>
        <label>
          6-digit code
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={busy || !factorId || code.length !== 6}>{busy ? 'Checking…' : 'Continue'}</button>
        <button type="button" className="link-button" onClick={() => supabase.auth.signOut()}>Use a different login</button>
      </form>
    </div>
  )
}
