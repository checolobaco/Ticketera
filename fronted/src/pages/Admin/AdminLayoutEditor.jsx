import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import api from '../../api';
import EventAdminMenu from '../../components/EventAdminMenu';

export default function AdminLayoutEditor() {
  const { id } = useParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [layout, setLayout] = useState({ grid_rows: 10, grid_cols: 15, stage_config: {} });
  const [seats, setSeats] = useState([]);
  const [ticketTypes, setTicketTypes] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    async function load() {
      try {
        setLoading(true);
        const [gridRes, ticketsRes] = await Promise.all([
          api.get(`/api/palcos/events/${id}/grid`),
          api.get(`/api/ticket-types?eventId=${id}`)
        ]);

        if (gridRes.data.layout) {
          setLayout(gridRes.data.layout);
        }
        setSeats(gridRes.data.seats || []);
        
        // Filter only GRUPAL ticket types for Palcos
        setTicketTypes(ticketsRes.data.filter(t => t.ticket_class === 'GRUPAL'));
      } catch (err) {
        console.error(err);
        setError('Error al cargar la grilla');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [id]);

  const handleSave = async () => {
    try {
      setSaving(true);
      await api.post(`/api/palcos/events/${id}/grid`, {
        grid_rows: layout.grid_rows,
        grid_cols: layout.grid_cols,
        stage_config: layout.stage_config,
        seats
      });
      alert('Diseño guardado correctamente');
    } catch (err) {
      console.error(err);
      alert('Error al guardar');
    } finally {
      setSaving(false);
    }
  };

  const addSeat = () => {
    if (ticketTypes.length === 0) {
        return alert('Debe crear un tipo de ticket GRUPAL primero.');
    }
    const newSeat = {
      code: `Palco ${seats.length + 1}`,
      capacity: 10,
      grid_row: 1,
      grid_col: 1,
      price_cents: ticketTypes[0].price_cents,
      ticket_type_id: ticketTypes[0].id,
      status: 'AVAILABLE'
    };
    setSeats([...seats, newSeat]);
  };

  if (loading) return <div>Cargando editor de mapa...</div>;

  return (
    <div className="stack-lg">
      <div>
        <h1 className="app-title">Editor de Mapa 2D</h1>
        <div className="app-subtitle">Evento #{id}</div>
      </div>

      <EventAdminMenu eventId={id} />

      {error && <div style={{ color: 'red' }}>{error}</div>}

      <div className="stack-md">
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn-primary" onClick={addSeat}>Añadir Palco</button>
          <button className="btn-secondary" onClick={handleSave} disabled={saving}>
            {saving ? 'Guardando...' : 'Guardar Mapa'}
          </button>
        </div>

        {/* Basic representation of seats for now */}
        <div style={{ background: '#fff', border: '1px solid #ccc', padding: 20, minHeight: 400 }}>
           <p>Grilla de {layout.grid_rows} x {layout.grid_cols}</p>
           {seats.map((seat, index) => (
             <div key={index} style={{ border: '1px solid #000', padding: 10, margin: 5, display: 'inline-block' }}>
               <input 
                 value={seat.code} 
                 onChange={e => {
                   const newSeats = [...seats];
                   newSeats[index].code = e.target.value;
                   setSeats(newSeats);
                 }} 
               />
               <div>Fila: <input type="number" style={{ width: 50 }} value={seat.grid_row} onChange={e => { const n = [...seats]; n[index].grid_row = Number(e.target.value); setSeats(n); }} /></div>
               <div>Columna: <input type="number" style={{ width: 50 }} value={seat.grid_col} onChange={e => { const n = [...seats]; n[index].grid_col = Number(e.target.value); setSeats(n); }} /></div>
             </div>
           ))}
        </div>
      </div>
    </div>
  );
}
