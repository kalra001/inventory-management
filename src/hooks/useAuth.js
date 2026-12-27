import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

export function useAuth() {
  const [session, setSession] = useState(null)
  const [loading, setLoading] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)
  const [roleInfo, setRoleInfo] = useState({ id: null, role: 'office' })
  const [mfaInfo, setMfaInfo] = useState({ id: null, pending: false })

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
    })

    return () => listener.subscription.unsubscribe()
  }, [])

  // UI-level gate only — the real enforcement is in the database's RLS
  // delete policies, which check the same profiles.is_admin flag
  useEffect(() => {
    const userId = session?.user?.id
    if (!userId) {
      setIsAdmin(false)
      return
    }
    supabase
      .from('profiles')
      .select('is_admin')
      .eq('id', userId)
      .single()
      .then(({ data }) => setIsAdmin(data?.is_admin ?? false))
  }, [session?.user?.id])

  // 'godown' logins only get the Challans page. UI-level only: the database rules
  // (godown_challans.sql) are what actually keep a godown login out of everything else.
  // A failed lookup (e.g. before that SQL has been run) is treated as a normal office login.
  useEffect(() => {
    const userId = session?.user?.id
    if (!userId) return
    supabase
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .single()
      .then(({ data }) => setRoleInfo({ id: userId, role: data?.role ?? 'office' }))
  }, [session?.user?.id])

  // 2-step login: a login that has an authenticator app set up must pass the code check
  // (aal2) before the app opens. A login without one is unaffected. A failed lookup is
  // treated as "no 2-step", so a network blip never locks the owner out of the app.
  useEffect(() => {
    const userId = session?.user?.id
    if (!userId) return
    supabase.auth.mfa
      .getAuthenticatorAssuranceLevel()
      .then(({ data }) => setMfaInfo({ id: userId, pending: data?.nextLevel === 'aal2' && data?.currentLevel !== 'aal2' }))
      .catch(() => setMfaInfo({ id: userId, pending: false }))
  }, [session?.user?.id, session?.access_token])

  const userId = session?.user?.id ?? null
  const mfaLoading = !!userId && mfaInfo.id !== userId
  const mfaPending = !!userId && mfaInfo.id === userId && mfaInfo.pending
  const roleLoading = !!userId && roleInfo.id !== userId
  const isGodown = !!userId && roleInfo.id === userId && roleInfo.role === 'godown'

  return {
    session,
    user: session?.user ?? null,
    isAdmin,
    isGodown,
    roleLoading,
    mfaLoading,
    mfaPending,
    loading,
    signOut: () => supabase.auth.signOut(),
  }
}
