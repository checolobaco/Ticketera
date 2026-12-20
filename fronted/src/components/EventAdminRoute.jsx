import React, { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import api from '../api';
import RoleRoute from './RoleRoute';

export default function EventAdminRoute({ user, allow = ['ADMIN', 'STAFF'], children }) {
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
        setAllowed(Boolean(data.is_admin || data.is_owner || data.is_event_staff));
      })
      .catch(() => {
        if (!cancelled) setAllowed(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, user?.id, user?.role]);

  if (!user || (allow.length && !allow.includes(user.role))) {
    return <RoleRoute user={user} allow={allow}>{children}</RoleRoute>;
  }

  if (allowed === null) {
    return <div className="app-card" style={{ padding: 24 }}>Verificando permisos del evento...</div>;
  }

  if (!allowed) {
    return <Navigate to="/admin" replace />;
  }

  return children;
}
