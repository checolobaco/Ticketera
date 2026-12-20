import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';

export default function BarStaffTerminalHome() {
  const navigate = useNavigate();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function loadTerminals() {
      try {
        setLoading(true);
        const res = await api.get('/api/pos/my-terminals');
        if (cancelled) return;
        const list = res.data?.events || [];
        if (list.length === 1) {
          navigate(`/admin/events/${list[0].id}/pos/terminal`, { replace: true });
          return;
        }
        setEvents(list);
      } catch (err) {
        if (!cancelled) {
          setError(err?.response?.data?.message || 'No se pudieron cargar tus terminales asignados.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadTerminals();
    return () => { cancelled = true; };
  }, [navigate]);

  if (loading) {
    return <div style={{ padding: 24 }}>Cargando Terminal de Barra...</div>;
  }

  if (error) {
    return <div style={{ padding: 24, color: '#dc2626' }}>{error}</div>;
  }

  return (
    <div style={{ padding: 20 }}>
      <h2 style={{ marginTop: 0, marginBottom: 6 }}>⚡ Terminales de Barra Asignados</h2>
      <p style={{ color: '#64748b', fontSize: 14, marginTop: 0, marginBottom: 20 }}>
        Selecciona el evento donde vas a operar la caja en Terminal Barra.
      </p>

      {events.length === 0 ? (
        <div style={{ padding: 20, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 12, color: '#991b1b' }}>
          No tienes eventos ni cajas asignadas para operar en Terminal Barra. Contacta al administrador del evento.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 16 }}>
          {events.map((ev) => (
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
                <div style={{ fontWeight: 700, fontSize: 17, color: '#0f172a' }}>{ev.name}</div>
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
                onClick={() => navigate(`/admin/events/${ev.id}/pos/terminal`)}
                style={{ width: '100%' }}
              >
                ⚡ Abrir Terminal Barra
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
