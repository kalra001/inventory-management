import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'

export default function ProtectedRoute({ children }) {
  const { user, loading, isGodown, roleLoading } = useAuth()
  const location = useLocation()

  if (loading || (user && roleLoading)) return <p className="page-loading">Loading…</p>
  if (!user) return <Navigate to="/login" replace />
  // a godown login only ever sees the Challans page
  if (isGodown && location.pathname !== '/challans') return <Navigate to="/challans" replace />

  return children
}
