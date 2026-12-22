import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import api from '../../api';
import EventAdminMenu from '../../components/EventAdminMenu';

export default function AdminBoxOffice() {
  const { id } = useParams();
  const user = JSON.parse(localStorage.getItem('user') || 'null');
  const isAdmin = user?.role === 'ADMIN';

  const [ticketTypes, setTicketTypes] = useState([]);
  const [quantities, setQuantities] = useState({});
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);

  // Status & Permissions
  const [eventName, setEventName] = useState('');
  const [isOwner, setIsOwner] = useState(false);
  const [isBoxofficeEnabled, setIsBoxofficeEnabled] = useState(true);
  const [staffList, setStaffList] = useState([]);
  const [myPermission, setMyPermission] = useState(true);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [addingStaff, setAddingStaff] = useState(false);

  // Form Options
  const [paymentMethod, setPaymentMethod] = useState('EFECTIVO'); // EFECTIVO, DATAFONO, TRANSFERENCIA
  const [amountReceived, setAmountReceived] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [toastMsg, setToastMsg] = useState(null); // { type: 'success' | 'error', text: string }

  useEffect(() => {
    if (errorMsg) {
      setToastMsg({ type: 'error', text: errorMsg });
    } else if (successMsg) {
      setToastMsg({ type: 'success', text: successMsg });
    } else {
      setToastMsg(null);
      return;
    }
    const timer = setTimeout(() => setToastMsg(null), 6000);
    return () => clearTimeout(timer);
  }, [successMsg, errorMsg]);

  // Cuadre y recogidas de efectivo de Taquilla
  const [cashSummary, setCashSummary] = useState(null);
  const [canViewAllCash, setCanViewAllCash] = useState(false);
  const [loadingCash, setLoadingCash] = useState(false);
  const [savingPickup, setSavingPickup] = useState(false);
  const [sendingCashAlert, setSendingCashAlert] = useState(false);
  const [pickupForm, setPickupForm] = useState({
    cashierUserId: '',
    pickupAmountCop: '',
    countedCashCop: '',
    notes: '',
    notifyWhatsApp: true
  });

  // Configuración independiente de Alertas WhatsApp de Taquilla
  const [waBoxOfficeConfig, setWaBoxOfficeConfig] = useState({
    phones: [],
    thresholdCop: 2000000,
    autoCashAlerts: true
  });
  const [newWaPhone, setNewWaPhone] = useState('');
  const [savingWaConfig, setSavingWaConfig] = useState(false);
  const [showWaConfig, setShowWaConfig] = useState(false);

  const syncWaConfig = (waObj) => {
    if (!waObj) return;
    setWaBoxOfficeConfig({
      phones: Array.isArray(waObj.recipients) ? waObj.recipients : [],
      thresholdCop: waObj.threshold_cop !== undefined ? Number(waObj.threshold_cop) : 2000000,
      autoCashAlerts: waObj.auto_cash_alerts !== false
    });
  };

  const loadCashSummary = async () => {
    try {
      setLoadingCash(true);
      const res = await api.get(`/api/orders/boxoffice/${id}/cash-summary`);
      if (res.data?.ok) {
        setCashSummary(res.data.summary || null);
        setCanViewAllCash(Boolean(res.data.canViewAll));
        syncWaConfig(res.data.summary?.whatsapp);
      }
    } catch (cErr) {
      console.warn('No se pudo cargar resumen de efectivo de taquilla:', cErr.message);
    } finally {
      setLoadingCash(false);
    }
  };

  useEffect(() => {
    async function loadData() {
      try {
        setLoading(true);

        // Fetch Event Details (boxoffice enabled status, name & owner)
        const evRes = await api.get(`/api/events/${id}`);
        let evIsOwner = false;
        if (evRes.data) {
          setEventName(evRes.data.name || '');
          if (evRes.data.is_boxoffice_enabled !== undefined) {
            setIsBoxofficeEnabled(evRes.data.is_boxoffice_enabled);
          }
          if (user?.id && Number(evRes.data.created_by_user_id) === Number(user.id)) {
            evIsOwner = true;
            setIsOwner(true);
          }
        }

        // Verify current user's Taquilla access reliably for all roles (ADMIN, STAFF, TAQUILLA_STAFF)
        try {
          const accessRes = await api.get(`/api/events/${id}/manual-purchase-access`);
          const accessData = accessRes.data || {};
          if (accessData.is_owner) {
            evIsOwner = true;
            setIsOwner(true);
          }
          if (!isAdmin && accessData.can_access_taquilla === false) {
            setMyPermission(false);
          } else {
            setMyPermission(true);
          }
        } catch (aErr) {
          console.warn('No se pudo verificar permiso de taquilla:', aErr);
        }

        // Fetch Ticket Types
        const tRes = await api.get(`/api/ticket-types?eventId=${id}`);
        setTicketTypes(tRes.data || []);

        // Fetch Staff List only for ADMIN or Event Owner (avoid 403 noise for TAQUILLA_STAFF)
        if (isAdmin || evIsOwner) {
          try {
            const sRes = await api.get(`/api/eventstaff/${id}/staff`);
            const staffData = Array.isArray(sRes.data) ? sRes.data : [];
            setStaffList(staffData);
          } catch (sErr) {
            console.warn('Could not fetch staff list:', sErr);
          }
        }

      } catch (err) {
        setErrorMsg('Error cargando los datos de la taquilla');
      } finally {
        setLoading(false);
      }
    }
    loadData();
    loadCashSummary();
  }, [id, isAdmin, user?.id]);

  // Admin Toggle BoxOffice Enable / Disable
  const handleToggleBoxoffice = async () => {
    try {
      setTogglingStatus(true);
      const next = !isBoxofficeEnabled;
      const res = await api.patch(`/api/events/${id}/boxoffice-status`, { enabled: next });
      setIsBoxofficeEnabled(res.data.is_boxoffice_enabled);
    } catch (err) {
      alert('Error al cambiar el estado de la Taquilla: ' + (err.response?.data?.error || err.message));
    } finally {
      setTogglingStatus(false);
    }
  };

  // Admin Toggle Staff Taquilla Permission
  const handleToggleStaffPermission = async (targetUserId, currentVal) => {
    try {
      const next = !currentVal;
      await api.patch(`/api/eventstaff/${id}/staff/${targetUserId}/taquilla-permission`, { can_access_taquilla: next });
      setStaffList(prev => prev.map(s => Number(s.user_id) === Number(targetUserId) ? { ...s, can_access_taquilla: next } : s));
    } catch (err) {
      alert('Error actualizando permiso: ' + (err.response?.data?.error || err.message));
    }
  };

  // Admin Add Staff Member
  const handleAddStaff = async (e) => {
    e.preventDefault();
    if (!newStaffEmail.trim()) return;
    try {
      setAddingStaff(true);
      const res = await api.post(`/api/eventstaff/${id}/staff`, { email: newStaffEmail.trim(), can_access_taquilla: true });
      const newStaff = res.data;
      setStaffList(prev => {
        const filtered = prev.filter(s => Number(s.user_id) !== Number(newStaff.user_id));
        return [...filtered, {
          ...newStaff,
          name: newStaff.user?.name || newStaff.name || newStaffEmail.trim(),
          email: newStaff.user?.email || newStaff.email || newStaffEmail.trim()
        }];
      });
      setNewStaffEmail('');
    } catch (err) {
      alert(err.response?.data?.error || 'No se pudo agregar al usuario. Verifica que esté registrado.');
    } finally {
      setAddingStaff(false);
    }
  };

  const handleQty = (tId, delta) => {
    setQuantities(prev => {
      const current = prev[tId] || 0;
      const next = Math.max(0, current + delta);
      return { ...prev, [tId]: next };
    });
  };

  const canGenerateZero = isAdmin || isOwner;

  const visibleTicketTypes = (canGenerateZero
    ? ticketTypes
    : ticketTypes.filter(t => t.status === 'ACTIVE' && Number(t.price_pesos) > 0)
  ).filter(t => !t.allow_installments);

  const selectedItems = visibleTicketTypes.filter(t => (quantities[t.id] || 0) > 0).map(t => ({
    ticket_type_id: t.id,
    quantity: quantities[t.id],
    price_pesos: t.price_pesos
  }));

  const totalPesos = selectedItems.reduce((acc, it) => acc + (it.price_pesos * it.quantity), 0);
  const change = amountReceived ? Math.max(0, Number(amountReceived) - totalPesos) : 0;

  const handleCheckout = async (autoCheckin) => {
    if (selectedItems.length === 0) {
      setErrorMsg('Debe seleccionar al menos un ticket');
      return;
    }

    if (!autoCheckin && !customerPhone && !customerEmail) {
      setErrorMsg('Debe ingresar al menos un número de WhatsApp o un Correo Electrónico para enviar los tickets');
      return;
    }

    setProcessing(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const payload = {
        eventId: id,
        items: selectedItems,
        paymentMethod: paymentMethod === 'EFECTIVO' ? 'CASH' : paymentMethod,
        autoCheckin,
        amountReceived: amountReceived ? Number(amountReceived) : null,
        customerPhone: customerPhone ? customerPhone.trim() : null,
        customerEmail: customerEmail ? customerEmail.trim() : null
      };

      const res = await api.post('/api/orders/boxoffice', payload);

      let msg = `Venta exitosa. ${res.data.createdTicketsCount} tickets generados.`;
      if (autoCheckin) {
        msg += ' Marcados como INGRESADOS automáticamente.';
      } else {
        const sentVia = [];
        if (res.data.whatsappSent) sentVia.push('WhatsApp');
        if (res.data.emailSent) sentVia.push('Correo Electrónico');
        if (sentVia.length > 0) {
          msg += ` QR enviado por ${sentVia.join(' y ')}.`;
        } else {
          msg += ' Orden creada (no se pudo enviar notificación digital).';
        }
      }

      setSuccessMsg(msg);
      setQuantities({});
      setAmountReceived('');
      setCustomerPhone('');
      setCustomerEmail('');
      loadCashSummary();

    } catch (err) {
      setErrorMsg(err?.response?.data?.error || 'Error procesando la venta');
    } finally {
      setProcessing(false);
    }
  };

  if (loading) return <div style={{ padding: 20 }}>Cargando taquilla...</div>;

  // BLOCKING CASE FOR STAFF: No permission
  if (!isAdmin && !myPermission) {
    return (
      <div className="stack-lg">
        <h1 className="app-title">Taquilla</h1>
        <EventAdminMenu eventId={id} />
        <div style={{ maxWidth: 600, margin: '40px auto', padding: 30, background: '#FEE2E2', border: '1px solid #FCA5A5', borderRadius: 16, textAlign: 'center' }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>⛔</div>
          <h2 style={{ color: '#991B1B', marginTop: 0 }}>Acceso denegado</h2>
          <p style={{ color: '#7F1D1D', fontSize: 16 }}>No tienes permiso para acceder a la Taquilla de este evento. Contacta al Administrador.</p>
        </div>
      </div>
    );
  }

  // BLOCKING CASE FOR STAFF: BoxOffice disabled
  if (!isAdmin && !isBoxofficeEnabled) {
    return (
      <div className="stack-lg">
        <h1 className="app-title">Taquilla</h1>
        <EventAdminMenu eventId={id} />
        <div style={{ maxWidth: 600, margin: '40px auto', padding: 30, background: '#FEF3C7', border: '1px solid #FCD34D', borderRadius: 16, textAlign: 'center' }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🔒</div>
          <h2 style={{ color: '#92400E', marginTop: 0 }}>Taquilla Deshabilitada</h2>
          <p style={{ color: '#78350F', fontSize: 16 }}>La Taquilla para este evento ha sido deshabilitada por el Administrador.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="stack-lg">
      <h1 className="app-title">Taquilla{eventName ? ` — ${eventName}` : ''}</h1>
      <EventAdminMenu eventId={id} />

      <div style={{ maxWidth: 650, margin: '0 auto', padding: '12px 10px', width: '100%', boxSizing: 'border-box' }}>

        {/* ======================================================== */}
        {/* ADMIN PANEL: TOGGLE SWITCH & STAFF PERMISSIONS (OPTION 1) */}
        {/* ======================================================== */}
        {isAdmin && (
          <div style={{ background: isBoxofficeEnabled ? '#F0FDF4' : '#FEF2F2', border: `1px solid ${isBoxofficeEnabled ? '#86EFAC' : '#FCA5A5'}`, padding: 14, borderRadius: 14, marginBottom: 20, boxSizing: 'border-box' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h3 style={{ margin: 0, color: isBoxofficeEnabled ? '#166534' : '#991B1B', display: 'flex', alignItems: 'center', gap: 8, fontSize: 16 }}>
                  <span>{isBoxofficeEnabled ? '🟢 Taquilla Habilitada' : '🔴 Taquilla Deshabilitada'}</span>
                </h3>
                <div style={{ fontSize: 13, color: isBoxofficeEnabled ? '#15803D' : '#991B1B', marginTop: 4 }}>
                  {isBoxofficeEnabled
                    ? 'Los usuarios autorizados pueden ingresar y realizar ventas.'
                    : 'La taquilla está bloqueada. Ningún usuario staff podrá cobrar entradas.'}
                </div>
              </div>

              <button
                onClick={handleToggleBoxoffice}
                disabled={togglingStatus}
                style={{
                  padding: '10px 16px',
                  borderRadius: 10,
                  border: 'none',
                  fontWeight: 'bold',
                  fontSize: 13,
                  cursor: togglingStatus ? 'not-allowed' : 'pointer',
                  background: isBoxofficeEnabled ? '#DC2626' : '#16A34A',
                  color: '#FFF',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.15)',
                  flexShrink: 0
                }}
              >
                {togglingStatus ? 'Cambiando...' : isBoxofficeEnabled ? '🔴 Deshabilitar Taquilla' : '🟢 Habilitar Taquilla'}
              </button>
            </div>

            {/* SECCIÓN OPCIÓN 1: PERMISOS DE USUARIOS / STAFF DE TAQUILLA */}
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${isBoxofficeEnabled ? '#BBF7D0' : '#FECACA'}` }}>
              <h4 style={{ margin: '0 0 8px 0', color: '#1E293B', fontSize: 15 }}>
                👥 Permisos de Usuarios para Taquilla
              </h4>
              <p style={{ margin: '0 0 12px 0', fontSize: 13, color: '#475569' }}>
                Selecciona qué usuarios del equipo tienen permiso para vender en la Taquilla de este evento:
              </p>

              {/* Formulario agregar usuario por correo */}
              <form onSubmit={handleAddStaff} style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
                <input
                  type="email"
                  value={newStaffEmail}
                  onChange={(e) => setNewStaffEmail(e.target.value)}
                  placeholder="Correo del usuario (Ej: vendedor@gmail.com)"
                  style={{ flex: '1 1 200px', minWidth: 0, padding: '10px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
                />
                <button
                  type="submit"
                  disabled={addingStaff || !newStaffEmail.trim()}
                  style={{ flex: '0 0 auto', padding: '10px 16px', borderRadius: 8, border: 'none', background: '#3B82F6', color: '#FFF', fontWeight: 'bold', fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}
                >
                  {addingStaff ? 'Guardando...' : '+ Dar Permiso'}
                </button>
              </form>

              {/* Lista de usuarios con checkbox */}
              {staffList.length === 0 ? (
                <div style={{ fontSize: 13, color: '#64748B', fontStyle: 'italic' }}>
                  No hay usuarios adicionales asignados a este evento aún. (Como Administrador, tú siempre tienes acceso).
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {staffList.map(s => (
                    <label
                      key={s.user_id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px 12px',
                        background: '#FFF',
                        borderRadius: 10,
                        border: '1px solid #E2E8F0',
                        cursor: 'pointer',
                        gap: 8,
                        boxSizing: 'border-box'
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                        <span style={{ fontWeight: 'bold', fontSize: 14, color: '#1E293B', display: 'inline-block' }}>{s.name || s.email}</span>
                        {s.name && <span style={{ fontSize: 12, color: '#64748B', display: 'block', wordBreak: 'break-all' }}>({s.email})</span>}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <input
                          type="checkbox"
                          checked={s.can_access_taquilla !== false}
                          onChange={() => handleToggleStaffPermission(s.user_id, s.can_access_taquilla !== false)}
                          style={{ width: 18, height: 18, cursor: 'pointer' }}
                        />
                        <span style={{ fontSize: 13, fontWeight: 600, color: s.can_access_taquilla !== false ? '#15803D' : '#991B1B' }}>
                          {s.can_access_taquilla !== false ? 'Permitido' : 'Bloqueado'}
                        </span>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ALERTA DE TAQUILLA DESHABILITADA PARA ADMIN */}
        {isAdmin && !isBoxofficeEnabled && (
          <div style={{ background: '#FEF3C7', border: '1px solid #FCD34D', color: '#92400E', padding: 14, borderRadius: 12, marginBottom: 16, fontWeight: 'bold', textAlign: 'center', fontSize: 13 }}>
            ⚠️ ATENCIÓN: La taquilla está deshabilitada actualmente. Puedes hacer pruebas como Administrador, pero los usuarios Staff no podrán realizar ventas hasta que la habilites arriba.
          </div>
        )}

        <div style={{ background: '#FFF', padding: '16px 14px', borderRadius: 12, border: '1px solid #E5E7EB', marginBottom: 20, boxSizing: 'border-box' }}>
          <h3 style={{ marginTop: 0, marginBottom: 14 }}>Seleccionar Entradas</h3>
          {visibleTicketTypes.map(t => {
            const qty = quantities[t.id] || 0;
            return (
              <div key={t.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 0', borderBottom: '1px solid #F3F4F6', gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0, paddingRight: 4 }}>
                  <div style={{ fontWeight: 'bold', fontSize: 15, wordBreak: 'break-word' }}>{t.name}</div>
                  <div style={{ color: '#6B7280', fontSize: 14, marginTop: 2 }}>${Number(t.price_pesos).toLocaleString('es-CO')}</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <button
                    onClick={() => handleQty(t.id, -1)}
                    style={{ width: 36, height: 36, borderRadius: '50%', background: '#F3F4F6', border: 'none', fontSize: 20, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  >-</button>
                  <span style={{ fontSize: 18, fontWeight: 'bold', width: 22, textAlign: 'center' }}>{qty}</span>
                  <button
                    onClick={() => handleQty(t.id, 1)}
                    style={{ width: 36, height: 36, borderRadius: '50%', background: '#E0E7FF', color: '#4F46E5', border: 'none', fontSize: 20, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  >+</button>
                </div>
              </div>
            );
          })}

          <div style={{ marginTop: 18, fontSize: 22, fontWeight: 'bold', textAlign: 'right' }}>
            Total: ${totalPesos.toLocaleString('es-CO')}
          </div>
        </div>

        <div style={{ background: '#FFF', padding: '16px 14px', borderRadius: 12, border: '1px solid #E5E7EB', marginBottom: 80, boxSizing: 'border-box' }}>
          <h3 style={{ marginTop: 0 }}>Detalles del Pago</h3>

          <div style={{ marginBottom: 16 }}>
            <label style={{ display: 'block', marginBottom: 6, fontWeight: 'bold', fontSize: 14 }}>Método de Pago</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              style={{ width: '100%', padding: 10, borderRadius: 6, border: '1px solid #D1D5DB', fontSize: 14, boxSizing: 'border-box' }}
            >
              <option value="EFECTIVO">Efectivo</option>
              <option value="DATAFONO">Datáfono</option>
              <option value="TRANSFERENCIA">Transferencia</option>
            </select>
          </div>

          {paymentMethod === 'EFECTIVO' && (
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <label style={{ fontWeight: 'bold', fontSize: 14 }}>Monto Recibido</label>
                {amountReceived !== '' && (
                  <button
                    type="button"
                    onClick={() => setAmountReceived('')}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#64748B',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      padding: 0
                    }}
                  >
                    Limpiar
                  </button>
                )}
              </div>
              <input
                type="number"
                value={amountReceived}
                onChange={(e) => setAmountReceived(e.target.value)}
                placeholder="¿Con cuánto pagan?"
                style={{ width: '100%', padding: 10, borderRadius: 6, border: '1px solid #D1D5DB', fontSize: 14, boxSizing: 'border-box' }}
              />
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginTop: 8 }}>
                {[
                  { label: '$10k', value: 10000 },
                  { label: '$20k', value: 20000 },
                  { label: '$50k', value: 50000 },
                  { label: '$100k', value: 100000 }
                ].map(b => (
                  <button
                    key={b.value}
                    type="button"
                    onClick={() => setAmountReceived(prev => String((Number(prev) || 0) + b.value))}
                    style={{
                      padding: '8px 6px',
                      borderRadius: 8,
                      border: '1px solid #CBD5E1',
                      background: '#F8FAFC',
                      color: '#0F172A',
                      fontWeight: 700,
                      fontSize: 13,
                      cursor: 'pointer'
                    }}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              {amountReceived && Number(amountReceived) > totalPesos && (
                <div style={{ marginTop: 8, color: '#059669', fontWeight: 'bold', fontSize: 17 }}>
                  Vueltas / Cambio: ${change.toLocaleString('es-CO')}
                </div>
              )}
            </div>
          )}

          <div style={{ marginBottom: 16 }}>
            <label style={{ display: 'block', marginBottom: 6, fontWeight: 'bold', fontSize: 14 }}>WhatsApp (Opcional)</label>
            <input
              type="text"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="Ej: +573001234567"
              style={{ width: '100%', padding: 10, borderRadius: 6, border: '1px solid #D1D5DB', fontSize: 14, boxSizing: 'border-box' }}
            />
          </div>

          <div style={{ marginBottom: 24 }}>
            <label style={{ display: 'block', marginBottom: 6, fontWeight: 'bold', fontSize: 14 }}>Correo Electrónico (Opcional)</label>
            <input
              type="email"
              value={customerEmail}
              onChange={(e) => setCustomerEmail(e.target.value)}
              placeholder="Ej: cliente@gmail.com (Opcional si no tiene WhatsApp)"
              style={{ width: '100%', padding: 10, borderRadius: 6, border: '1px solid #D1D5DB', fontSize: 14, boxSizing: 'border-box' }}
            />
          </div>

          <div style={{ display: 'flex', gap: 12, flexDirection: 'column' }}>
            {/*<button 
              onClick={() => handleCheckout(true)}
              disabled={processing || selectedItems.length === 0 || (!canGenerateZero && totalPesos === 0)}
              style={{ width: '100%', padding: 14, background: '#10B981', color: '#FFF', border: 'none', borderRadius: 8, fontWeight: 'bold', fontSize: 15, cursor: processing || selectedItems.length === 0 || (!canGenerateZero && totalPesos === 0) ? 'not-allowed' : 'pointer' }}
            >
              {processing ? 'Procesando...' : '💰 Cobrar y Dar Ingreso Automático'}
            </button>*/}

            <button
              onClick={() => handleCheckout(false)}
              disabled={processing || selectedItems.length === 0 || (!canGenerateZero && totalPesos === 0)}
              style={{ width: '100%', padding: 14, background: '#3B82F6', color: '#FFF', border: 'none', borderRadius: 8, fontWeight: 'bold', fontSize: 15, cursor: processing || selectedItems.length === 0 || (!canGenerateZero && totalPesos === 0) ? 'not-allowed' : 'pointer' }}
            >
              {processing ? 'Procesando...' : '📱 Cobrar y Enviar Entradas'}
            </button>

            {errorMsg && (
              <div
                role="alert"
                style={{
                  background: '#FEE2E2',
                  border: '1px solid #FCA5A5',
                  color: '#991B1B',
                  padding: '11px 12px',
                  borderRadius: 10,
                  fontSize: 13.5,
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 10
                }}
              >
                <span>❌ {errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg('')}
                  aria-label="Cerrar mensaje"
                  style={{ background: 'none', border: 'none', color: '#991B1B', fontWeight: 800, fontSize: 15, cursor: 'pointer', padding: 0, lineHeight: 1, flexShrink: 0 }}
                >
                  ✕
                </button>
              </div>
            )}

            {successMsg && (
              <div
                role="status"
                style={{
                  background: '#D1FAE5',
                  border: '1px solid #6EE7B7',
                  color: '#065F46',
                  padding: '11px 12px',
                  borderRadius: 10,
                  fontSize: 13.5,
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 10
                }}
              >
                <span>✅ {successMsg}</span>
                <button
                  type="button"
                  onClick={() => setSuccessMsg('')}
                  aria-label="Cerrar mensaje"
                  style={{ background: 'none', border: 'none', color: '#065F46', fontWeight: 800, fontSize: 15, cursor: 'pointer', padding: 0, lineHeight: 1, flexShrink: 0 }}
                >
                  ✕
                </button>
              </div>
            )}
          </div>
        </div>

        {/* SECCION ABONOS */}
        <div style={{ background: '#FFF', padding: '16px 14px', borderRadius: 12, border: '1px solid #E5E7EB', marginBottom: 80, boxSizing: 'border-box' }}>
          <h3 style={{ marginTop: 0 }}>Registrar Abono a Orden</h3>
          <p style={{ fontSize: 13, color: '#4b5563', marginBottom: 16 }}>Busque el número de orden de un Palco o Ticket en Abono para registrar un pago presencial (Efectivo/Datáfono).</p>

          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            <input
              type="text"
              placeholder="N° Orden (Ej: 1542)"
              id="abonoOrderId"
              style={{ flex: 1, padding: 10, borderRadius: 6, border: '1px solid #D1D5DB' }}
            />
            <button className="btn-primary" onClick={async () => {
              const oId = document.getElementById('abonoOrderId').value.trim();
              if (!oId) return;
              try {
                const amt = prompt('Ingrese el monto del abono en pesos (COP):');
                if (!amt) return;

                const res = await api.post(`/api/palcos/orders/${encodeURIComponent(oId)}/installments`, {
                  amount_cents: Number(amt) * 100,
                  payment_method: 'EFECTIVO_TAQUILLA'
                });
                const remPesos = Math.round(Number(res.data?.remaining_balance_cents || 0) / 100);
                alert(`Abono registrado correctamente. Saldo pendiente: $${remPesos.toLocaleString('es-CO')} COP`);
                loadCashSummary();
              } catch (e) {
                alert('Error registrando abono: ' + (e.response?.data?.error || e.message));
              }
            }}>Registrar Abono</button>
          </div>
        </div>

        {/* SECCION CUADRE Y RECOGIDAS DE EFECTIVO (TAQUILLA) */}
        {(() => {
          const totals = cashSummary?.totals || {};
          const waInfo = cashSummary?.whatsapp || {};
          const byCashier = cashSummary?.byCashier || [];
          const pickups = cashSummary?.pickups || [];

          const selectedCashierRow = pickupForm.cashierUserId
            ? byCashier.find(c => String(c.user_id) === String(pickupForm.cashierUserId))
            : null;
          const expectedForForm = selectedCashierRow
            ? Number(selectedCashierRow.cash_on_hand_cop || 0)
            : Number(totals.cash_on_hand_cop || 0);

          const hasCounted = String(pickupForm.countedCashCop).trim() !== '';
          const liveDiff = hasCounted ? Number(pickupForm.countedCashCop) - expectedForForm : null;
          const exceedsThreshold = Number(waInfo.threshold_cop || 0) > 0 && Number(totals.cash_on_hand_cop || 0) >= Number(waInfo.threshold_cop || 0);

          const canManageWaSettings = isAdmin || isOwner;

          const addBoxOfficePhone = () => {
            const digits = String(newWaPhone || '').replace(/\D/g, '');
            if (digits.length < 10) {
              alert('Ingresa un número de WhatsApp válido (mínimo 10 dígitos, ej: 3001234567).');
              return;
            }
            if (waBoxOfficeConfig.phones.includes(digits)) {
              setNewWaPhone('');
              return;
            }
            setWaBoxOfficeConfig(prev => ({
              ...prev,
              phones: [...prev.phones, digits]
            }));
            setNewWaPhone('');
          };

          const removeBoxOfficePhone = (phone) => {
            setWaBoxOfficeConfig(prev => ({
              ...prev,
              phones: prev.phones.filter(p => p !== phone)
            }));
          };

          const handleSaveWaConfig = async (e) => {
            e.preventDefault();
            try {
              setSavingWaConfig(true);
              let phonesToSave = [...waBoxOfficeConfig.phones];
              const pendingDigits = String(newWaPhone || '').replace(/\D/g, '');
              if (pendingDigits.length >= 10 && !phonesToSave.includes(pendingDigits)) {
                phonesToSave.push(pendingDigits);
              }
              const res = await api.put(`/api/orders/boxoffice/${id}/cash-settings`, {
                whatsappBoxofficeCashPhone: phonesToSave.join(','),
                boxofficeCashAlertThresholdCop: Number(waBoxOfficeConfig.thresholdCop || 0),
                autoBoxofficeCashAlerts: Boolean(waBoxOfficeConfig.autoCashAlerts)
              });
              if (res.data?.ok) {
                syncWaConfig(res.data.whatsapp);
                setNewWaPhone('');
                alert('✅ Configuración de Alertas de Taquilla guardada.');
                loadCashSummary();
              }
            } catch (err) {
              alert('Error guardando configuración Alertas de Taquilla: ' + (err.response?.data?.error || err.message));
            } finally {
              setSavingWaConfig(false);
            }
          };

          const handleSendCashPickupAlert = async () => {
            const configured = waInfo.recipients || [];
            let explicitTo = null;
            if (!configured.length) {
              const input = prompt('No hay números configurados en "Alertas WhatsApp de Taquilla".\nIngresa uno o varios números separados por coma (ej: 3001234567):');
              if (!input || !input.trim()) return;
              explicitTo = input.trim();
            } else {
              const amountPreview = Number(pickupForm.pickupAmountCop || expectedForForm || 0);
              const listText = configured.map(p => `+57 ${p}`).join(', ');
              if (!confirm(`¿Enviar alerta de recogida de efectivo ($${amountPreview.toLocaleString('es-CO')} COP) " a: ${listText}?`)) {
                return;
              }
            }

            try {
              setSendingCashAlert(true);
              const res = await api.post(`/api/orders/boxoffice/${id}/cash-alert`, {
                cashierUserId: pickupForm.cashierUserId || null,
                amountCop: String(pickupForm.pickupAmountCop).trim() !== '' ? Number(pickupForm.pickupAmountCop) : expectedForForm,
                to: explicitTo
              });
              const sentList = (res.data?.recipientsSent || []).map(p => `+57 ${p}`).join(', ');
              const failNote = (res.data?.recipientsFailed || []).length
                ? `\n⚠️ Fallaron: ${res.data.recipientsFailed.map(f => `+57 ${f.phone}`).join(', ')}`
                : '';
              alert(`✅ Alerta de recogida enviada por : ${sentList}.${failNote}`);
            } catch (err) {
              alert('Error enviando alerta WhatsApp: ' + (err.response?.data?.error || err.message));
            } finally {
              setSendingCashAlert(false);
            }
          };

          const handleRegisterPickup = async (e) => {
            e.preventDefault();
            const pickupAmt = String(pickupForm.pickupAmountCop).trim() === '' ? 0 : Number(pickupForm.pickupAmountCop);
            const countedRaw = String(pickupForm.countedCashCop).trim();
            if (pickupAmt <= 0 && countedRaw === '') {
              alert('Ingresa el monto a recoger o el efectivo contado en gaveta para hacer el cuadre.');
              return;
            }
            try {
              setSavingPickup(true);
              const res = await api.post(`/api/orders/boxoffice/${id}/cash-pickup`, {
                cashierUserId: pickupForm.cashierUserId || null,
                pickupAmountCop: pickupAmt,
                countedCashCop: countedRaw === '' ? null : Number(countedRaw),
                notes: pickupForm.notes.trim() || null,
                notifyWhatsApp: pickupForm.notifyWhatsApp
              });
              const p = res.data?.pickup || {};
              let msg = `✅ Registro #${p.id} guardado (${p.status}).\n- Recogido: $${Number(p.pickup_amount_cop || 0).toLocaleString('es-CO')} COP\n- Diferencia: $${Number(p.difference_cop || 0).toLocaleString('es-CO')} COP`;
              if (res.data?.whatsappResult?.sentTo?.length) {
                msg += `\n- WhatsApp enviado a: ${res.data.whatsappResult.sentTo.map(n => `+57 ${n}`).join(', ')}`;
              } else if (res.data?.whatsappError) {
                msg += `\n⚠️ No se pudo enviar WhatsApp: ${res.data.whatsappError}`;
              }
              alert(msg);
              setPickupForm(prev => ({
                ...prev,
                pickupAmountCop: '',
                countedCashCop: '',
                notes: ''
              }));
              loadCashSummary();
            } catch (err) {
              alert('Error registrando recogida/cuadre: ' + (err.response?.data?.error || err.message));
            } finally {
              setSavingPickup(false);
            }
          };

          return (
            <div style={{ background: '#FFF', padding: '16px 14px', borderRadius: 12, border: exceedsThreshold ? '2px solid #F59E0B' : '1px solid #E5E7EB', marginBottom: 80, boxSizing: 'border-box' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                <div>
                  <h3 style={{ margin: 0 }}>Cuadre y Recogidas de Efectivo</h3>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                    Control de efectivo en taquilla y alertas
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {canManageWaSettings && (
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={() => setShowWaConfig(v => !v)}
                      style={{
                        padding: '7px 12px',
                        fontSize: 12,
                        borderColor: (waInfo.recipients || []).length === 0 ? '#F59E0B' : undefined,
                        color: (waInfo.recipients || []).length === 0 ? '#92400E' : undefined,
                        background: (waInfo.recipients || []).length === 0 ? '#FFFBEB' : undefined
                      }}
                    >
                      ⚙️ Alertas ({(waInfo.recipients || []).length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-outline"
                    onClick={loadCashSummary}
                    disabled={loadingCash}
                    style={{ padding: '7px 12px', fontSize: 12 }}
                  >
                    {loadingCash ? 'Actualizando...' : '🔄 Actualizar'}
                  </button>
                  <button
                    type="button"
                    onClick={handleSendCashPickupAlert}
                    disabled={sendingCashAlert}
                    style={{
                      padding: '7px 12px',
                      borderRadius: 8,
                      border: 'none',
                      background: '#25D366',
                      color: '#FFF',
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: sendingCashAlert ? 'wait' : 'pointer'
                    }}
                  >
                    {sendingCashAlert ? 'Enviando...' : '📲 Solicitar Recogida '}
                  </button>
                </div>
              </div>

              {exceedsThreshold && (
                <div style={{ background: '#FEF3C7', border: '1px solid #FCD34D', color: '#92400E', padding: '8px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, marginBottom: 12 }}>
                  ⚠️ El efectivo actual en taquilla supera el umbral de seguridad (${Number(waInfo.threshold_cop).toLocaleString('es-CO')} COP). Se recomienda realizar recogida.
                </div>
              )}

              {/* Configuración independiente de Alertas WhatsApp de Taquilla (ADMIN / Dueño) */}
              {canManageWaSettings && (showWaConfig || (waInfo.recipients || []).length === 0) && (
                <form
                  onSubmit={handleSaveWaConfig}
                  style={{
                    background: '#F0FDF4',
                    border: '1px solid #86EFAC',
                    borderRadius: 10,
                    padding: 12,
                    marginBottom: 14
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: '#166534' }}>
                      Configuración de Alertas de Taquilla
                    </div>
                    {showWaConfig && (waInfo.recipients || []).length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowWaConfig(false)}
                        style={{ background: 'none', border: 'none', color: '#166534', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}
                      >
                        Ocultar
                      </button>
                    )}
                  </div>
                  {/*
                  <div style={{ fontSize: 11.5, color: '#15803D', marginBottom: 10 }}>
                    Estos destinatarios y umbral son <strong>exclusivos de Taquilla</strong> e independientes de las alertas del POS Barra.
                  </div>
                    */}
                  {/* Chips de teléfonos */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    {waBoxOfficeConfig.phones.length === 0 ? (
                      <span style={{ fontSize: 12, color: '#64748B', fontStyle: 'italic' }}>
                        Sin números configurados aún para Taquilla.
                      </span>
                    ) : (
                      waBoxOfficeConfig.phones.map(phone => (
                        <span
                          key={phone}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            background: '#DCFCE7',
                            color: '#14532D',
                            border: '1px solid #86EFAC',
                            borderRadius: 999,
                            padding: '3px 9px',
                            fontSize: 12,
                            fontWeight: 700
                          }}
                        >
                          +57 {phone}
                          <button
                            type="button"
                            onClick={() => removeBoxOfficePhone(phone)}
                            title="Quitar número"
                            style={{ background: 'none', border: 'none', color: '#166534', cursor: 'pointer', fontWeight: 800, padding: 0, lineHeight: 1 }}
                          >
                            ×
                          </button>
                        </span>
                      ))
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                    <input
                      type="text"
                      placeholder="Ej: 3001234567"
                      value={newWaPhone}
                      onChange={e => setNewWaPhone(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addBoxOfficePhone();
                        }
                      }}
                      style={{ flex: '1 1 180px', minWidth: 0, padding: '7px 10px', borderRadius: 6, border: '1px solid #86EFAC', fontSize: 13, background: '#FFF' }}
                    />
                    <button
                      type="button"
                      onClick={addBoxOfficePhone}
                      style={{ padding: '7px 12px', borderRadius: 6, border: '1px solid #16A34A', background: '#FFF', color: '#166534', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
                    >
                      + Agregar
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10, alignItems: 'end', marginBottom: 10 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#166534', marginBottom: 4 }}>
                        Umbral de alerta en efectivo (COP)
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={waBoxOfficeConfig.thresholdCop}
                        onChange={e => setWaBoxOfficeConfig(prev => ({ ...prev, thresholdCop: e.target.value }))}
                        style={{ width: '100%', padding: '7px 10px', borderRadius: 6, border: '1px solid #86EFAC', fontSize: 13, background: '#FFF', boxSizing: 'border-box' }}
                      />
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#14532D', cursor: 'pointer', paddingBottom: 6 }}>
                      <input
                        type="checkbox"
                        checked={waBoxOfficeConfig.autoCashAlerts}
                        onChange={e => setWaBoxOfficeConfig(prev => ({ ...prev, autoCashAlerts: e.target.checked }))}
                        style={{ width: 16, height: 16 }}
                      />
                      <span>Enviar alerta automática al superar el umbral</span>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={savingWaConfig}
                    style={{ width: '100%', padding: 9, borderRadius: 8, border: 'none', background: '#16A34A', color: '#FFF', fontWeight: 700, fontSize: 13, cursor: savingWaConfig ? 'wait' : 'pointer' }}
                  >
                    {savingWaConfig ? 'Guardando...' : '💾 Guardar Configuración de Taquilla'}
                  </button>
                </form>
              )}

              {/* Tarjetas KPI */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 14 }}>
                <div style={{ background: exceedsThreshold ? '#FEF2F2' : '#F0FDF4', border: `1px solid ${exceedsThreshold ? '#FECACA' : '#BBF7D0'}`, borderRadius: 10, padding: 10 }}>
                  <div style={{ fontSize: 11, color: '#475569', fontWeight: 600 }}>Efectivo en Caja</div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: exceedsThreshold ? '#B91C1C' : '#15803D', marginTop: 2 }}>
                    ${Number(totals.cash_on_hand_cop || 0).toLocaleString('es-CO')}
                  </div>
                </div>
                <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: 10 }}>
                  <div style={{ fontSize: 11, color: '#475569', fontWeight: 600 }}>Ventas + Abonos Efectivo</div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>
                    ${Number(totals.gross_cash_cop || 0).toLocaleString('es-CO')}
                  </div>
                </div>
                <div style={{ background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: 10, padding: 10 }}>
                  <div style={{ fontSize: 11, color: '#1E40AF', fontWeight: 600 }}>Total Recogido</div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#1D4ED8', marginTop: 2 }}>
                    ${Number(totals.picked_up_cop || 0).toLocaleString('es-CO')}
                  </div>
                </div>
                <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: 10 }}>
                  <div style={{ fontSize: 11, color: '#475569', fontWeight: 600 }}>Datáfono / Transf.</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#334155', marginTop: 3 }}>
                    ${Number((totals.datafono_sales_cop || 0) + (totals.transfer_sales_cop || 0)).toLocaleString('es-CO')}
                  </div>
                </div>
              </div>

              {/* Desglose por taquillero (solo ADMIN/Dueño) */}
              {canViewAllCash && byCashier.length > 0 && (
                <div style={{ marginBottom: 14, overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: 8 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, minWidth: 480 }}>
                    <thead>
                      <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left', color: '#475569' }}>
                        <th style={{ padding: '7px 10px' }}>Taquillero</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right' }}>Ventas Efec.</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right' }}>Abonos Efec.</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right' }}>Recogido</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right' }}>En Mano</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right' }}>Acción</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byCashier.map((c, idx) => (
                        <tr key={c.user_id ?? `gen_${idx}`} style={{ borderBottom: '1px solid #F1F5F9' }}>
                          <td style={{ padding: '7px 10px', fontWeight: 600 }}>{c.user_name}</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right' }}>${Number(c.cash_sales_cop || 0).toLocaleString('es-CO')}</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right' }}>${Number(c.cash_abonos_cop || 0).toLocaleString('es-CO')}</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right', color: '#1D4ED8' }}>${Number(c.picked_up_cop || 0).toLocaleString('es-CO')}</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700, color: '#15803D' }}>${Number(c.cash_on_hand_cop || 0).toLocaleString('es-CO')}</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right' }}>
                            {c.user_id && (
                              <button
                                type="button"
                                onClick={() => setPickupForm(prev => ({
                                  ...prev,
                                  cashierUserId: String(c.user_id),
                                  pickupAmountCop: c.cash_on_hand_cop > 0 ? String(c.cash_on_hand_cop) : ''
                                }))}
                                style={{ padding: '3px 8px', fontSize: 11, background: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE', borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}
                              >
                                Seleccionar
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Formulario de Recogida / Cuadre */}
              <form onSubmit={handleRegisterPickup} style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: 12, marginBottom: 16 }}>
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 10, color: '#0F172A' }}>
                  Registrar Recogida / Cuadre de Efectivo
                </div>

                {canViewAllCash && (
                  <div style={{ marginBottom: 10 }}>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Responsable / Taquillero</label>
                    <select
                      value={pickupForm.cashierUserId}
                      onChange={e => setPickupForm(prev => ({ ...prev, cashierUserId: e.target.value }))}
                      style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid #CBD5E1', fontSize: 13, background: '#FFF' }}
                    >
                      <option value="">Toda la Taquilla (General — ${Number(totals.cash_on_hand_cop || 0).toLocaleString('es-CO')})</option>
                      {byCashier.filter(c => c.user_id).map(c => (
                        <option key={c.user_id} value={String(c.user_id)}>
                          {c.user_name} (En mano: ${Number(c.cash_on_hand_cop || 0).toLocaleString('es-CO')})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10, marginBottom: 10 }}>
                  <div>
                    <label style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      <span>Efectivo contado (opcional)</span>
                      <button
                        type="button"
                        onClick={() => setPickupForm(prev => ({ ...prev, countedCashCop: String(Math.max(0, expectedForForm)) }))}
                        style={{ background: 'none', border: 'none', color: '#2563EB', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0 }}
                      >
                        = Esperado (${expectedForForm.toLocaleString('es-CO')})
                      </button>
                    </label>
                    <input
                      type="number"
                      min="0"
                      placeholder="Para hacer cuadre completo"
                      value={pickupForm.countedCashCop}
                      onChange={e => setPickupForm(prev => ({ ...prev, countedCashCop: e.target.value }))}
                      style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
                    />
                    {hasCounted && (
                      <div style={{ fontSize: 11, fontWeight: 700, marginTop: 4, color: liveDiff === 0 ? '#15803D' : liveDiff > 0 ? '#1D4ED8' : '#B91C1C' }}>
                        {liveDiff === 0
                          ? '✅ CUADRADO ($0)'
                          : liveDiff > 0
                            ? `SOBRANTE: +$${liveDiff.toLocaleString('es-CO')}`
                            : `FALTANTE: -$${Math.abs(liveDiff).toLocaleString('es-CO')}`}
                      </div>
                    )}
                  </div>

                  <div>
                    <label style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                      <span>Monto a recoger / entregar (COP)</span>
                      <button
                        type="button"
                        onClick={() => setPickupForm(prev => ({ ...prev, pickupAmountCop: String(Math.max(0, expectedForForm)) }))}
                        style={{ background: 'none', border: 'none', color: '#2563EB', fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0 }}
                      >
                        Recoger todo
                      </button>
                    </label>
                    <input
                      type="number"
                      min="0"
                      placeholder="Ej: 500000"
                      value={pickupForm.pickupAmountCop}
                      onChange={e => setPickupForm(prev => ({ ...prev, pickupAmountCop: e.target.value }))}
                      style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
                    />
                  </div>
                </div>

                <div style={{ marginBottom: 10 }}>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Observaciones</label>
                  <input
                    type="text"
                    placeholder="Ej: Recogida parcial entregada a Seguridad"
                    value={pickupForm.notes}
                    onChange={e => setPickupForm(prev => ({ ...prev, notes: e.target.value }))}
                    style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
                  />
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#334155', marginBottom: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={pickupForm.notifyWhatsApp}
                    onChange={e => setPickupForm(prev => ({ ...prev, notifyWhatsApp: e.target.checked }))}
                    style={{ width: 16, height: 16 }}
                  />
                  <span>
                    Enviar alerta al registrar ({(waInfo.recipients || []).length > 0
                      ? `${waInfo.recipients.length} destinatario(s) de Alertas WhatsApp de Taquilla`
                      : 'sin números configurados aún en Alertas WhatsApp de Taquilla'})
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={savingPickup}
                  style={{ width: '100%', padding: 11, background: '#0F172A', color: '#FFF', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: 14, cursor: savingPickup ? 'wait' : 'pointer' }}
                >
                  {savingPickup ? 'Registrando...' : '💵 Registrar Recogida / Cuadre'}
                </button>
              </form>

              {/* Historial de Recogidas y Cuadres */}
              <div>
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8, color: '#0F172A' }}>
                  Historial de Recogidas y Cuadres ({pickups.length})
                </div>
                {pickups.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#64748B', padding: 12, background: '#F8FAFC', borderRadius: 8 }}>
                    Aún no se han registrado recogidas ni cuadres de efectivo en esta taquilla.
                  </div>
                ) : (
                  <div style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: 8 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, minWidth: 640 }}>
                      <thead>
                        <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left', color: '#475569' }}>
                          <th style={{ padding: '7px 8px' }}>Fecha (CO)</th>
                          <th style={{ padding: '7px 8px' }}>Taquillero</th>
                          <th style={{ padding: '7px 8px', textAlign: 'right' }}>Esperado</th>
                          <th style={{ padding: '7px 8px', textAlign: 'right' }}>Contado</th>
                          <th style={{ padding: '7px 8px', textAlign: 'right' }}>Recogido</th>
                          <th style={{ padding: '7px 8px', textAlign: 'right' }}>Dif.</th>
                          <th style={{ padding: '7px 8px' }}>Estado</th>
                          <th style={{ padding: '7px 8px' }}>Notas</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pickups.map(p => {
                          const badgeBg = p.status === 'CUADRADO' ? '#DCFCE7' : p.status === 'FALTANTE' ? '#FEE2E2' : p.status === 'SOBRANTE' ? '#DBEAFE' : '#F1F5F9';
                          const badgeColor = p.status === 'CUADRADO' ? '#166534' : p.status === 'FALTANTE' ? '#991B1B' : p.status === 'SOBRANTE' ? '#1E40AF' : '#334155';
                          return (
                            <tr key={p.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                              <td style={{ padding: '7px 8px', whiteSpace: 'nowrap', color: '#475569' }}>
                                {p.created_at ? new Date(p.created_at).toLocaleString('es-CO', { timeZone: 'America/Bogota' }) : '—'}
                              </td>
                              <td style={{ padding: '7px 8px' }}>
                                <div style={{ fontWeight: 600 }}>{p.cashier_name || 'Taquilla General'}</div>
                                <div style={{ fontSize: 10, color: '#94A3B8' }}>por {p.recorded_by_name || '—'}</div>
                              </td>
                              <td style={{ padding: '7px 8px', textAlign: 'right' }}>${Number(p.expected_cash_cop || 0).toLocaleString('es-CO')}</td>
                              <td style={{ padding: '7px 8px', textAlign: 'right' }}>${Number(p.counted_cash_cop || 0).toLocaleString('es-CO')}</td>
                              <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 700, color: '#1D4ED8' }}>${Number(p.pickup_amount_cop || 0).toLocaleString('es-CO')}</td>
                              <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 700, color: p.difference_cop < 0 ? '#B91C1C' : p.difference_cop > 0 ? '#1D4ED8' : '#15803D' }}>
                                ${Number(p.difference_cop || 0).toLocaleString('es-CO')}
                              </td>
                              <td style={{ padding: '7px 8px' }}>
                                <span style={{ padding: '2px 6px', borderRadius: 6, fontSize: 10.5, fontWeight: 700, background: badgeBg, color: badgeColor }}>
                                  {p.status}
                                </span>
                                {p.whatsapp_notified && <span title="Notificado por WhatsApp" style={{ marginLeft: 4 }}>📲</span>}
                              </td>
                              <td style={{ padding: '7px 8px', color: '#475569' }}>{p.notes || '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

      </div>

      {toastMsg && (
        <div
          role={toastMsg.type === 'error' ? 'alert' : 'status'}
          style={{
            position: 'fixed',
            top: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 9999,
            width: 'min(92vw, 560px)',
            background: toastMsg.type === 'error' ? '#FEE2E2' : '#D1FAE5',
            border: `2px solid ${toastMsg.type === 'error' ? '#F87171' : '#34D399'}`,
            color: toastMsg.type === 'error' ? '#991B1B' : '#065F46',
            padding: '12px 14px',
            borderRadius: 12,
            boxShadow: '0 10px 25px rgba(0,0,0,0.18)',
            fontSize: 13.5,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 10,
            boxSizing: 'border-box'
          }}
        >
          <span>{toastMsg.type === 'error' ? '❌ ' : '✅ '}{toastMsg.text}</span>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            aria-label="Cerrar notificación"
            style={{
              background: 'none',
              border: 'none',
              color: toastMsg.type === 'error' ? '#991B1B' : '#065F46',
              fontWeight: 800,
              fontSize: 16,
              cursor: 'pointer',
              padding: 0,
              lineHeight: 1,
              flexShrink: 0
            }}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
