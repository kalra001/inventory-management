import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import MfaChallenge from './MfaChallenge'

export default function ProtectedRoute({ children }) {
  const { user, loading, isGodown, roleLoading, mfaLoading, mfaPending } = useAuth()
  const location = useLocation()

  if (loading || (user && (roleLoading || mfaLoading))) return <p className="page-loading">Loading…</p>
  if (!user) return <Navigate to="/login" replace />
  // password was right but the 6-digit code is still to be entered
  if (mfaPending) return <MfaChallenge />
  // a godown login only ever sees the Challans page
  if (isGodown && location.pathname !== '/challans') return <Navigate to="/challans" replace />

  return children
}
