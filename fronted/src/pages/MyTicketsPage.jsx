// MyTicketsPage.jsx
import React, { useState, useEffect } from 'react'
import api from '../api'
import QRCode from 'react-qr-code'
import QRCodeLib from 'qrcode'
import { Capacitor } from '@capacitor/core'
import { Share } from '@capacitor/share'
import { Filesystem, Directory } from '@capacitor/filesystem'

export default function MyTicketsPage() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const [eventData, setEventData] = useState(null)

  const [currentUser, setCurrentUser] = useState(() => JSON.parse(localStorage.getItem('user') || 'null'))
  const isClient = currentUser ? (currentUser.role !== 'ADMIN' && currentUser.role !== 'STAFF') : false

  // Drawer correo (Resend backend)
  const [emailDrawerOpen, setEmailDrawerOpen] = useState(false)
  const [emailTo, setEmailTo] = useState('')
  const [selectedTicket, setSelectedTicket] = useState(null)
  const [sendingEmail, setSendingEmail] = useState(false)

  // Drawer WhatsApp (Resend WhatsApp backend)
  const [whatsappDrawerOpen, setWhatsappDrawerOpen] = useState(false)
  const [whatsappPhone, setWhatsappPhone] = useState('')
  const [sendingWhatsapp, setSendingWhatsapp] = useState(false)

  // Estado para Autenticación OTP por Correo y WhatsApp
  const [otpIdentifier, setOtpIdentifier] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [otpStep, setOtpStep] = useState('REQUEST') // 'REQUEST' | 'VERIFY'
  const [otpLoading, setOtpLoading] = useState(false)
  const [otpMessage, setOtpMessage] = useState('')
  const [otpError, setOtpError] = useState('')

  // Panel de Abonos del Cliente
  const [activeTab, setActiveTab] = useState('tickets') // 'tickets' | 'abonos'
  const [installmentOrders, setInstallmentOrders] = useState([])
  const [abonoAmounts, setAbonoAmounts] = useState({})
  const [abonoFiles, setAbonoFiles] = useState({})
  const [abonoBusyOrderId, setAbonoBusyOrderId] = useState(null)

  const loadInstallmentOrders = async (tokenOverride = null) => {
    try {
      const cfg = tokenOverride ? { headers: { Authorization: `Bearer ${tokenOverride}` } } : undefined
      const res = await api.get('/api/palcos/my-installments', cfg)
      setInstallmentOrders(Array.isArray(res.data) ? res.data : [])
    } catch (e) {
      console.error('Error cargando abonos:', e)
    }
  }

  const handleRequestOtp = async (e) => {
    e?.preventDefault()
    setOtpError('')
    setOtpMessage('')
    setOtpLoading(true)

    try {
      const res = await api.post('/api/auth/request-otp', { identifier: otpIdentifier })
      setOtpStep('VERIFY')
      setOtpMessage(res.data?.message || 'Código de 4 dígitos enviado correctamente a tu correo.')
    } catch (err) {
      console.error(err)
      setOtpError(err?.response?.data?.message || 'No se pudo enviar el código de verificación.')
    } finally {
      setOtpLoading(false)
    }
  }

  const handleVerifyOtp = async (e) => {
    e?.preventDefault()
    setOtpError('')
    setOtpLoading(true)

    try {
      const res = await api.post('/api/auth/verify-otp', {
        identifier: otpIdentifier,
        otpCode
      })

      if (res.data?.token) {
        localStorage.setItem('token', res.data.token)
        localStorage.setItem('user', JSON.stringify(res.data.user))
        setCurrentUser(res.data.user)

        setLoading(true)
        try {
          const ticketsRes = await api.get('/api/tickets/my', {
            headers: { Authorization: `Bearer ${res.data.token}` }
          })
          setResults(ticketsRes.data || [])
          await loadInstallmentOrders(res.data.token)
        } catch (tErr) {
          console.error('Error cargando tickets post-OTP:', tErr)
        } finally {
          setLoading(false)
        }
      }
    } catch (err) {
      console.error(err)
      setOtpError(err?.response?.data?.message || 'Código de verificación incorrecto o expirado.')
    } finally {
      setOtpLoading(false)
    }
  }

  const loadImage = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = reject
      img.src = src
    })

  useEffect(() => {
    if (!currentUser || (currentUser.role === 'ADMIN' || currentUser.role === 'STAFF')) return
      ; (async () => {
        setLoading(true)
        setError(null)
        try {
          const res = await api.get('/api/tickets/my')
          setResults(res.data || [])
          await loadInstallmentOrders()
        } catch (e) {
          console.error(e)
          setError('No se pudieron cargar tus tickets')
        } finally {
          setLoading(false)
        }
      })()
  }, [currentUser])

  const handleSearch = async () => {
    setError(null)
    setResults([])
    setLoading(true)

    if (isClient) {
      setError('Los clientes no pueden buscar tickets de otros usuarios.')
      setLoading(false)
      return
    }

    const q = query.trim()

    if (q.length < 2) {
      setLoading(false)
      setError('Escribe al menos 2 caracteres')
      return
    }

    try {
      const res = await api.get('/api/tickets/search', { params: { q } })
      setResults(res.data || [])
    } catch (e) {
      console.error(e)
      setError('Error buscando tickets')
    } finally {
      setLoading(false)
    }
  }

  // --------- Drawer correo (Resend backend) ----------
  const openEmailDrawer = (ticket) => {
    setSelectedTicket(ticket)
    setEmailTo(ticket.holder_email || user?.email || '')
    setEmailDrawerOpen(true)
  }

  const sendTicketByEmail = async () => {
    if (!selectedTicket) return

    const to = (emailTo || '').trim()
    const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)
    if (!ok) {
      alert('Escribe un correo válido.')
      return
    }

    try {
      setSendingEmail(true)
      await api.post(`/api/tickets/${selectedTicket.id}/resend-email`, { toEmail: to })
      alert('Correo enviado ✅')
      setEmailDrawerOpen(false)
    } catch (e) {
      console.error(e)
      alert('No se pudo enviar el correo.')
    } finally {
      setSendingEmail(false)
    }
  }

  // --------- Drawer WhatsApp (Resend WhatsApp backend) ----------
  const openWhatsappDrawer = (ticket) => {
    setSelectedTicket(ticket)
    setWhatsappPhone(ticket.holder_phone || user?.phone || '')
    setWhatsappDrawerOpen(true)
  }

  const sendTicketByWhatsapp = async () => {
    if (!selectedTicket) return

    const phone = (whatsappPhone || '').replace(/\D/g, '')
    if (phone.length < 8) {
      alert('Escribe un número de teléfono válido (ej: 573007811699).')
      return
    }

    try {
      setSendingWhatsapp(true)
      await api.post(`/api/tickets/${selectedTicket.id}/resend-whatsapp`, { toPhone: phone })
      alert('Ticket enviado por WhatsApp correctamente ✅')
      setWhatsappDrawerOpen(false)
    } catch (e) {
      console.error(e)
      alert(e?.response?.data?.message || 'No se pudo enviar el ticket por WhatsApp.')
    } finally {
      setSendingWhatsapp(false)
    }
  }

  // --------- Generar imagen bonita del ticket (para compartir/descargar) ----------
  const generateTicketImage = async (t) => {
    // QR en base64
    const qrDataUrl = await QRCodeLib.toDataURL(t.qr_payload, {
      margin: 2,
      width: 700,
    })

    // Canvas
    const canvas = document.createElement('canvas')
    canvas.width = 1200
    canvas.height = 630
    const ctx = canvas.getContext('2d')

    // Fondo
    ctx.fillStyle = '#0B1220'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    // Card
    ctx.fillStyle = '#FFFFFF'
    roundRect(ctx, 60, 60, 1080, 510, 24, true, false)

    // Banda superior
    const grad = ctx.createLinearGradient(60, 60, 1140, 60)
    grad.addColorStop(0, '#2E6BFF')
    grad.addColorStop(1, '#00D4FF')
    ctx.fillStyle = grad
    roundRect(ctx, 60, 60, 1080, 88, 24, true, false)

    // Textos (usa el nombre del ticket)
    ctx.fillStyle = '#0B1220'
    ctx.font = '700 34px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(t.event_name || eventData?.name || 'Evento', 90, 190)

    ctx.fillStyle = '#4B5563'
    ctx.font = '500 20px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText('Tu acceso está listo. Presenta este QR en la entrada.', 90, 230)

    // Titular / email (usa datos del ticket o del user logueado)
    ctx.fillStyle = '#111827'
    ctx.font = '700 22px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(`Titular: ${t.holder_name || user?.name || '—'}`, 90, 280)

    ctx.fillStyle = '#374151'
    ctx.font = '500 20px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(`Correo: ${t.holder_email || user?.email || '—'}`, 90, 312)

    // Código interno
    ctx.fillStyle = '#6B7280'
    ctx.font = '500 18px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(`Ticket #${t.id} • Código: ${t.unique_code}`, 90, 350)

    // QR
    const qrImg = new Image()
    qrImg.src = qrDataUrl
    await new Promise((resolve, reject) => {
      qrImg.onload = resolve
      qrImg.onerror = reject
    })

    // Marco QR
    ctx.fillStyle = '#F3F4F6'
    roundRect(ctx, 780, 170, 300, 300, 18, true, false)
    ctx.drawImage(qrImg, 800, 190, 260, 260)

    try {
      const logoImg = await loadImage('/CT_simbolo_G.jpg')
      const logoSize = 42
      const logoX = 800 + (260 / 2) - (logoSize / 2)
      const logoY = 190 + (260 / 2) - (logoSize / 2)

      ctx.fillStyle = '#FFFFFF'
      roundRect(ctx, logoX - 6, logoY - 6, logoSize + 12, logoSize + 12, 10, true, false)
      ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize)
    } catch (e) {
      console.warn('No se pudo cargar el logo del QR', e)
    }

    // Footer pequeño
    ctx.fillStyle = '#6B7280'
    ctx.font = '500 16px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText('CloudTickets • FunPass', 90, 520)

    return canvas.toDataURL('image/png')
  }

  function roundRect(ctx, x, y, w, h, r, fill, stroke) {
    if (w < 2 * r) r = w / 2
    if (h < 2 * r) r = h / 2
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
    if (fill) ctx.fill()
    if (stroke) ctx.stroke()
  }

  // Guarda la imagen en el sistema de archivos nativo y abre el menú de compartir de Android
  const shareNativeTicketImage = async (ticket, message) => {
    const dataUrl = await generateTicketImage(ticket)
    const base64 = dataUrl.split(',')[1]

    const fileName = `ticket-${ticket.id}-${Date.now()}.png`
    const result = await Filesystem.writeFile({
      path: fileName,
      data: base64,
      directory: Directory.Cache,
    })

    const fileUri = result.uri

    await Share.share({
      title: 'Tu ticket',
      text: message,
      url: fileUri,
      dialogTitle: 'Compartir ticket',
    })
  }

  // --------- Compartir imagen (desde el dispositivo o descargar) ----------
  const sharePrettyTicketImage = async (ticket) => {
    const text = `Ticket para ${ticket.holder_name || 'invitado'} - ${ticket.event_name || 'Evento'}`

    try {
      if (Capacitor.isNativePlatform()) {
        await shareNativeTicketImage(ticket, text)
        return
      }

      const dataUrl = await generateTicketImage(ticket)
      const res = await fetch(dataUrl)
      const blob = await res.blob()
      const file = new File([blob], `ticket-${ticket.id}.png`, { type: 'image/png' })

      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file], text })) {
        await navigator.share({
          title: 'Tu ticket',
          text,
          files: [file],
        })
      } else {
        const link = document.createElement('a')
        link.href = dataUrl
        link.download = `ticket-${ticket.id}.png`
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        alert('Se descargó la imagen del ticket con el QR y los datos.')
      }
    } catch (err) {
      console.error(err)
      alert('No se pudo generar/compartir la imagen del ticket.')
    }
  }

  // --------- Compartir como enlace a redes/apps concretas ----------
  const getTicketUrl = (ticket) => {
    return `${window.location.origin}/my-tickets?id=${ticket.id}`
  }

  const shareWhatsApp = async (ticket) => {
    const url = getTicketUrl(ticket)
    const msgBase =
      `🎫 Tu ticket para ${ticket.event_name || 'el evento'}\n` +
      `Titular: ${ticket.holder_name || 'invitado'}\n` +
      `Código: ${ticket.unique_code}\n\n` +
      `Ver detalles: ${url}`

    try {
      if (Capacitor.isNativePlatform()) {
        await shareNativeTicketImage(ticket, msgBase)
        return
      }

      alert(
        'Tu navegador no permite adjuntar la imagen automáticamente en WhatsApp. ' +
        'Se enviará sólo el texto y el enlace, y se descargará la imagen para que puedas adjuntarla manualmente.'
      )

      const waUrl = `https://wa.me/?text=${encodeURIComponent(msgBase)}`
      window.open(waUrl, '_blank')

      const dataUrl = await generateTicketImage(ticket)
      const link = document.createElement('a')
      link.href = dataUrl
      link.download = `ticket-${ticket.id}.png`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    } catch (err) {
      console.error(err)
      alert('No se pudo compartir el ticket por WhatsApp.')
    }
  }

  return (
    <div>
      <h1 className="app-title">Mis tickets</h1>

      <div className="stack-md">
        {!currentUser && (
          <div className="app-card" style={{ maxWidth: 460, margin: '10px auto 30px auto', padding: '24px', borderRadius: '18px', border: '1px solid #e2e8f0', background: '#fff', boxShadow: '0 10px 25px rgba(0,0,0,0.04)' }}>
            <div style={{ textAlign: 'center', marginBottom: '20px' }}>
              <div style={{ fontSize: '36px', marginBottom: '6px' }}>🔐</div>
              <h2 style={{ margin: 0, fontSize: '20px', color: '#0f172a' }}>Accede a tus Boletas</h2>
              <p style={{ margin: '6px 0 0 0', color: '#64748b', fontSize: '13.5px', lineHeight: 1.4 }}>
                Sin registrarte ni crear contraseñas. Ingresa tus datos para recibir un código de verificación de 4 dígitos en tu Correo Electrónico.
              </p>
            </div>

            {otpError && (
              <div style={{ padding: '12px 16px', background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', borderRadius: '12px', fontSize: '13.5px', marginBottom: '16px' }}>
                ⚠️ {otpError}
              </div>
            )}

            {otpStep === 'REQUEST' ? (
              <form onSubmit={handleRequestOtp} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#334155' }}>
                    Tu Correo Electrónico, Celular o Cédula:
                  </label>
                  <input
                    type="text"
                    value={otpIdentifier}
                    onChange={(e) => setOtpIdentifier(e.target.value)}
                    placeholder="ej: correo@gmail.com o 3001234567"
                    required
                    style={{ width: '100%', padding: '12px 14px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '14.5px', outline: 'none' }}
                  />
                </div>

                <button
                  type="submit"
                  className="btn-primary"
                  disabled={otpLoading || !otpIdentifier.trim()}
                  style={{ width: '100%', padding: '12px', borderRadius: '10px', fontSize: '14.5px', fontWeight: 'bold', display: 'inline-flex', justifyContent: 'center', alignItems: 'center', gap: '8px' }}
                >
                  {otpLoading ? 'Enviando código...' : '🔑 Enviar Código de Acceso a mi Correo'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {otpMessage && (
                  <div style={{ padding: '12px 16px', background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', borderRadius: '12px', fontSize: '13.5px' }}>
                    ✅ {otpMessage}
                  </div>
                )}

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#334155', textAlign: 'center' }}>
                    Ingresa los 4 dígitos recibidos en tu correo:
                  </label>
                  <input
                    type="text"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    placeholder="ej: 4829"
                    maxLength={6}
                    required
                    autoFocus
                    style={{ width: '100%', padding: '14px 16px', borderRadius: '10px', border: '1px solid #cbd5e1', fontSize: '24px', textAlign: 'center', letterSpacing: '8px', fontWeight: 'bold', outline: 'none' }}
                  />
                </div>

                <button
                  type="submit"
                  className="btn-primary"
                  disabled={otpLoading || otpCode.trim().length < 4}
                  style={{ width: '100%', padding: '12px', borderRadius: '10px', fontSize: '14.5px', fontWeight: 'bold', display: 'inline-flex', justifyContent: 'center', alignItems: 'center', gap: '8px' }}
                >
                  {otpLoading ? 'Verificando...' : '🔓 Ver Mis Boletas'}
                </button>

                <button
                  type="button"
                  onClick={() => { setOtpStep('REQUEST'); setOtpError(''); setOtpMessage(''); }}
                  style={{ background: 'transparent', border: 'none', color: '#64748b', fontSize: '13px', cursor: 'pointer', textAlign: 'center', textDecoration: 'underline' }}
                >
                  ← Cambiar correo, celular o cédula
                </button>
              </form>
            )}
          </div>
        )}

        {currentUser && !isClient && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              handleSearch()
            }}
            className="stack-sm"
          >
            <div>
              <p className="app-subtitle">Busca un ticket por ID y compártelo fácilmente por redes o correo.</p>
              <label>Buscar ticket</label>
              <div className="row">
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Nombre, email, teléfono, cédula, evento, ID o código"
                />
                <button type="submit" className="btn-primary">
                  Buscar
                </button>
              </div>
            </div>
          </form>
        )}

        {loading && <div>Cargando...</div>}
        {error && <div style={{ color: 'red' }}>{error}</div>}

        {isClient && currentUser && (
          <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={activeTab === 'tickets' ? 'btn-primary' : 'btn-outline'}
              onClick={() => setActiveTab('tickets')}
            >
              Mis Tickets ({results.length})
            </button>
            <button
              type="button"
              className={activeTab === 'abonos' ? 'btn-primary' : 'btn-outline'}
              onClick={() => setActiveTab('abonos')}
            >
              Mis Abonos ({installmentOrders.length})
            </button>
          </div>
        )}

        {isClient && activeTab === 'abonos' && installmentOrders.length === 0 && !loading && (
          <div style={{ color: '#6b7380', padding: '12px 0' }}>
            No tienes compras por abonos registradas.
          </div>
        )}

        {isClient && activeTab === 'abonos' && installmentOrders.length > 0 && (
          <div className="stack-md" style={{ marginBottom: 24 }}>
            <h3 style={{ margin: '8px 0 4px', fontSize: 18 }}>Mis Abonos y Saldos Pendientes</h3>
            {installmentOrders.map((ord) => {
              const totalPesos = Math.round(Number(ord.total_cents || 0) / 100)
              const paidPesos = Math.round(Number(ord.total_paid_cents || 0) / 100)
              const remainingPesos = Math.round(Number(ord.remaining_balance_cents || 0) / 100)
              const pct = totalPesos > 0 ? Math.min(100, Math.round((paidPesos / totalPesos) * 100)) : 0
              const isPendingApproval = ord.status === 'PENDING_APPROVAL'
              const isCompleted = remainingPesos <= 0 || ord.installment_status === 'COMPLETED'
              const inputAmount = abonoAmounts[ord.id] ?? String(remainingPesos)

              const handlePayAbonoWompi = async () => {
                const val = Number(inputAmount)
                if (!Number.isFinite(val) || val <= 0 || val > remainingPesos) {
                  return alert(`Ingresa un monto válido entre $1 y $${remainingPesos.toLocaleString('es-CO')} COP`)
                }
                try {
                  setAbonoBusyOrderId(ord.id)
                  const res = await api.post(`/api/palcos/my-installments/${ord.id}/wompi`, { amountPesos: val })
                  const c = res.data.checkout
                  const redirectUrlWithRef = `${c.redirectUrl}?reference=${encodeURIComponent(c.reference)}`
                  window.location.href =
                    `https://checkout.wompi.co/p/` +
                    `?public-key=${encodeURIComponent(c.publicKey)}` +
                    `&currency=${encodeURIComponent(c.currency)}` +
                    `&amount-in-cents=${encodeURIComponent(c.amountInCents)}` +
                    `&reference=${encodeURIComponent(c.reference)}` +
                    `&signature:integrity=${encodeURIComponent(c.signature)}` +
                    `&redirect-url=${encodeURIComponent(redirectUrlWithRef)}`
                } catch (err) {
                  alert(err?.response?.data?.error || 'Error iniciando pago con Wompi')
                } finally {
                  setAbonoBusyOrderId(null)
                }
              }

              const handleUploadAbonoReceipt = async () => {
                const val = Number(inputAmount)
                const file = abonoFiles[ord.id]
                if (!Number.isFinite(val) || val <= 0 || val > remainingPesos) {
                  return alert(`Ingresa un monto válido entre $1 y $${remainingPesos.toLocaleString('es-CO')} COP`)
                }
                if (!file) return alert('Selecciona la imagen o PDF del comprobante')

                try {
                  setAbonoBusyOrderId(ord.id)
                  const formData = new FormData()
                  formData.append('receipt', file)
                  formData.append('amountPesos', String(val))
                  await api.post(`/api/palcos/my-installments/${ord.id}/receipt`, formData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                  })
                  alert('✅ Comprobante de abono enviado. Queda pendiente de aprobación del organizador.')
                  setAbonoFiles(prev => ({ ...prev, [ord.id]: null }))
                  await loadInstallmentOrders()
                } catch (err) {
                  alert(err?.response?.data?.error || 'Error subiendo comprobante de abono')
                } finally {
                  setAbonoBusyOrderId(null)
                }
              }

              return (
                <div key={ord.id} className="ticket-card" style={{ borderLeft: `4px solid ${isCompleted ? '#10b981' : '#f59e0b'}` }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16 }}>{ord.event_name}</div>
                      <div style={{ fontSize: 13, color: '#64748b' }}>
                        Orden #{ord.id} • {ord.ticket_details || 'Reserva'}
                      </div>
                    </div>
                    <span className="badge" style={{
                      background: isCompleted ? '#dcfce7' : isPendingApproval ? '#dbeafe' : '#fef3c7',
                      color: isCompleted ? '#166534' : isPendingApproval ? '#1e40af' : '#92400e'
                    }}>
                      {isCompleted ? 'PAGADO 100%' : isPendingApproval ? 'COMPROBANTE EN REVISIÓN' : 'SALDO PENDIENTE'}
                    </span>
                  </div>

                  <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, fontSize: 13 }}>
                    <div>Total: <strong>${totalPesos.toLocaleString('es-CO')}</strong></div>
                    <div>Abonado: <strong style={{ color: '#059669' }}>${paidPesos.toLocaleString('es-CO')}</strong></div>
                    <div>Pendiente: <strong style={{ color: '#dc2626' }}>${remainingPesos.toLocaleString('es-CO')}</strong></div>
                  </div>

                  <div style={{ marginTop: 8, height: 8, background: '#e2e8f0', borderRadius: 999, overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', background: isCompleted ? '#10b981' : '#2563eb' }} />
                  </div>

                  {Array.isArray(ord.installments) && ord.installments.length > 0 && (
                    <div style={{ marginTop: 10, fontSize: 12, color: '#475569' }}>
                      <strong>Abonos aprobados:</strong>{' '}
                      {ord.installments.map(ins => `$${Math.round(Number(ins.amount_cents || 0) / 100).toLocaleString('es-CO')} (${ins.payment_method})`).join(' • ')}
                    </div>
                  )}

                  {isCompleted && (
                    <div style={{ marginTop: 12 }}>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={async () => {
                          try {
                            const tRes = await api.get('/api/tickets/my')
                            setResults(tRes.data || [])
                          } catch {}
                          setActiveTab('tickets')
                        }}
                      >
                        🎫 Ver mis tickets con QR
                      </button>
                    </div>
                  )}

                  {!isCompleted && !isPendingApproval && (
                    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid #e2e8f0', display: 'grid', gap: 10 }}>
                      <div>
                        <label style={{ fontSize: 13, fontWeight: 600, display: 'block', marginBottom: 4 }}>
                          Valor a abonar ahora (COP)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={remainingPesos}
                          value={inputAmount}
                          onChange={e => setAbonoAmounts(prev => ({ ...prev, [ord.id]: e.target.value }))}
                          style={{ width: '100%', maxWidth: 220, padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                        />
                      </div>

                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        {ord.payment_config?.enable_wompi && (
                          <button
                            className="btn-primary"
                            disabled={abonoBusyOrderId === ord.id}
                            onClick={handlePayAbonoWompi}
                          >
                            {abonoBusyOrderId === ord.id ? 'Procesando...' : '💳 Abonar con Wompi'}
                          </button>
                        )}

                        {ord.payment_config?.enable_receipt && (
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                            <input
                              type="file"
                              accept="image/*,.pdf"
                              onChange={e => setAbonoFiles(prev => ({ ...prev, [ord.id]: e.target.files?.[0] || null }))}
                              style={{ fontSize: 12 }}
                            />
                            <button
                              className="btn-primary"
                              style={{ background: '#0f172a', borderColor: '#0f172a' }}
                              disabled={abonoBusyOrderId === ord.id}
                              onClick={handleUploadAbonoReceipt}
                            >
                              {abonoBusyOrderId === ord.id ? 'Subiendo...' : '🧾 Subir comprobante de abono'}
                            </button>
                          </div>
                        )}
                      </div>

                      {ord.payment_config?.enable_receipt && (ord.payment_config?.bank_account || ord.payment_config?.bank_account_2) && (
                        <div style={{ fontSize: 12, color: '#475569', background: '#f8fafc', padding: 8, borderRadius: 8 }}>
                          <strong>Cuentas para transferencia:</strong>{' '}
                          {[ord.payment_config.bank_account, ord.payment_config.bank_account_2].filter(Boolean).join(' / ')}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {!isClient && !loading && !error && results.length === 0 && query.trim().length >= 2 && (
          <div style={{ color: '#6b7380' }}>No se encontraron tickets con ese dato.</div>
        )}

        {(!isClient || activeTab === 'tickets') && results.length > 0 && (
          <div className="stack-md">
            {results.map((t) => (
              <div key={t.id} className="ticket-card">
                <div className="ticket-card-header">
                  <div className="stack-sm">
                    <div className="badge">
                      <span>Ticket #{t.id} - {t.ticket_type_name || 'General'}</span>
                    </div>

                    <div style={{ fontSize: 15, fontWeight: 600 }}>{t.event_name || 'Evento'}</div>

                    {t.entry_deadline_time && (
                      <div style={{ fontSize: 12, background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '4px 8px', borderRadius: 6, display: 'inline-block', fontWeight: 600 }}>
                        ⏰ Ingreso permitido sin recargo hasta las {t.entry_deadline_time}
                        {Number(t.lateness_surcharge_fee || 0) > 0 ? ` (Multa extemporánea: $${Number(t.lateness_surcharge_fee).toLocaleString()})` : ''}
                      </div>
                    )}

                    <div style={{ fontSize: 13, color: '#6b7380' }}>
                      Titular: {t.holder_name || 'Invitado'}
                    </div>

                    {t.holder_email && (
                      <div style={{ fontSize: 12, color: '#6b7380' }}>Email: {t.holder_email}</div>
                    )}
                    {t.holder_phone && (
                      <div style={{ fontSize: 12, color: '#6b7380' }}>Tel: {t.holder_phone}</div>
                    )}
                    {t.holder_cc && (
                      <div style={{ fontSize: 12, color: '#6b7380' }}>Cédula: {t.holder_cc}</div>
                    )}
                  </div>

                  <div style={{ textAlign: 'right', fontSize: 11, color: '#9ca3af' }}>
                    Código interno
                    <br />
                    {t.unique_code}
                  </div>
                </div>

                <div
                  className="ticket-qr-box"
                  style={{
                    position: 'relative',
                    width: 'fit-content',
                    margin: '0 auto'
                  }}
                >
                  <QRCode
                    value={t.qr_payload}
                    size={170}
                    bgColor="#FFFFFF"
                    fgColor="#111111"
                    level="H"
                  />

                  <div
                    style={{
                      position: 'absolute',
                      top: '50%',
                      left: '50%',
                      transform: 'translate(-50%, -50%)',
                      width: 32,
                      height: 32,
                      background: '#FFFFFF',
                      borderRadius: 8,
                      padding: 4,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 1px 6px rgba(0,0,0,0.15)'
                    }}
                  >
                    <img
                      src="/CT_simbolo_G.jpg"
                      alt="Logo QR"
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain'
                      }}
                    />
                  </div>
                </div>

                <div className="stack-md" style={{ marginTop: 14 }}>
                  <div className="row wrap">
                    <div className="actions-row">
                      <button className="btn-primary" onClick={() => sharePrettyTicketImage(t)}>
                        Descargar
                      </button>

                      {import.meta.env.VITE_ENABLE_GOOGLE_WALLET === 'true' && (
                        <button
                          className="btn-primary"
                          style={{ backgroundColor: '#111827', borderColor: '#111827' }}
                          onClick={() => window.open(`${import.meta.env.VITE_API_URL || 'https://api.cloud-tickets.com'}/api/tickets/${t.id}/wallet`, '_blank')}
                        >
                          Google Wallet
                        </button>
                      )}

                      {/* Google Wallet inhabilitado temporalmente */}

                      <button
                        className="btn-primary"
                        style={{ backgroundColor: '#25D366', borderColor: '#25D366' }}
                        onClick={() => openWhatsappDrawer(t)}
                      >
                        WhatsApp
                      </button>

                      <button className="btn-primary" onClick={() => openEmailDrawer(t)}>
                        Correo
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Drawer correo */}
      {emailDrawerOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,.35)',
            display: 'flex',
            justifyContent: 'flex-end',
            zIndex: 9999,
          }}
          onClick={() => !sendingEmail && setEmailDrawerOpen(false)}
        >
          <div className="app-card" style={{ width: '90%', maxWidth: '400px', padding: '24px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 16, fontWeight: 800 }}>Enviar ticket por correo</div>
              <button
                className="btn-primary"
                onClick={() => !sendingEmail && setEmailDrawerOpen(false)}
                style={{ padding: '6px 10px' }}
              >
                X
              </button>
            </div>

            <div style={{ marginTop: 12, fontSize: 13, color: '#6b7380' }}>
              Ticket #{selectedTicket?.id} • {selectedTicket?.event_name || 'Evento'}
            </div>

            <div style={{ marginTop: 14 }}>
              <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Enviar a</label>
              <input
                value={emailTo}
                onChange={(e) => setEmailTo(e.target.value)}
                placeholder="correo@dominio.com"
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid #E5E7EB',
                  outline: 'none',
                }}
              />
              <div style={{ marginTop: 8, fontSize: 12, color: '#9ca3af' }}>
                Se enviará un PDF (media carta) con el QR adjunto.
              </div>
            </div>

            <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
              <button
                className="btn-primary"
                disabled={sendingEmail}
                onClick={sendTicketByEmail}
                style={{ flex: 1, opacity: sendingEmail ? 0.7 : 1 }}
              >
                {sendingEmail ? 'Enviando…' : 'Enviar'}
              </button>

              <button
                className="btn-primary"
                disabled={sendingEmail}
                onClick={() => setEmailDrawerOpen(false)}
                style={{ background: '#111827', flex: 1, opacity: sendingEmail ? 0.7 : 1 }}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Drawer WhatsApp */}
      {whatsappDrawerOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,.35)',
            display: 'flex',
            justifyContent: 'flex-end',
            zIndex: 9999,
          }}
          onClick={() => !sendingWhatsapp && setWhatsappDrawerOpen(false)}
        >
          <div className="app-card" style={{ width: '90%', maxWidth: '400px', padding: '24px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 16, fontWeight: 800 }}>Enviar ticket por WhatsApp</div>
              <button
                className="btn-primary"
                onClick={() => !sendingWhatsapp && setWhatsappDrawerOpen(false)}
                style={{ padding: '6px 10px' }}
              >
                X
              </button>
            </div>

            <div style={{ marginTop: 12, fontSize: 13, color: '#6b7380' }}>
              Ticket #{selectedTicket?.id} • {selectedTicket?.event_name || 'Evento'}
            </div>

            <div style={{ marginTop: 14 }}>
              <label style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>Número de WhatsApp</label>
              <input
                value={whatsappPhone}
                onChange={(e) => setWhatsappPhone(e.target.value)}
                placeholder="573007811699"
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid #E5E7EB',
                  outline: 'none',
                }}
              />
              <div style={{ marginTop: 8, fontSize: 12, color: '#9ca3af' }}>
                Se enviará el ticket digital en formato PDF por WhatsApp.
              </div>
            </div>

            <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
              <button
                className="btn-primary"
                disabled={sendingWhatsapp}
                onClick={sendTicketByWhatsapp}
                style={{ flex: 1, backgroundColor: '#25D366', borderColor: '#25D366', opacity: sendingWhatsapp ? 0.7 : 1 }}
              >
                {sendingWhatsapp ? 'Enviando…' : 'Enviar por WhatsApp'}
              </button>

              <button
                className="btn-primary"
                disabled={sendingWhatsapp}
                onClick={() => setWhatsappDrawerOpen(false)}
                style={{ background: '#111827', flex: 1, opacity: sendingWhatsapp ? 0.7 : 1 }}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
