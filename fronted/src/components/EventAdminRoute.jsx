import React, { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import api from '../api';
import RoleRoute from './RoleRoute';

export default function EventAdminRoute({ user, allow = ['ADMIN', 'STAFF'], requireTaquilla = false, children }) {
  const { id } = useParams();
  const [allowed, setAllowed] = useState(user?.role === 'ADMIN' ? true : null);

  useEffect(() => {
    if (!user || !allow.includes(user.role)) return;
    if (user.role === 'ADMIN') {
      setAllowed(true);
      return;
    }

    let cancelled = false;
    setAllowed(null);

    api.get(`/api/events/${id}/manual-purchase-access`)
      .then((res) => {
        if (cancelled) return;
        const data = res.data || {};
        if (user.role === 'TAQUILLA_STAFF' || requireTaquilla) {
          setAllowed(Boolean(data.is_admin || data.is_owner || data.can_access_taquilla));
        } else {
          setAllowed(Boolean(data.is_admin || data.is_owner || data.is_event_staff));
        }
      })
      .catch(() => {
        if (!cancelled) setAllowed(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, user?.id, user?.role, requireTaquilla]);

  if (!user || (allow.length && !allow.includes(user.role))) {
    return <RoleRoute user={user} allow={allow}>{children}</RoleRoute>;
  }

  if (allowed === null) {
    return <div className="app-card" style={{ padding: 24 }}>Verificando permisos del evento...</div>;
  }

  if (!allowed) {
    return <Navigate to={user.role === 'TAQUILLA_STAFF' ? '/taquilla-home' : '/admin'} replace />;
  }

  return children;
}
