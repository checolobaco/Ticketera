import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import api from '../../api'
import EventAdminMenu from '../../components/EventAdminMenu'

function formatMoney(value) {
  const n = Number(value || 0)
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(n)
}

function formatDate(value) {
  if (!value) return '—'
  let d
  if (typeof value === 'string' && value.endsWith('Z')) {
    d = new Date(value.slice(0, -1))
  } else {
    d = new Date(value)
  }
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('es-CO', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hour12: true
  })
}

function normalizeSummaryPayload(payload) {
  return {
    summary: {
      totalTicketsSold: Number(payload?.summary?.totalTicketsSold || 0),
      totalCollected: Number(payload?.summary?.totalCollected || 0),
      totalAvailableStock: Number(payload?.summary?.totalAvailableStock || 0),
      totalRemainingStock: Number(payload?.summary?.totalRemainingStock || 0),
      promoOrdersCount: Number(payload?.summary?.promoOrdersCount || 0),
      promoCodesUsedCount: Number(payload?.summary?.promoCodesUsedCount || 0),
      promoDiscountTotal: Number(payload?.summary?.promoDiscountTotal || 0),
      benefitTicketsCount: Number(payload?.summary?.benefitTicketsCount || 0),
      benefitClaimsCount: Number(payload?.summary?.benefitClaimsCount || 0),
      benefitUnitsTotal: Number(payload?.summary?.benefitUnitsTotal || 0),
      benefitUnitsRedeemed: Number(payload?.summary?.benefitUnitsRedeemed || 0),
      benefitUnitsPending: Number(payload?.summary?.benefitUnitsPending || 0),
      lateEntriesCount: Number(payload?.summary?.lateEntriesCount || 0),
      lateEntriesWithFeeCount: Number(payload?.summary?.lateEntriesWithFeeCount || 0),
      lateEntriesAdminOverrideCount: Number(payload?.summary?.lateEntriesAdminOverrideCount || 0),
      lateSurchargesTotal: Number(payload?.summary?.lateSurchargesTotal || 0)
    },
    salesByTicketType: Array.isArray(payload?.salesByTicketType)
      ? payload.salesByTicketType.map(row => ({
        ...row,
        ticket_type_id: Number(row.ticket_type_id || 0),
        stock_total: Number(row.stock_total || 0),
        price_pesos: Number(row.price_pesos || 0),
        cantidad_vendida: Number(row.cantidad_vendida || 0),
        stock_restante: Number(row.stock_restante || 0),
        recaudado_por_tipo: Number(row.recaudado_por_tipo || 0)
      }))
      : [],
    salesFunnel: Array.isArray(payload?.salesFunnel)
      ? payload.salesFunnel.map(row => ({
        ...row,
        total_orders: Number(row.total_orders || 0)
      }))
      : [],
    ticketStatusBalance: Array.isArray(payload?.ticketStatusBalance)
      ? payload.ticketStatusBalance.map(row => ({
        ...row,
        total_count: Number(row.total_count || 0)
      }))
      : [],
    entriesByTicketType: Array.isArray(payload?.entriesByTicketType)
      ? payload.entriesByTicketType.map(row => ({
        ...row,
        ticket_type_id: Number(row.ticket_type_id || 0),
        price_pesos: Number(row.price_pesos || 0),
        cantidad_ingresada: Number(row.cantidad_ingresada || 0),
        cantidad_no_ingresada: Number(row.cantidad_no_ingresada || 0),
        total_tickets: Number(row.total_tickets || 0),
        total_valor_ingresado: Number(row.total_valor_ingresado || 0)
      }))
      : [],
    promoCodeUsage: Array.isArray(payload?.promoCodeUsage)
      ? payload.promoCodeUsage.map(row => ({
        ...row,
        promo_code_id: Number(row.promo_code_id || 0),
        discount_value: Number(row.discount_value || 0),
        discount_cents: Number(row.discount_cents || 0),
        max_discount_cents: Number(row.max_discount_cents || 0),
        used_count: Number(row.used_count || 0),
        orders_count: Number(row.orders_count || 0),
        paid_orders_count: Number(row.paid_orders_count || 0),
        pending_approval_orders_count: Number(row.pending_approval_orders_count || 0),
        pending_orders_count: Number(row.pending_orders_count || 0),
        cancelled_orders_count: Number(row.cancelled_orders_count || 0),
        total_discount_cents: Number(row.total_discount_cents || 0),
        benefit_tickets_count: Number(row.benefit_tickets_count || 0),
        benefit_units_total: Number(row.benefit_units_total || 0),
        benefit_units_redeemed: Number(row.benefit_units_redeemed || 0),
        benefit_units_pending: Number(row.benefit_units_pending || 0)
      }))
      : [],
    benefitUsage: Array.isArray(payload?.benefitUsage)
      ? payload.benefitUsage.map(row => ({
        ...row,
        promo_code_id: Number(row.promo_code_id || 0),
        benefit_id: Number(row.benefit_id || 0),
        quantity_per_ticket: Number(row.quantity_per_ticket || 0),
        tickets_with_benefit: Number(row.tickets_with_benefit || 0),
        total_units: Number(row.total_units || 0),
        redeemed_units: Number(row.redeemed_units || 0),
        pending_units: Number(row.pending_units || 0)
      }))
      : [],
    lateEntriesList: Array.isArray(payload?.lateEntriesList) ? payload.lateEntriesList : []
  }
}

