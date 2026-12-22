import React from 'react'
import { Navigate } from 'react-router-dom'

export default function RoleRoute({ user, allow = [], children }) {
  if (!user) return <Navigate to="/login" replace />
  if (allow.length && !allow.includes(user.role)) {
    const fallback =
      user.role === 'BAR_STAFF'
        ? '/bar-terminal'
        : user.role === 'TAQUILLA_STAFF'
          ? '/taquilla-home'
          : '/events'
    return <Navigate to={fallback} replace />
  }
  return children
}
