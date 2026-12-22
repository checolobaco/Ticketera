import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';

export default function TaquillaStaffHome() {
  const navigate = useNavigate();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function loadBoxOfficeEvents() {
      try {
        setLoading(true);
        const res = await api.get('/api/orders/boxoffice/my-events');
        if (cancelled) return;
        const list = res.data?.events || [];
        if (list.length === 1 && list[0].is_boxoffice_enabled !== false) {
          navigate(`/admin/events/${list[0].id}/boxoffice`, { replace: true });
          return;
        }
        setEvents(list);
      } catch (err) {
        if (!cancelled) {
          setError(err?.response?.data?.message || 'No se pudieron cargar tus eventos asignados para Taquilla.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadBoxOfficeEvents();
    return () => { cancelled = true; };
  }, [navigate]);

  if (loading) {
    return <div style={{ padding: 24 }}>Cargando Taquilla...</div>;
  }

  if (error) {
    return <div style={{ padding: 24, color: '#dc2626' }}>{error}</div>;
  }

  return (
    <div style={{ padding: 20 }}>
      <h2 style={{ marginTop: 0, marginBottom: 6 }}>🎟️ Taquillas Asignadas</h2>
      <p style={{ color: '#64748b', fontSize: 14, marginTop: 0, marginBottom: 20 }}>
        Selecciona el evento donde vas a operar la Taquilla.
      </p>

      {events.length === 0 ? (
        <div style={{ padding: 20, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 12, color: '#991b1b' }}>
          No tienes eventos asignados para operar en Taquilla. Contacta al administrador del evento.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 16 }}>
          {events.map((ev) => {
            const enabled = ev.is_boxoffice_enabled !== false;
            return (
              <div
                key={ev.id}
                style={{
                  background: '#fff',
                  border: '1px solid #e2e8f0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 12
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <div style={{ fontWeight: 700, fontSize: 17, color: '#0f172a' }}>{ev.name}</div>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 999,
                        whiteSpace: 'nowrap',
                        background: enabled ? '#dcfce7' : '#fee2e2',
                        color: enabled ? '#166534' : '#991b1b'
                      }}
                    >
                      {enabled ? 'Habilitada' : 'Deshabilitada'}
                    </span>
                  </div>
                  {ev.venue_name && (
                    <div style={{ fontSize: 13, color: '#64748b', marginTop: 4 }}>📍 {ev.venue_name}</div>
                  )}
                  {ev.start_datetime && (
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                      📅 {new Date(ev.start_datetime).toLocaleDateString('es-CO', { timeZone: 'America/Bogota' })}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => navigate(`/admin/events/${ev.id}/boxoffice`)}
                  style={{ width: '100%' }}
                >
                  🎟️ Abrir Taquilla
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