function formatDiscountLabel(row) {
  if (row.discount_type === 'PERCENT') {
    return `${Number(row.discount_value || 0)}%`
  }
  return formatMoney(Math.round(Number(row.discount_cents || 0) / 100))
}

export default function AdminReports() {
  const { id } = useParams()

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [eventData, setEventData] = useState(null)
  const [summary, setSummary] = useState({
    totalTicketsSold: 0,
    totalCollected: 0,
    totalAvailableStock: 0,
    totalRemainingStock: 0,
    promoOrdersCount: 0,
    promoCodesUsedCount: 0,
    promoDiscountTotal: 0,
    benefitTicketsCount: 0,
    benefitClaimsCount: 0,
    benefitUnitsTotal: 0,
    benefitUnitsRedeemed: 0,
    benefitUnitsPending: 0,
    lateEntriesCount: 0,
    lateEntriesWithFeeCount: 0,
    lateEntriesAdminOverrideCount: 0,
    lateSurchargesTotal: 0
  })
  const [salesByType, setSalesByType] = useState([])
  const [salesFunnel, setSalesFunnel] = useState([])
  const [ticketStatusBalance, setTicketStatusBalance] = useState([])
  const [entriesByTicketType, setEntriesByTicketType] = useState([])
  const [promoCodeUsage, setPromoCodeUsage] = useState([])
  const [benefitUsage, setBenefitUsage] = useState([])
  const [lateEntriesList, setLateEntriesList] = useState([])
  const [installmentsSummary, setInstallmentsSummary] = useState(null)
  const [sendingReminderId, setSendingReminderId] = useState(null)

  const handleSendBalanceReminder = async (order) => {
    try {
      setSendingReminderId(order.order_id)
      await api.post(`/api/palcos/orders/${order.order_id}/send-reminder`)
      alert(`✅ Recordatorio enviado por WhatsApp a ${order.buyer_name || order.buyer_phone}.`)
    } catch (err) {
      alert('❌ ' + (err?.response?.data?.error || 'No se pudo enviar el recordatorio por WhatsApp.'))
    } finally {
      setSendingReminderId(null)
    }
  }

  async function load() {
    try {
      setLoading(true)
      setError('')

      const [eventRes, reportRes, instRes] = await Promise.all([
        api.get(`/api/events/${id}`).catch(() => null),
        api.get(`/api/reports/events/${id}/summary`),
        api.get(`/api/reports/events/${id}/installments-summary`).catch(() => ({ data: null }))
      ])

      const normalized = normalizeSummaryPayload(reportRes.data)

      setEventData(eventRes?.data || null)
      setSummary(normalized.summary)
      setSalesByType(normalized.salesByTicketType)
      setSalesFunnel(normalized.salesFunnel)
      setTicketStatusBalance(normalized.ticketStatusBalance)
      setEntriesByTicketType(normalized.entriesByTicketType)
      setPromoCodeUsage(normalized.promoCodeUsage)
      setBenefitUsage(normalized.benefitUsage)
      setLateEntriesList(normalized.lateEntriesList)
      setInstallmentsSummary(instRes.data)
    } catch (err) {
      console.error(err)
      setError(err?.response?.data?.message || 'No se pudieron cargar los informes')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [id])

  const funnelMap = useMemo(() => {
    const map = {}
    for (const row of salesFunnel) {
      map[row.order_status] = Number(row.total_orders || 0)
    }
    return map
  }, [salesFunnel])

  const balanceResume = useMemo(() => {
    let used = 0
    let notUsed = 0

    for (const row of ticketStatusBalance) {
      const count = Number(row.total_count || 0)
      if (row.usage_status === 'USED') used += count
      else notUsed += count
    }

    return { used, notUsed }
  }, [ticketStatusBalance])

  if (loading) return <div>Cargando informes...</div>

  if (error) {
    return (
      <div className="ticket-card">
        <div style={{ color: 'red', marginBottom: 12 }}>{error}</div>
        <Link to="/admin">Volver</Link>
      </div>
    )
  }

  return (
    <div className="stack-lg">
      <div>
        <h1 className="app-title">Informes del evento</h1>
        <div className="app-subtitle">{eventData?.name || `Evento #${id}`}</div>
      </div>

      <EventAdminMenu eventId={id} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
        <div className="ticket-card">
          <div style={labelStyle}>Tickets vendidos</div>
          <div style={valueStyle}>{summary.totalTicketsSold}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Recaudado</div>
          <div style={valueStyle}>{formatMoney(summary.totalCollected)}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Stock total</div>
          <div style={valueStyle}>{summary.totalAvailableStock}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Stock restante</div>
          <div style={valueStyle}>{summary.totalRemainingStock}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Tickets usados</div>
          <div style={valueStyle}>{balanceResume.used}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Tickets no usados</div>
          <div style={valueStyle}>{balanceResume.notUsed}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Ordenes con promo</div>
          <div style={valueStyle}>{summary.promoOrdersCount}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Codigos usados</div>
          <div style={valueStyle}>{summary.promoCodesUsedCount}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Descuento otorgado</div>
          <div style={valueStyle}>{formatMoney(summary.promoDiscountTotal)}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Tickets con beneficios</div>
          <div style={valueStyle}>{summary.benefitTicketsCount}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Beneficios redimidos</div>
          <div style={valueStyle}>{summary.benefitUnitsRedeemed}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Beneficios pendientes</div>
          <div style={valueStyle}>{summary.benefitUnitsPending}</div>
        </div>

        <div className="ticket-card" style={{ borderLeft: '4px solid #f59e0b' }}>
          <div style={labelStyle}>Ingresos extemporáneos</div>
          <div style={valueStyle}>{summary.lateEntriesCount}</div>
        </div>

        <div className="ticket-card" style={{ borderLeft: '4px solid #10b981' }}>
          <div style={labelStyle}>Multas recaudadas ($)</div>
          <div style={{ ...valueStyle, color: '#10b981' }}>{formatMoney(summary.lateSurchargesTotal)}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Ingresos con multa cobrada</div>
          <div style={valueStyle}>{summary.lateEntriesWithFeeCount}</div>
        </div>

        <div className="ticket-card">
          <div style={labelStyle}>Autorizaciones especiales Admin</div>
          <div style={valueStyle}>{summary.lateEntriesAdminOverrideCount}</div>
        </div>
      </div>

      <div className="ticket-card">
        <h2 style={{ marginTop: 0 }}>Ventas por tipo de ticket</h2>

        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Ticket</th>
                <th style={thStyle}>Estado</th>
                <th style={thStyle}>Precio</th>
                <th style={thStyle}>Stock total</th>
                <th style={thStyle}>Vendidos</th>
                <th style={thStyle}>Restante</th>
                <th style={thStyle}>Recaudado</th>
                <th style={thStyle}>Inicio ventas</th>
                <th style={thStyle}>Fin ventas</th>
              </tr>
            </thead>
            <tbody>
              {salesByType.length === 0 ? (
                <tr>
                  <td style={tdStyle} colSpan={9}>No hay datos</td>
                </tr>
              ) : (
                salesByType.map(row => (
                  <tr key={row.ticket_type_id}>
                    <td style={tdStyle}>{row.ticket_name}</td>
                    <td style={tdStyle}>{row.status}</td>
                    <td style={tdStyle}>{formatMoney(row.price_pesos)}</td>
                    <td style={tdStyle}>{row.stock_total}</td>
                    <td style={tdStyle}>{row.cantidad_vendida}</td>
                    <td style={tdStyle}>{row.stock_restante}</td>
                    <td style={tdStyle}>{formatMoney(row.recaudado_por_tipo)}</td>
                    <td style={tdStyle}>{formatDate(row.sales_start_at)}</td>
                    <td style={tdStyle}>{formatDate(row.sales_end_at)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ticket-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ margin: 0 }}>Ingresos por Tipo de Ticket (Asistencia)</h2>
          <span style={{ fontSize: 13, color: 'var(--text-soft)' }}>
            Total Valor Ingresado: <strong style={{ color: '#10b981', fontSize: 16 }}>
              {formatMoney(entriesByTicketType.reduce((acc, r) => acc + Number(r.total_valor_ingresado || 0), 0))}
            </strong>
          </span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Tipo de Ticket</th>
                <th style={thStyle}>Precio Unitario</th>
                <th style={thStyle}>Ingresaron</th>
                <th style={thStyle}>No Ingresaron</th>
                <th style={thStyle}>Total Emitidos</th>
                <th style={thStyle}>Total Valor Ingresado ($)</th>
              </tr>
            </thead>
            <tbody>
              {entriesByTicketType.length === 0 ? (
                <tr>
                  <td style={tdStyle} colSpan={6}>No hay registros de ingreso para este evento.</td>
                </tr>
              ) : (
                entriesByTicketType.map(row => (
                  <tr key={row.ticket_type_id}>
                    <td style={{ ...tdStyle, fontWeight: 600 }}>{row.ticket_name}</td>
                    <td style={tdStyle}>{formatMoney(row.price_pesos)}</td>
                    <td style={{ ...tdStyle, fontWeight: 700, color: '#10b981' }}>{row.cantidad_ingresada}</td>
                    <td style={{ ...tdStyle, fontWeight: 700, color: '#ef4444' }}>{row.cantidad_no_ingresada}</td>
                    <td style={{ ...tdStyle, fontWeight: 700, color: '#3b82f6' }}>{row.total_tickets}</td>
                    <td style={{ ...tdStyle, fontWeight: 700, color: '#10b981' }}>{formatMoney(row.total_valor_ingresado)}</td>
                  </tr>
                ))
              )}
            </tbody>
            {entriesByTicketType.length > 0 && (
              <tfoot>
                <tr style={{ background: '#f9fafb', fontWeight: 700 }}>
                  <td style={tdStyle}>TOTAL</td>
                  <td style={tdStyle}>—</td>
                  <td style={{ ...tdStyle, color: '#10b981' }}>
                    {entriesByTicketType.reduce((acc, r) => acc + Number(r.cantidad_ingresada || 0), 0)}
                  </td>
                  <td style={{ ...tdStyle, color: '#ef4444' }}>
                    {entriesByTicketType.reduce((acc, r) => acc + Number(r.cantidad_no_ingresada || 0), 0)}
                  </td>
                  <td style={{ ...tdStyle, color: '#3b82f6' }}>
                    {entriesByTicketType.reduce((acc, r) => acc + Number(r.total_tickets || 0), 0)}
                  </td>
                  <td style={{ ...tdStyle, color: '#10b981' }}>
                    {formatMoney(entriesByTicketType.reduce((acc, r) => acc + Number(r.total_valor_ingresado || 0), 0))}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      <div className="ticket-card">
        <h2 style={{ marginTop: 0 }}>Codigos promocionales</h2>

        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Codigo</th>
                <th style={thStyle}>Descuento</th>
                <th style={thStyle}>Ordenes</th>
                <th style={thStyle}>Pagadas</th>
                <th style={thStyle}>Pend. aprobacion</th>
                <th style={thStyle}>Pendientes</th>
                <th style={thStyle}>Canceladas</th>
                <th style={thStyle}>Used count</th>
                <th style={thStyle}>Descuento total</th>
                <th style={thStyle}>Tickets con beneficio</th>
                <th style={thStyle}>Redimidos</th>
                <th style={thStyle}>Pendientes</th>
              </tr>
            </thead>
            <tbody>
              {promoCodeUsage.length === 0 ? (
                <tr>
                  <td style={tdStyle} colSpan={12}>No hay codigos promocionales para este evento.</td>
                </tr>
              ) : (
                promoCodeUsage.map(row => (
                  <tr key={row.promo_code_id}>
                    <td style={tdStyle}>{row.code}</td>
                    <td style={tdStyle}>{formatDiscountLabel(row)}</td>
                    <td style={tdStyle}>{row.orders_count}</td>
                    <td style={tdStyle}>{row.paid_orders_count}</td>
                    <td style={tdStyle}>{row.pending_approval_orders_count}</td>
                    <td style={tdStyle}>{row.pending_orders_count}</td>
                    <td style={tdStyle}>{row.cancelled_orders_count}</td>
                    <td style={tdStyle}>{row.used_count}</td>
                    <td style={tdStyle}>{formatMoney(Math.round(row.total_discount_cents / 100))}</td>
                    <td style={tdStyle}>{row.benefit_tickets_count}</td>
                    <td style={tdStyle}>{row.benefit_units_redeemed}</td>
                    <td style={tdStyle}>{row.benefit_units_pending}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ticket-card">
        <h2 style={{ marginTop: 0 }}>Beneficios canjeables</h2>

        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Codigo promo</th>
                <th style={thStyle}>Beneficio</th>
                <th style={thStyle}>Activo</th>
                <th style={thStyle}>Cant. por ticket</th>
                <th style={thStyle}>Tickets</th>
                <th style={thStyle}>Total unidades</th>
                <th style={thStyle}>Redimidas</th>
                <th style={thStyle}>Pendientes</th>
              </tr>
            </thead>
            <tbody>
              {benefitUsage.length === 0 ? (
                <tr>
                  <td style={tdStyle} colSpan={8}>No hay beneficios configurados para este evento.</td>
                </tr>
              ) : (
                benefitUsage.map(row => (
                  <tr key={row.benefit_id}>
                    <td style={tdStyle}>{row.promo_code}</td>
                    <td style={tdStyle}>
                      <div style={{ fontWeight: 600 }}>{row.benefit_name}</div>
                      {row.benefit_description ? (
                        <div style={{ color: '#6b7280', fontSize: 12 }}>{row.benefit_description}</div>
                      ) : null}
                    </td>
                    <td style={tdStyle}>{row.active ? 'Si' : 'No'}</td>
                    <td style={tdStyle}>{row.quantity_per_ticket}</td>
                    <td style={tdStyle}>{row.tickets_with_benefit}</td>
                    <td style={tdStyle}>{row.total_units}</td>
                    <td style={tdStyle}>{row.redeemed_units}</td>
                    <td style={tdStyle}>{row.pending_units}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ticket-card">
        <h2 style={{ marginTop: 0 }}>Embudo de ordenes</h2>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16 }}>
          {['PENDING', 'PENDING_APPROVAL', 'PAID', 'CANCELLED', 'EXPIRED'].map(status => (
            <div key={status} className="ticket-card">
              <div style={labelStyle}>{status}</div>
              <div style={valueStyle}>{funnelMap[status] || 0}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="ticket-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            Ingresos Extemporáneos
          </h2>
          <span style={{ fontSize: 13, color: 'var(--text-soft)' }}>
            Total Multas Recaudadas: <strong style={{ color: '#10b981', fontSize: 16 }}>{formatMoney(summary.lateSurchargesTotal)}</strong>
          </span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Ticket</th>
                <th style={thStyle}>Titular</th>
                <th style={thStyle}>Tipo de Ticket</th>
                <th style={thStyle}>Hora Límite</th>
                <th style={thStyle}>Hora Ingreso Puerta</th>
                <th style={thStyle}>Multa Cobrada ($)</th>
                <th style={thStyle}>Autorizador / Notas</th>
              </tr>
            </thead>
            <tbody>
              {lateEntriesList.length === 0 ? (
                <tr>
                  <td style={tdStyle} colSpan={7}>No se registran ingresos extemporáneos para este evento.</td>
                </tr>
              ) : (
                lateEntriesList.map(row => (
                  <tr key={row.ticket_id}>
                    <td style={tdStyle}>
                      <div style={{ fontWeight: 700 }}>#{row.ticket_id}</div>
                      <div style={{ fontSize: 11, color: '#9ca3af' }}>{row.unique_code}</div>
                    </td>
                    <td style={tdStyle}>
                      <div style={{ fontWeight: 600 }}>{row.holder_name || 'Sin titular'}</div>
                      <div style={{ fontSize: 12, color: '#6b7280' }}>{row.holder_email}</div>
                    </td>
                    <td style={tdStyle}>{row.ticket_type_name || 'Ticket General'}</td>
                    <td style={tdStyle}>
                      <span style={{ color: '#ef4444', fontWeight: 700 }}>⏰ {row.entry_deadline_time || '—'}</span>
                    </td>
                    <td style={tdStyle}>{formatDate(row.used_at)}</td>
                    <td style={tdStyle}>
                      <span style={{ color: Number(row.late_entry_surcharge_paid || 0) > 0 ? '#10b981' : '#f59e0b', fontWeight: 800 }}>
                        {formatMoney(row.late_entry_surcharge_paid || 0)}
                      </span>
                    </td>
                    <td style={tdStyle}>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{row.late_entry_notes || 'Acceso extemporáneo autorizado'}</div>
                      {row.approved_by_name && (
                        <div style={{ fontSize: 11, color: '#3b82f6' }}>Por: {row.approved_by_name}</div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="ticket-card">
        <h2 style={{ marginTop: 0 }}>Balance de tickets</h2>

        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Estado ticket</th>
                <th style={thStyle}>Cantidad</th>
              </tr>
            </thead>
            <tbody>
              {ticketStatusBalance.length === 0 ? (
                <tr>
                  <td style={tdStyle} colSpan={2}>No hay datos</td>
                </tr>
              ) : (
                ticketStatusBalance.map((row, idx) => (
                  <tr key={row.ticket_status || idx}>
                    <td style={tdStyle}>{row.ticket_status}</td>
                    <td style={tdStyle}>{row.total_count}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {installmentsSummary && (
        <div className="ticket-card" style={{ marginTop: 20 }}>
          <h2 style={{ marginTop: 0 }}>Informe de Abonos y Cartera (Tickets y Palcos)</h2>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 20 }}>
            <div style={{ background: '#f0fdf4', padding: 16, borderRadius: 8, border: '1px solid #bbf7d0' }}>
              <div style={labelStyle}>Total Recaudado en Abonos</div>
              <div style={{ ...valueStyle, color: '#166534' }}>{formatMoney((installmentsSummary.cartera?.total_recaudado || 0) / 100)}</div>
            </div>
            <div style={{ background: '#fef2f2', padding: 16, borderRadius: 8, border: '1px solid #fecaca' }}>
              <div style={labelStyle}>Cartera Pendiente por Cobrar</div>
              <div style={{ ...valueStyle, color: '#991b1b' }}>{formatMoney((installmentsSummary.cartera?.total_cartera || 0) / 100)}</div>
            </div>
            <div style={{ background: '#eff6ff', padding: 16, borderRadius: 8, border: '1px solid #bfdbfe' }}>
              <div style={labelStyle}>Órdenes en Curso / Completadas</div>
              <div style={{ ...valueStyle, color: '#1e40af' }}>
                {Number(installmentsSummary.cartera?.orders_in_progress || 0)} / {Number(installmentsSummary.cartera?.orders_completed || 0)}
              </div>
            </div>
          </div>

          <h3 style={{ fontSize: 15, marginBottom: 12 }}>Flujo de Caja por Método</h3>
          <div style={{ overflowX: 'auto', marginBottom: 24 }}>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>Método</th>
                  <th style={thStyle}>Abonos</th>
                  <th style={thStyle}>Total Ingresado</th>
                </tr>
              </thead>
              <tbody>
                {installmentsSummary.methods?.map((m, i) => (
                  <tr key={i}>
                    <td style={tdStyle}>{m.payment_method}</td>
                    <td style={tdStyle}>{m.count}</td>
                    <td style={tdStyle}>{formatMoney(m.total_cents / 100)}</td>
                  </tr>
                ))}
                {(!installmentsSummary.methods || installmentsSummary.methods.length === 0) && (
                  <tr>
                    <td colSpan="3" style={{ ...tdStyle, textAlign: 'center' }}>No hay abonos registrados</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <h3 style={{ fontSize: 15, marginBottom: 12 }}>Listado de Órdenes en Abono</h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle}>ID Orden</th>
                  <th style={thStyle}>Comprador</th>
                  <th style={thStyle}>Palco / Ticket</th>
                  <th style={thStyle}>Total</th>
                  <th style={thStyle}>Abonado</th>
                  <th style={thStyle}>Saldo Pendiente</th>
                  <th style={thStyle}>Avance</th>
                  <th style={thStyle}>Estado</th>
                </tr>
              </thead>
              <tbody>
                {installmentsSummary.orders?.map((o, i) => {
                  const paid = Number(o.total_paid_cents || 0);
                  const total = Number(o.total_cents || 1);
                  const pct = Math.round((paid / total) * 100);

                  return (
                    <tr key={i}>
                      <td style={tdStyle}>#{o.order_id}</td>
                      <td style={tdStyle}>{o.buyer_name} <br /> <small style={{ color: '#666' }}>{o.buyer_phone}</small></td>
                      <td style={tdStyle}>{o.seat_code ? `${o.seat_code} - ` : ''}{o.ticket_name}</td>
                      <td style={tdStyle}>{formatMoney(o.total_cents / 100)}</td>
                      <td style={tdStyle} className="color-green">{formatMoney(o.total_paid_cents / 100)}</td>
                      <td style={tdStyle} className="color-red">{formatMoney(o.remaining_balance_cents / 100)}</td>
                      <td style={tdStyle}>
                        <div style={{ background: '#e5e7eb', borderRadius: 4, height: 8, width: 60, overflow: 'hidden' }}>
                          <div style={{ background: '#3b82f6', height: '100%', width: `${pct}%` }}></div>
                        </div>
                        <span style={{ fontSize: 11 }}>{pct}%</span>
                      </td>
                      <td style={tdStyle}>
                        <div>{o.installment_status === 'COMPLETED' ? '✅ COMPLETADO' : o.order_status === 'PENDING_APPROVAL' ? '⏳ POR APROBAR' : '🔄 EN ABONOS'}</div>
                        {Number(o.remaining_balance_cents || 0) > 0 && o.buyer_phone && (
                          <button
                            type="button"
                            onClick={() => handleSendBalanceReminder(o)}
                            disabled={sendingReminderId === o.order_id}
                            style={{
                              marginTop: 4,
                              padding: '4px 8px',
                              fontSize: 11,
                              fontWeight: 600,
                              color: '#166534',
                              background: '#dcfce7',
                              border: '1px solid #86efac',
                              borderRadius: 6,
                              cursor: sendingReminderId === o.order_id ? 'not-allowed' : 'pointer'
                            }}
                          >
                            {sendingReminderId === o.order_id ? 'Enviando...' : '💬 Recordar saldo'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {(!installmentsSummary.orders || installmentsSummary.orders.length === 0) && (
                  <tr>
                    <td colSpan="8" style={{ ...tdStyle, textAlign: 'center' }}>No hay órdenes en abono</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

const labelStyle = {
  fontSize: 13,
  opacity: 0.7,
  marginBottom: 8
}

const valueStyle = {
  fontSize: 28,
  fontWeight: 700
}

const tableStyle = {
  width: '100%',
  borderCollapse: 'collapse'
}

const thStyle = {
  textAlign: 'left',
  padding: 12,
  borderBottom: '1px solid #e5e7eb',
  background: '#f9fafb',
  fontSize: 14
}

const tdStyle = {
  padding: 12,
  borderBottom: '1px solid #e5e7eb',
  fontSize: 14,
  verticalAlign: 'top'
}
