import React, { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import NavBar from '../components/NavBar'
import RoleRoute from '../components/RoleRoute'
import EventAdminMenu from '../components/EventAdminMenu'
import api from '../api'
import QRCode from 'react-qr-code'
import QRCodeLib from 'qrcode'
import { getErrorMessage } from '../utils/errorMessages'

// ✅ Nativo (APK)
import { Capacitor } from '@capacitor/core'
import { Share } from '@capacitor/share'
import { Filesystem, Directory } from '@capacitor/filesystem'

function safeReadUser() {
  try {
    const raw = localStorage.getItem('user')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export default function PurchasePage() {
  const { id } = useParams()
  const [eventData, setEventData] = useState(null)
  const [ticketTypes, setTicketTypes] = useState([])
  const [quantities, setQuantities] = useState({})
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState({})
  const [error, setError] = useState(null)
  const [orderResult, setOrderResult] = useState(null)
  const [loadingEmail, setLoadingEmail] = useState(false)
  const [promoCode, setPromoCode] = useState('')
  const [promoPreview, setPromoPreview] = useState({
    loading: false,
    code: '',
    applied: false,
    discountPesos: 0,
    totalPesos: null,
    error: ''
  })
  const currentUser = useMemo(() => safeReadUser(), [])
  const [paymentConfig, setPaymentConfig] = useState({
    enable_wompi: true,
    enable_manual: false,
    enable_receipt: false,
    has_active_promo_codes: false,
    is_active: true,
    note: '',
    bank_account: ''
  })
  const [manualAccess, setManualAccess] = useState({
    can_confirm_manual_purchase: false,
    is_admin: false,
    is_owner: false,
    is_event_staff: false
  })
  // 👤 datos básicos del cliente
  const [customer, setCustomer] = useState({
    name: currentUser?.name || '',
    email: currentUser?.email || '',
    phone: currentUser?.telefon ||'',
    cc: currentUser?.cedula || ''
  })

  const [useInstallments, setUseInstallments] = useState(false)
  const [abonoAmountPesos, setAbonoAmountPesos] = useState('')

  const selectedItemsSummary = useMemo(() => {
    return ticketTypes
      .map(ticket => {
        const quantity = Number(quantities[ticket.id] || 0)
        if (quantity <= 0) return null

        const unitPrice = Number(ticket.price_pesos || Math.round(Number(ticket.price_cents || 0) / 100))
        return {
          id: ticket.id,
          name: ticket.name,
          quantity,
          unitPrice,
          lineTotal: unitPrice * quantity,
          allowInstallments: Boolean(ticket.allow_installments),
          minInitialAbonoPesos: Math.round(Number(ticket.min_initial_abono_cents || 0) / 100)
        }
      })
      .filter(Boolean)
  }, [ticketTypes, quantities])

  const canUseInstallments = useMemo(() => {
    return selectedItemsSummary.length > 0 && selectedItemsSummary.every(item => item.allowInstallments)
  }, [selectedItemsSummary])

  const minInitialAbonoPesos = useMemo(() => {
    if (!canUseInstallments) return 0
    return Math.max(0, ...selectedItemsSummary.map(item => item.minInitialAbonoPesos || 0))
  }, [canUseInstallments, selectedItemsSummary])

  const selectedTotalPesos = useMemo(() => {
    return selectedItemsSummary.reduce((acc, item) => acc + Number(item.lineTotal || 0), 0)
  }, [selectedItemsSummary])

  const selectedApproxTotalPesos = useMemo(() => {
    if (selectedTotalPesos <= 0) return 0
    return Math.round(selectedTotalPesos / 100) * 100
  }, [selectedTotalPesos])

  const previewDiscountPesos = Number(promoPreview.discountPesos || 0)
  const previewTotalPesos =
    promoPreview.totalPesos != null ? Number(promoPreview.totalPesos) : selectedTotalPesos
  const previewApproxTotalPesos =
    previewTotalPesos > 0 ? Math.round(previewTotalPesos / 100) * 100 : 0

  function formatPrice(value) {
    return new Intl.NumberFormat('es-CO').format(Number(value || 0))
  }

  const [paymentMode, setPaymentMode] = useState(null) // null | 'receipt' | 'manual'  
  const [receiptFile, setReceiptFile] = useState(null)
  const [receiptOrderId, setReceiptOrderId] = useState(null)
  const [uploadingReceipt, setUploadingReceipt] = useState(false)
  const [creatingReceiptOrder, setCreatingReceiptOrder] = useState(false)
  const cancelReceiptFlow = () => {
    setPaymentMode(null)
    setReceiptFile(null)
    setReceiptOrderId(null)
    setErrors({})
    setError(null)
  }
  const validateReceiptFlow = () => {
    const okCustomer = validateForm()

    const newErrors = {}
    if (!receiptFile) {
      newErrors.receipt_file = 'Debes seleccionar un comprobante'
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(prev => ({ ...prev, ...newErrors }))
    }

    return okCustomer && Object.keys(newErrors).length === 0
  }

  const validateReceiptForm = () => {
    const newErrors = {}
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

    if (!receiptCustomer.name.trim()) newErrors.receipt_name = 'El nombre es obligatorio'

    if (!receiptCustomer.email.trim()) {
      newErrors.receipt_email = 'El correo es obligatorio'
    } else if (!emailRegex.test(receiptCustomer.email.trim())) {
      newErrors.receipt_email = 'Formato de correo inválido'
    }

    if (!receiptCustomer.phone.trim()) newErrors.receipt_phone = 'El teléfono es obligatorio'
    if (!receiptCustomer.cc.trim()) newErrors.receipt_cc = 'La cédula es obligatoria'

    const hasTickets = Object.values(quantities).some(qty => qty > 0)
    if (!hasTickets) newErrors.tickets = 'Debes seleccionar al menos un ticket'

    if (!receiptFile) newErrors.receipt_file = 'Debes seleccionar un comprobante'

    setErrors(prev => ({ ...prev, ...newErrors }))
    return Object.keys(newErrors).length === 0
  }

const handleCreateReceiptOrder = async () => {
  setError(null)
  setOrderResult(null)

  const items = Object.entries(quantities)
    .filter(([_, qty]) => Number(qty) > 0)
    .map(([ticketTypeId, quantity]) => ({
      ticket_type_id: Number(ticketTypeId),
      quantity: Number(quantity)
    }))

  if (!validateReceiptFlow()) return

  try {
    setCreatingReceiptOrder(true)
    const normalizedPromo = paymentConfig.has_active_promo_codes
      ? String(promoCode || '').trim()
      : ''

    const reservePayload = {
      buyer_name: customer.name,
      buyer_email: customer.email,
      buyer_phone: customer.phone,
      buyer_cc: customer.cc,
      items
    }

    if (normalizedPromo) {
      reservePayload.promoCode = normalizedPromo
    }

    if (canUseInstallments && useInstallments && Number(abonoAmountPesos) > 0) {
      reservePayload.abonoAmountPesos = Number(abonoAmountPesos)
    }

    const reserveRes = await api.post('/api/orders/manual-reserve', reservePayload)

    const orderId =
      reserveRes?.data?.order?.id ||
      reserveRes?.data?.id ||
      reserveRes?.data?.orderId

    if (!orderId) {
      throw new Error('ORDER_ID_NOT_FOUND')
    }

    setReceiptOrderId(orderId)

    const formData = new FormData()
    formData.append('receipt', receiptFile)

    setUploadingReceipt(true)

    await api.patch(`/api/orders/upload-receipt/${orderId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data'
      }
    })

    alert('✅ Comprobante subido correctamente. Tu orden quedó pendiente de aprobación.')

    setReceiptFile(null)
    setPaymentMode(null)
    setErrors({})
    setQuantities({})
  } catch (err) {
    console.error(err)
    setError(getErrorMessage(err?.response?.data?.error || err?.response?.data?.message || err?.message || 'Error creando la reserva con comprobante'))
  } finally {
    setCreatingReceiptOrder(false)
    setUploadingReceipt(false)
  }
}
  function computeTicketState(ticket) {
    const now = new Date()

    if (ticket.status === 'HIDDEN') return 'OCULTO'
    if (ticket.status === 'SOLD_OUT') return 'AGOTADO'

    const stockRestante =
      ticket.stock_restante != null
        ? Number(ticket.stock_restante)
        : Number(ticket.stock_total || 0) - Number(ticket.stock_sold || 0)

    if (stockRestante <= 0) return 'AGOTADO'

    if (ticket.sales_start_at && now < new Date(ticket.sales_start_at)) {
      return 'PROGRAMADO'
    }

    if (ticket.sales_end_at && now > new Date(ticket.sales_end_at)) {
      return 'EXPIRADO'
    }

    return 'VIGENTE'
  }

  useEffect(() => {
  let ignore = false

  const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms))

  const load = async () => {
    setLoading(true)
    setError(null)

    const maxAttempts = 4

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const [evRes, ttRes] = await Promise.all([
          api.get('/api/events', { timeout: 15000 }),
          api.get('/api/ticket-types', {
            params: { eventId: id },
            timeout: 15000
          })
        ])

        if (ignore) return

        const event = evRes.data.find(e => String(e.id) === String(id))
        setEventData(event || null)

        const role = currentUser?.role || 'CLIENT'
        const canSeeCourtesyTickets = role === 'ADMIN' || role === 'STAFF'

        const ticketsVigentes = (ttRes.data || []).filter(ticket => {
          const isVigente = computeTicketState(ticket) === 'VIGENTE'
          const isCourtesy = Number(ticket.price_pesos || 0) <= 0
          const isAdmin = role === 'ADMIN'

          // Si el admin está logueado, puede ver TODOS los tickets sin importar la fecha
          if (!isVigente && !isAdmin) return false
          if (isCourtesy && !canSeeCourtesyTickets) return false

          return true
        })

        setTicketTypes(ticketsVigentes)

        try {
          const payRes = await api.get(`/api/events/${id}/payment-config`, {
            timeout: 15000
          })

          if (!ignore && payRes?.data) {
            setPaymentConfig({
              enable_wompi: !!payRes.data.enable_wompi,
              enable_manual: !!payRes.data.enable_manual,
              enable_receipt: !!payRes.data.enable_receipt,
              has_active_promo_codes: !!payRes.data.has_active_promo_codes,
              is_active: payRes.data.is_active ?? true,
              note: payRes.data.note || '',
              bank_account: payRes.data.bank_account || '',
              bank_account_2: payRes.data.bank_account_2 || ''
            })

            if (!payRes.data.has_active_promo_codes) {
              setPromoCode('')
            }
          }
        } catch (e) {
          console.error('payment-config load error', e)
        }

        try {
          const accessRes = await api.get(
            `/api/eventstaff/${id}/manual-purchase-access`,
            { timeout: 15000 }
          )

          if (!ignore && accessRes?.data) {
            setManualAccess(accessRes.data)
          }
        } catch (e) {
          console.error('manual-purchase-access load error', e)

          const isAdmin = currentUser?.role === 'ADMIN'
          const isStaff = currentUser?.role === 'STAFF'

          if (!ignore) {
            setManualAccess({
              can_confirm_manual_purchase: isAdmin || isStaff,
              is_admin: isAdmin,
              is_owner: false,
              is_event_staff: isStaff
            })
          }
        }

        if (!ignore) setLoading(false)
        return
      } catch (err) {
        console.error(`Intento ${attempt} fallido cargando PurchasePage`, err)

        if (attempt === maxAttempts) {
          if (!ignore) {
            setError(
              err?.response?.data?.message ||
              'No se pudo cargar la compra. Intenta de nuevo en unos segundos.'
            )
            setLoading(false)
          }
          return
        }

        await wait(2500)
      }
    }
  }

  load()

  return () => {
    ignore = true
  }
  }, [id, currentUser])

  useEffect(() => {
    if (!paymentConfig.has_active_promo_codes) {
      setPromoPreview({
        loading: false,
        code: '',
        applied: false,
        discountPesos: 0,
        totalPesos: null,
        error: ''
      })
      return
    }

    const normalizedPromo = String(promoCode || '').trim()
    if (!normalizedPromo || selectedTotalPesos <= 0) {
      setPromoPreview({
        loading: false,
        code: normalizedPromo,
        applied: false,
        discountPesos: 0,
        totalPesos: null,
        error: ''
      })
      return
    }

    const items = Object.entries(quantities)
      .filter(([_, qty]) => Number(qty) > 0)
      .map(([ticketTypeId, quantity]) => ({
        ticketTypeId: Number(ticketTypeId),
        quantity: Number(quantity)
      }))

    if (items.length === 0) return

    let cancelled = false
    const promoErrorMap = {
      PROMO_CODE_NOT_FOUND: 'El código promocional no existe para este evento.',
      PROMO_CODE_INACTIVE: 'El código promocional está inactivo.',
      PROMO_CODE_NOT_STARTED: 'El código promocional aún no está vigente.',
      PROMO_CODE_EXPIRED: 'El código promocional ya expiró.',
      PROMO_CODE_MIN_ORDER_NOT_MET: 'Tu compra no cumple el mínimo para aplicar el código.',
      PROMO_CODE_EXHAUSTED: 'El código promocional ya alcanzó el máximo de usos.',
      PROMO_CODE_INVALID_CONFIG: 'El código promocional está mal configurado.'
    }

    setPromoPreview(prev => ({
      ...prev,
      loading: true,
      code: normalizedPromo,
      error: ''
    }))

    const timer = setTimeout(async () => {
      try {
        const res = await api.post('/api/checkout/promo-preview', {
          items,
          promoCode: normalizedPromo
        })

        if (cancelled) return

        setPromoPreview({
          loading: false,
          code: normalizedPromo,
          applied: !!res.data?.promo?.applied,
          discountPesos: Math.round(Number(res.data?.promo?.discountCents || 0) / 100),
          totalPesos: Math.round(Number(res.data?.promo?.totalCents || 0) / 100),
          error: ''
        })
      } catch (err) {
        if (cancelled) return

        const backendError = err?.response?.data?.error
        setPromoPreview({
          loading: false,
          code: normalizedPromo,
          applied: false,
          discountPesos: 0,
          totalPesos: selectedTotalPesos,
          error: promoErrorMap[backendError] || 'No se pudo validar el código promocional.'
        })
      }
    }, 350)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [paymentConfig.has_active_promo_codes, promoCode, quantities, selectedTotalPesos])

  // Drawer correo (Resend backend)
  const [emailDrawerOpen, setEmailDrawerOpen] = useState(false)
  const [emailTo, setEmailTo] = useState('')
  const [selectedTicket, setSelectedTicket] = useState(null)
  const [sendingEmail, setSendingEmail] = useState(false)

  const openEmailDrawer = (ticket) => {
    setSelectedTicket(ticket)
    setEmailTo(customer.email || ticket.holder_email || '')
    setEmailDrawerOpen(true)
  }

  const [orderDrawerOpen, setOrderDrawerOpen] = useState(false)
  const [orderEmailTo, setOrderEmailTo] = useState('')
  const [isSendingBulk, setIsSendingBulk] = useState(false)

  const openOrderEmailDrawer = () => {
    const emailDeCompra = customer?.email || orderResult?.order?.buyer_email || ''
    setOrderEmailTo(emailDeCompra)
    setOrderDrawerOpen(true)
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

  // Drawer WhatsApp (Backend resend-whatsapp API - Mismo método que Mis Tickets)
  const [whatsappDrawerOpen, setWhatsappDrawerOpen] = useState(false)
  const [whatsappPhone, setWhatsappPhone] = useState('')
  const [sendingWhatsapp, setSendingWhatsapp] = useState(false)

  const openWhatsappDrawer = (ticket) => {
    setSelectedTicket(ticket)
    setWhatsappPhone(customer.phone || ticket.holder_phone || '')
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

  // Drawer WhatsApp Orden Completa
  const [orderWhatsappDrawerOpen, setOrderWhatsappDrawerOpen] = useState(false)
  const [orderWhatsappPhone, setOrderWhatsappPhone] = useState('')
  const [isSendingBulkWhatsapp, setIsSendingBulkWhatsapp] = useState(false)

  const openOrderWhatsappDrawer = () => {
    setOrderWhatsappPhone(customer?.phone || '')
    setOrderWhatsappDrawerOpen(true)
  }

  const sendOrderTicketsByWhatsapp = async () => {
    const idReal = orderResult?.order?.id || orderResult?.id
    if (!idReal) return alert('No se encontró el ID de la orden')

    const phone = (orderWhatsappPhone || '').replace(/\D/g, '')
    if (phone.length < 8) {
      alert('Escribe un número de teléfono válido (ej: 573007811699).')
      return
    }

    try {
      setIsSendingBulkWhatsapp(true)
      await api.post('/api/whatsapp/send-order-tickets', { orderId: idReal, to: phone })
      alert('✅ Todos los tickets han sido enviados por WhatsApp correctamente.')
      setOrderWhatsappDrawerOpen(false)
    } catch (e) {
      console.error(e)
      alert(e?.response?.data?.message || 'No se pudo enviar el paquete de tickets por WhatsApp.')
    } finally {
      setIsSendingBulkWhatsapp(false)
    }
  }

  const validateForm = () => {
    const newErrors = {}
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

    if (!customer.name.trim()) newErrors.name = "El nombre es obligatorio"

    if (!customer.email.trim()) {
      newErrors.email = "El correo es obligatorio"
    } else if (!emailRegex.test(customer.email.trim())) {
      newErrors.email = "Formato de correo inválido"
    }

    if (!customer.phone.trim()) newErrors.phone = "El teléfono es obligatorio"
    if (!customer.cc.trim()) newErrors.cc = "La cédula es obligatoria"

    const hasTickets = Object.values(quantities).some(qty => qty > 0)
    if (!hasTickets) newErrors.tickets = "Debes seleccionar al menos un ticket"

    if (canUseInstallments && useInstallments) {
      const abonoNum = Number(abonoAmountPesos)
      if (!Number.isFinite(abonoNum) || abonoNum <= 0) {
        newErrors.abono = "Ingresa un monto de abono válido"
      } else if (minInitialAbonoPesos > 0 && abonoNum < minInitialAbonoPesos) {
        newErrors.abono = `El abono mínimo inicial es $${formatPrice(minInitialAbonoPesos)}`
      } else if (abonoNum > previewTotalPesos) {
        newErrors.abono = `El abono no puede superar el total ($${formatPrice(previewTotalPesos)})`
      }
    }

    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }

  const handleQuantityChange = (typeId, value) => {
    const qty = parseInt(value || '0', 10)
    setQuantities(prev => ({ ...prev, [typeId]: isNaN(qty) ? 0 : qty }))
  }

  const handleBuy = async () => {
    setError(null)
    setErrors({})
    setOrderResult(null)

    const items = Object.entries(quantities)
      .filter(([_, qty]) => qty > 0)
      .map(([ticketTypeId, quantity]) => ({
        ticketTypeId: Number(ticketTypeId),
        quantity
      }))

    try {
      if (!validateForm()) return
      setPaymentMode('manual')
      setOrderEmailTo(customer.email)
      const normalizedPromo = paymentConfig.has_active_promo_codes
        ? String(promoCode || '').trim()
        : ''
      const payload = { customer, items }
      if (normalizedPromo) {
        payload.promoCode = normalizedPromo
      }
      if (canUseInstallments && useInstallments && Number(abonoAmountPesos) > 0) {
        payload.abonoAmountPesos = Number(abonoAmountPesos)
      }
      const res = await api.post('/api/orders', payload)
      setOrderResult(res.data)
    } catch (err) {
      console.error(err)
      const backendError = err?.response?.data?.error
      const promoErrorMap = {
        INSTALLMENTS_NOT_ALLOWED: 'Al menos uno de los tickets seleccionados no permite pago por abonos.',
        INVALID_ABONO_AMOUNT: 'El monto del abono no es válido o no cumple el mínimo inicial.',
        PROMO_CODE_NOT_FOUND: 'El código promocional no existe para este evento.',
        PROMO_CODE_INACTIVE: 'El código promocional está inactivo.',
        PROMO_CODE_NOT_STARTED: 'El código promocional aún no está vigente.',
        PROMO_CODE_EXPIRED: 'El código promocional ya expiró.',
        PROMO_CODE_MIN_ORDER_NOT_MET: 'Tu compra no cumple el mínimo para aplicar el código.',
        PROMO_CODE_EXHAUSTED: 'El código promocional ya alcanzó el máximo de usos.',
        PROMO_CODE_INVALID_CONFIG: 'El código promocional está mal configurado.'
      }
      setError(promoErrorMap[backendError] || (backendError ? getErrorMessage(backendError) : 'Error creando la orden'))
      setPaymentMode(null)
    }
  }

  const handlePayWithWompi = async () => {
    setError(null)
    setErrors({})
    setOrderResult(null)

    const items = Object.entries(quantities)
      .filter(([_, qty]) => qty > 0)
      .map(([ticketTypeId, quantity]) => ({
        ticketTypeId: Number(ticketTypeId),
        quantity
      }))

    if (!validateForm()) return

    try {
      const normalizedPromo = paymentConfig.has_active_promo_codes
        ? String(promoCode || '').trim()
        : ''
      const payload = { customer, items }
      if (normalizedPromo) {
        payload.promoCode = normalizedPromo
      }
      if (canUseInstallments && useInstallments && Number(abonoAmountPesos) > 0) {
        payload.abonoAmountPesos = Number(abonoAmountPesos)
      }

      const res = await api.post('/api/checkout/start', payload)
      const c = res.data.checkout

      const redirectUrlWithRef =
        `${c.redirectUrl}?reference=${encodeURIComponent(c.reference)}`

      const wompiUrl =
        `https://checkout.wompi.co/p/` +
        `?public-key=${encodeURIComponent(c.publicKey)}` +
        `&currency=${encodeURIComponent(c.currency)}` +
        `&amount-in-cents=${encodeURIComponent(c.amountInCents)}` +
        `&reference=${encodeURIComponent(c.reference)}` +
        `&signature:integrity=${encodeURIComponent(c.signature)}` +
        `&redirect-url=${encodeURIComponent(redirectUrlWithRef)}`

      window.location.href = wompiUrl
    } catch (err) {
      console.error(err)
      const backendError = err?.response?.data?.error
      const promoErrorMap = {
        PROMO_CODE_NOT_FOUND: 'El código promocional no existe para este evento.',
        PROMO_CODE_INACTIVE: 'El código promocional está inactivo.',
        PROMO_CODE_NOT_STARTED: 'El código promocional aún no está vigente.',
        PROMO_CODE_EXPIRED: 'El código promocional ya expiró.',
        PROMO_CODE_MIN_ORDER_NOT_MET: 'Tu compra no cumple el mínimo para aplicar el código.',
        PROMO_CODE_EXHAUSTED: 'El código promocional ya alcanzó el máximo de usos.',
        PROMO_CODE_INVALID_CONFIG: 'El código promocional está mal configurado.'
      }

      setError(promoErrorMap[backendError] || 'Error iniciando pago con Wompi')
    }
  }

  const getTicketUrl = (t) => {
    return `${window.location.origin}/my-tickets`
  }

  const loadImage = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = reject
      img.src = src
    })

  const generateTicketImage = async (t) => {
    const qrDataUrl = await QRCodeLib.toDataURL(t.qr_payload, {
      margin: 2,
      width: 700,
      errorCorrectionLevel: 'H'
    })

    const canvas = document.createElement('canvas')
    canvas.width = 1200
    canvas.height = 630
    const ctx = canvas.getContext('2d')

    ctx.fillStyle = '#0B1220'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    ctx.fillStyle = '#FFFFFF'
    roundRect(ctx, 60, 60, 1080, 510, 24, true, false)

    const grad = ctx.createLinearGradient(60, 60, 1140, 60)
    grad.addColorStop(0, '#2E6BFF')
    grad.addColorStop(1, '#00D4FF')
    ctx.fillStyle = grad
    roundRect(ctx, 60, 60, 1080, 88, 24, true, false)

    ctx.fillStyle = '#0B1220'
    ctx.font = '700 34px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(eventData?.name || 'Evento', 90, 190)

    ctx.fillStyle = '#4B5563'
    ctx.font = '500 20px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText('Tu acceso está listo. Presenta este QR en la entrada.', 90, 230)

    ctx.fillStyle = '#111827'
    ctx.font = '700 22px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(`Titular: ${t.holder_name || customer.name || '—'}`, 90, 280)

    ctx.fillStyle = '#374151'
    ctx.font = '500 20px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(`Correo: ${t.holder_email || customer.email || '—'}`, 90, 312)

    ctx.fillStyle = '#6B7280'
    ctx.font = '500 18px system-ui, -apple-system, Segoe UI, Roboto'
    ctx.fillText(`Ticket #${t.id} • Código: ${t.unique_code}`, 90, 350)

    const qrImg = await loadImage(qrDataUrl)

    ctx.fillStyle = '#F3F4F6'
    roundRect(ctx, 780, 170, 300, 300, 18, true, false)
    ctx.drawImage(qrImg, 800, 190, 260, 260)

    // logo en el centro del QR
    try {
      const logoImg = await loadImage('/CT_simbolo_G.jpg') // o /logo-ct.jpg
      const logoSize = 42
      const logoX = 800 + (260 / 2) - (logoSize / 2)
      const logoY = 190 + (260 / 2) - (logoSize / 2)

      ctx.fillStyle = '#FFFFFF'
      roundRect(ctx, logoX - 6, logoY - 6, logoSize + 12, logoSize + 12, 10, true, false)
      ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize)
    } catch (e) {
      console.warn('No se pudo cargar el logo del centro del QR', e)
    }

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

  const shareNativeTicketImage = async (t, message) => {
    const dataUrl = await generateTicketImage(t)
    const base64 = dataUrl.split(',')[1]
    const fileName = `ticket-${t.id}-${Date.now()}.png`

    const result = await Filesystem.writeFile({
      path: fileName,
      data: base64,
      directory: Directory.Cache
    })

    await Share.share({
      title: 'Tu ticket',
      text: message,
      url: result.uri,
      dialogTitle: 'Compartir ticket'
    })
  }

  const sharePrettyTicketImage = async (t) => {
    const url = getTicketUrl(t)
    const text =
      `🎫 Ticket para ${eventData?.name || 'el evento'}\n` +
      `Titular: ${t.holder_name || customer.name || '—'}\n` +
      `Correo: ${t.holder_email || customer.email || '—'}\n` +
      `Ticket #${t.id} • Código: ${t.unique_code}\n` +
      `Ver: ${url}`

    try {
      if (Capacitor.isNativePlatform()) {
        await shareNativeTicketImage(t, text)
        return
      }

      const dataUrl = await generateTicketImage(t)
      const res = await fetch(dataUrl)
      const blob = await res.blob()
      const file = new File([blob], `ticket-${t.id}.png`, { type: 'image/png' })

      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file], text })) {
        await navigator.share({ title: 'Tu ticket', text, files: [file] })
      } else {
        const link = document.createElement('a')
        link.href = dataUrl
        link.download = `ticket-${t.id}.png`
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
      }
    } catch (e) {
      console.error(e)
      alert('No se pudo generar/compartir la imagen.')
    }
  }

  const shareWhatsApp = async (t) => {
    const url = getTicketUrl(t)
    const rawPhone = customer.phone || t.holder_phone || ''
    const cleanPhone = String(rawPhone).replace(/[^0-9]/g, '')
    
    let fullPhone = cleanPhone
    if (cleanPhone.length === 10 && (cleanPhone.startsWith('3') || cleanPhone.startsWith('7'))) {
      fullPhone = `57${cleanPhone}`
    }

    const msg =
      `🎫 *Tu ticket para ${eventData?.name || 'el evento'}*\n\n` +
      `👤 *Titular:* ${t.holder_name || customer.name || '—'}\n` +
      `🎟️ *Ticket ID:* #${t.id}\n` +
      `🔑 *Código Único:* ${t.unique_code}\n\n` +
      `📲 *Ver y descargar ticket:* ${url}`

    try {
      if (Capacitor.isNativePlatform()) {
        await shareNativeTicketImage(t, msg)
        return
      }

      const waUrl = fullPhone
        ? `https://api.whatsapp.com/send?phone=${fullPhone}&text=${encodeURIComponent(msg)}`
        : `https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`

      window.open(waUrl, '_blank')
    } catch (e) {
      console.error(e)
      alert('No se pudo compartir por WhatsApp.')
    }
  }

  const shareOrderWhatsApp = () => {
    const rawPhone = customer.phone || ''
    const cleanPhone = String(rawPhone).replace(/[^0-9]/g, '')
    let fullPhone = cleanPhone
    if (cleanPhone.length === 10 && (cleanPhone.startsWith('3') || cleanPhone.startsWith('7'))) {
      fullPhone = `57${cleanPhone}`
    }

    const orderId = orderResult?.order?.id || orderResult?.id
    const tickets = orderResult?.tickets || []

    let msg = `🎫 *Tus tickets para ${eventData?.name || 'el evento'}*\n` +
      `*Orden #${orderId}*\n` +
      `👤 *Titular:* ${customer.name || '—'}\n` +
      `🔢 *Total tickets:* ${tickets.length}\n\n`

    tickets.forEach((t) => {
      const url = getTicketUrl(t)
      msg += `🎟️ *Ticket #${t.id}* (${t.unique_code})\n📲 ${url}\n\n`
    })

    const waUrl = fullPhone
      ? `https://api.whatsapp.com/send?phone=${fullPhone}&text=${encodeURIComponent(msg)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`

    window.open(waUrl, '_blank')
  }

  const shareEmail = async (t) => {
    const url = getTicketUrl(t)
    const subject = `Tu ticket para ${eventData?.name || 'el evento'}`
    const body =
      `Hola ${t.holder_name || customer.name || ''},\n\n` +
      `Aquí está tu ticket:\n` +
      `Evento: ${eventData?.name || ''}\n` +
      `Ticket #${t.id}\n` +
      `Código: ${t.unique_code}\n\n` +
      `¡Nos vemos pronto!`

    try {
      if (Capacitor.isNativePlatform()) {
        await shareNativeTicketImage(t, `${subject}\n\n${body}`)
        return
      }

      const to = t.holder_email || customer.email || ''
      const mailto =
        `mailto:${encodeURIComponent(to)}` +
        `?subject=${encodeURIComponent(subject)}` +
        `&body=${encodeURIComponent(body)}`
      window.location.href = mailto

      const dataUrl = await generateTicketImage(t)
      const link = document.createElement('a')
      link.href = dataUrl
      link.download = `ticket-${t.id}.png`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    } catch (e) {
      console.error(e)
      alert('No se pudo preparar el correo.')
    }
  }

  const handleResendEmail = async () => {
    const idDeOrden = orderResult?.order?.id || orderResult?.id
    if (!idDeOrden) return alert('No se encontró el ID de la orden')

    setLoadingEmail(true)
    try {
      await api.post(`/api/orders/${idDeOrden}/resend-email`)
      alert('✅ Correo de tickets reenviado con éxito.')
    } catch (err) {
      console.error(err)
      alert('❌ Error al reenviar el correo.')
    } finally {
      setLoadingEmail(false)
    }
  }

  const sendAllTicketsByEmail = async () => {
    const idDeOrden = orderResult?.order?.id || orderResult?.id

    if (!idDeOrden) return alert('No se encontró el ID de la orden')

    const confirmar = window.confirm("¿Deseas recibir un único correo con todos los tickets de esta orden?")
    if (!confirmar) return

    setLoadingEmail(true)
    try {
      await api.post(`/api/orders/${idDeOrden}/resend-email`)
      alert('✅ ¡Éxito! Se ha enviado un correo con todos tus tickets adjuntos.')
    } catch (err) {
      console.error(err)
      const msg = err.response?.status === 500
        ? 'El servidor está ocupado generando los PDF. Por favor, intenta de nuevo en un momento.'
        : 'No pudimos procesar el envío masivo.'
      alert(`❌ ${msg}`)
    } finally {
      setLoadingEmail(false)
    }
  }

  const canUseManualConfirm =
    !!paymentConfig.enable_manual &&
    !!manualAccess.can_confirm_manual_purchase

  const canUseWompi =
    !!paymentConfig.enable_wompi &&
    (paymentConfig.is_active ?? true)

  if (loading) return <div>Cargando...</div>
  if (error) return <div style={{ color: 'red' }}>{error}</div>
  if (!eventData) return <div>Evento no encontrado</div>

  return (
    <div>
      {(manualAccess.is_admin || manualAccess.is_owner) && (
        <div style={{ marginBottom: 20 }}>
          <EventAdminMenu eventId={id} />
        </div>
      )}
      <h2>Comprar tickets para: {eventData.name}</h2>
      <p>{eventData.description}</p>
      {paymentMode !== 'manual' && paymentMode !== 'receipt' && (
        <>
          <h3>Datos del titular del ticket</h3>
          <div style={{ maxWidth: '400px', marginBottom: '15px' }}>
            <div style={{ maxWidth: '400px', marginBottom: '15px' }}>
              <div style={{ marginBottom: '8px' }}>
                <label>Nombre</label>
                <input
                  type="text"
                  value={customer.name}
                  onChange={e => {
                    setCustomer({ ...customer, name: e.target.value })
                    if (errors.name) setErrors({ ...errors, name: null })
                  }}
                  style={{ width: '100%', padding: '8px', border: errors.name ? '2px solid red' : '1px solid #ccc' }}
                />
                {errors.name && <span style={{ color: 'red', fontSize: '12px' }}>{errors.name}</span>}
              </div>

              <div style={{ marginBottom: '8px' }}>
                <label>Email</label>
                <input
                  type="email"
                  inputMode="email"
                  value={customer.email}
                  onChange={e => {
                    setCustomer({ ...customer, email: e.target.value })
                    if (errors.email) setErrors({ ...errors, email: null })
                  }}
                  style={{
                    width: '100%',
                    padding: '8px',
                    border: errors.email ? '2px solid #ef4444' : '1px solid #ccc',
                    borderRadius: '6px'
                  }}
                />
                {errors.email && (
                  <span style={{ color: '#ef4444', fontSize: '12px', marginTop: '4px', display: 'block' }}>
                    {errors.email}
                  </span>
                )}
              </div>

              <div style={{ marginBottom: '8px' }}>
                <label>Teléfono</label>
                <input
                  type="text"
                  value={customer.phone}
                  onChange={e => {
                    setCustomer({ ...customer, phone: e.target.value })
                    if (errors.phone) setErrors({ ...errors, phone: null })
                  }}
                  style={{ width: '100%', padding: '8px', border: errors.phone ? '2px solid red' : '1px solid #ccc' }}
                />
                {errors.phone && <span style={{ color: 'red', fontSize: '12px' }}>{errors.phone}</span>}
              </div>

              <div style={{ marginBottom: '8px' }}>
                <label>Cédula</label>
                <input
                  type="text"
                  value={customer.cc}
                  onChange={e => {
                    setCustomer({ ...customer, cc: e.target.value })
                    if (errors.cc) setErrors({ ...errors, cc: null })
                  }}
                  style={{ width: '100%', padding: '8px', border: errors.cc ? '2px solid red' : '1px solid #ccc' }}
                />
                {errors.cc && <span style={{ color: 'red', fontSize: '12px' }}>{errors.cc}</span>}
              </div>

              {errors.tickets && (
                <div style={{ color: 'red', fontSize: '12px', marginTop: '8px' }}>
                  {errors.tickets}
                </div>
              )}
            </div>

            <h3>Tipos de ticket</h3>
            {ticketTypes.length === 0 ? (
              <div style={{ padding: '14px 18px', background: '#fffbe6', border: '1px solid #ffe58f', borderRadius: '10px', color: '#8c6b00', fontWeight: '500', margin: '12px 0' }}>
                ⚠️ No hay tipos de ticket configurados para este evento.
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Nombre</th>
                    <th>Precio</th>
                    <th>Cantidad</th>
                  </tr>
                </thead>
                <tbody>
                  {ticketTypes.map(tt => (
                    <tr key={tt.id}>
                      <td>{tt.name}</td>
                      <td>{new Intl.NumberFormat('es-ES').format(tt.price_pesos)}</td>
                      <td>
                        <input
                          type="number"
                          min=""
                          value={quantities[tt.id] ?? ''}
                          onChange={e => handleQuantityChange(tt.id, e.target.value)}
                          style={{ width: '60px' }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {ticketTypes.length > 0 && !!paymentConfig.has_active_promo_codes && (
            <div style={{ marginTop: '12px', maxWidth: '320px' }}>
              <label>Código promocional (opcional)</label>
              <input
                type="text"
                value={promoCode}
                onChange={e => setPromoCode(e.target.value.toUpperCase())}
                placeholder="EJ: LANZAMIENTO10"
                style={{ width: '100%', padding: '8px', border: '1px solid #ccc', borderRadius: '6px' }}
              />
              <div style={{ marginTop: '6px', fontSize: '12px', color: '#6b7280' }}>
                Se validará al confirmar el método de pago.
              </div>
              {promoPreview.loading && (
                <div style={{ marginTop: '6px', fontSize: '12px', color: '#6b7280' }}>
                  Validando código...
                </div>
              )}
              {!promoPreview.loading && !!promoPreview.error && promoPreview.code === String(promoCode || '').trim() && (
                <div style={{ marginTop: '6px', fontSize: '12px', color: '#b42318' }}>
                  {promoPreview.error}
                </div>
              )}
            </div>
            )}

            {selectedTotalPesos > 0 && (
              <div
                className="app-card"
                style={{
                  marginTop: 16,
                  padding: 18,
                  border: '1px solid #E5E7EB',
                  borderRadius: 16,
                  background: '#f8fafc'
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.04em', color: '#6b7280', textTransform: 'uppercase' }}>
                  Resumen de pago
                </div>
                <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <span>Subtotal</span>
                    <strong>${formatPrice(selectedTotalPesos)}</strong>
                  </div>
                  {previewDiscountPesos > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, color: '#027a48' }}>
                      <span>Descuento promocional</span>
                      <strong>-${formatPrice(previewDiscountPesos)}</strong>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, paddingTop: 8, borderTop: '1px solid #e5e7eb' }}>
                    <span>Total base</span>
                    <strong>${formatPrice(previewTotalPesos)}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 20 }}>
                    <span>Total aproximado a pagar</span>
                    <strong>${formatPrice(previewApproxTotalPesos)}</strong>
                  </div>
                </div>
                <div style={{ marginTop: 8, fontSize: 12, color: '#6b7280' }}>
                  El valor aproximado se redondea a centenas para facilitar la transferencia.
                </div>

                {canUseInstallments && (
                  <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid #e5e7eb' }}>
                    <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8, color: '#0f172a' }}>
                      💳 Modalidad de pago (Abonos habilitados)
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 12 }}>
                      <button
                        type="button"
                        onClick={() => {
                          setUseInstallments(false)
                          if (errors.abono) setErrors(prev => ({ ...prev, abono: null }))
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '10px 12px',
                          borderRadius: 10,
                          border: !useInstallments ? '2px solid #2563eb' : '1px solid #cbd5e1',
                          background: !useInstallments ? '#eff6ff' : '#ffffff',
                          color: '#0f172a',
                          cursor: 'pointer',
                          textAlign: 'left',
                          width: '100%'
                        }}
                      >
                        <span
                          style={{
                            width: 16,
                            height: 16,
                            minWidth: 16,
                            borderRadius: '50%',
                            border: !useInstallments ? '5px solid #2563eb' : '2px solid #94a3b8',
                            background: '#fff',
                            boxSizing: 'border-box'
                          }}
                        />
                        <div style={{ lineHeight: 1.25 }}>
                          <div style={{ fontSize: 13, fontWeight: 700 }}>Pago Total</div>
                          <div style={{ fontSize: 12, color: '#475569' }}>${formatPrice(previewTotalPesos)} COP</div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setUseInstallments(true)
                          if (!abonoAmountPesos && minInitialAbonoPesos > 0) {
                            setAbonoAmountPesos(String(minInitialAbonoPesos))
                          }
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '10px 12px',
                          borderRadius: 10,
                          border: useInstallments ? '2px solid #2563eb' : '1px solid #cbd5e1',
                          background: useInstallments ? '#eff6ff' : '#ffffff',
                          color: '#0f172a',
                          cursor: 'pointer',
                          textAlign: 'left',
                          width: '100%'
                        }}
                      >
                        <span
                          style={{
                            width: 16,
                            height: 16,
                            minWidth: 16,
                            borderRadius: '50%',
                            border: useInstallments ? '5px solid #2563eb' : '2px solid #94a3b8',
                            background: '#fff',
                            boxSizing: 'border-box'
                          }}
                        />
                        <div style={{ lineHeight: 1.25 }}>
                          <div style={{ fontSize: 13, fontWeight: 700 }}>Pagar por Abonos</div>
                          <div style={{ fontSize: 12, color: '#475569' }}>Cuotas flexibles</div>
                        </div>
                      </button>
                    </div>

                    {useInstallments && (
                      <div style={{ background: '#fff', padding: 12, borderRadius: 12, border: '1px solid #cbd5e1' }}>
                        <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>
                          ¿Cuánto deseas abonar hoy? (COP)
                        </label>
                        <input
                          type="number"
                          min={minInitialAbonoPesos > 0 ? minInitialAbonoPesos : 1}
                          max={previewTotalPesos}
                          value={abonoAmountPesos}
                          onChange={e => {
                            setAbonoAmountPesos(e.target.value)
                            if (errors.abono) setErrors(prev => ({ ...prev, abono: null }))
                          }}
                          placeholder={minInitialAbonoPesos > 0 ? `Mínimo $${formatPrice(minInitialAbonoPesos)}` : 'Ingresa el valor a abonar'}
                          style={{ width: '100%', maxWidth: 260, padding: '8px 10px', borderRadius: 8, border: errors.abono ? '2px solid #ef4444' : '1px solid #cbd5e1' }}
                        />
                        {errors.abono && (
                          <div style={{ color: '#ef4444', fontSize: 12, marginTop: 4 }}>{errors.abono}</div>
                        )}
                        <div style={{ marginTop: 8, fontSize: 13, color: '#334155' }}>
                          {minInitialAbonoPesos > 0 && (
                            <div>Abono mínimo inicial: <strong>${formatPrice(minInitialAbonoPesos)}</strong></div>
                          )}
                          <div>
                            Saldo pendiente tras este abono:{' '}
                            <strong>${formatPrice(Math.max(0, previewTotalPesos - Number(abonoAmountPesos || 0)))}</strong>
                          </div>
                        </div>
                        <div style={{ marginTop: 6, fontSize: 12, color: '#64748b' }}>
                          Al ser un pago parcial, recibirás un recibo de abono y quedarás con el saldo pendiente. Los boletos con QR se generarán únicamente cuando completes el 100% del pago.
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {!orderResult && paymentMode !== 'receipt' && ticketTypes.length > 0 && (
              <div style={{ display: 'flex', gap: 10, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                {canUseManualConfirm && (
                  <button
                    onClick={handleBuy}
                    style={{
                      background: 'transparent',
                      border: '1px solid #9CA3AF',
                      padding: '8px 12px',
                      borderRadius: 10,
                      cursor: 'pointer'
                    }}
                  >
                    Confirmar compra
                  </button>
                )}

                {canUseWompi && (
                  <button
                    onClick={handlePayWithWompi}
                    style={{
                      background: 'transparent',
                      border: '1px solid #9CA3AF',
                      padding: '8px 12px',
                      borderRadius: 10,
                      cursor: 'pointer'
                    }}
                  >
                    Pagar con Wompi
                  </button>
                )}

                {!!paymentConfig.enable_receipt && (
                <button
                  onClick={() => {
                    setError(null)
                    setErrors({})

                    const customerOk = validateForm()
                    if (!customerOk) return

                    setPaymentMode('receipt')
                  }}
                  style={{
                    background: 'transparent',
                    border: '1px solid #9CA3AF',
                    padding: '8px 12px',
                    borderRadius: 10,
                    cursor: 'pointer'
                  }}
                >
                  Pago con transferencia
                </button>
              )}
              {/*
                {!canUseManualConfirm && paymentConfig.enable_manual && (
                  <div style={{ fontSize: 12, color: '#6b7280' }}>
                    El pago manual está habilitado, pero tu usuario no tiene permiso para confirmar compras manuales.
                  </div>
                )}
              */}    
              </div>
            )}
      </div>
        </>
      )}

      {paymentMode === 'receipt' && (
        <div
          className="app-card"
          style={{
            marginTop: 20,
            padding: 20,
            border: '1px solid #E5E7EB',
            borderRadius: 16
          }}
        >
          <h3 style={{ marginTop: 0 }}>Pago con transferencia</h3>

          <div style={{ marginBottom: 14, color: '#374151' }}>
            <strong>Instrucciones:</strong>
            <div style={{ marginTop: 6 }}>
              {paymentConfig.note || 'Sigue las instrucciones del organizador y sube tu comprobante.'}
            </div>
          </div>

          <div style={{ marginBottom: 20, color: '#374151' }}>
            <strong>Cuentas bancarias para transferencia:</strong>
            <div style={{ display: 'grid', gap: 10, marginTop: 8 }}>
              <div style={{ padding: '12px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 }}>
                  Cuenta 1 
                </div>
                <div style={{ fontSize: 15, fontWeight: 700, color: '#0f172a' }}>
                  {paymentConfig.bank_account || 'No configurada'}
                </div>
              </div>

              {paymentConfig.bank_account_2 && (
                <div style={{ padding: '12px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 2 }}>
                    Cuenta 2
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: '#0f172a' }}>
                    {paymentConfig.bank_account_2}
                  </div>
                </div>
              )}
            </div>
          </div>
          <div style={{ marginBottom: 20, color: '#374151' }}>
            <strong>Datos del comprador:</strong>
            <div style={{ marginTop: 6 }}>Nombre: {customer.name || '—'}</div>
            <div style={{ marginTop: 4 }}>Email: {customer.email || '—'}</div>
            <div style={{ marginTop: 4 }}>Teléfono: {customer.phone || '—'}</div>
            <div style={{ marginTop: 4 }}>Cédula: {customer.cc || '—'}</div>
          </div>

          <div
            style={{
              marginBottom: 20,
              padding: '14px 16px',
              borderRadius: 14,
              background: '#f8fafc',
              border: '1px solid #e5e7eb',
              color: '#111827'
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.04em', color: '#6b7280', textTransform: 'uppercase' }}>
              Total a pagar
            </div>
            <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span>Subtotal</span>
                <strong>${formatPrice(selectedTotalPesos)}</strong>
              </div>
              {previewDiscountPesos > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, color: '#027a48' }}>
                  <span>Descuento promocional</span>
                  <strong>-${formatPrice(previewDiscountPesos)}</strong>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, paddingTop: 8, borderTop: '1px solid #e5e7eb' }}>
                <span>Total base</span>
                <strong>${formatPrice(previewTotalPesos)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 22 }}>
                <span>{canUseInstallments && useInstallments ? 'Valor del abono a transferir' : 'Total aproximado a transferir'}</span>
                <strong>${formatPrice(canUseInstallments && useInstallments ? Number(abonoAmountPesos || 0) : previewApproxTotalPesos)}</strong>
              </div>
              {canUseInstallments && useInstallments && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14, color: '#b45309' }}>
                  <span>Saldo pendiente tras aprobación</span>
                  <strong>${formatPrice(Math.max(0, previewTotalPesos - Number(abonoAmountPesos || 0)))}</strong>
                </div>
              )}
            </div>
            <div style={{ marginTop: 8, fontSize: 12, color: '#6b7280' }}>
              Usa este valor como referencia al hacer la transferencia.
            </div>
          </div>

          <div style={{ maxWidth: '420px', marginBottom: '15px' }}>
            
            <div style={{ marginBottom: '8px' }}>
              <label>Comprobante</label>
              <input
                type="file"
                accept="image/*,.pdf"
                onChange={e => {
                  setReceiptFile(e.target.files?.[0] || null)
                  if (errors.receipt_file) setErrors({ ...errors, receipt_file: null })
                }}
                style={{ width: '100%', padding: '8px' }}
              />
              {errors.receipt_file && <span style={{ color: 'red', fontSize: '12px' }}>{errors.receipt_file}</span>}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              onClick={handleCreateReceiptOrder}
              disabled={creatingReceiptOrder || uploadingReceipt}
              style={{
                background: 'transparent',
                border: '1px solid #9CA3AF',
                padding: '8px 12px',
                borderRadius: 10,
                cursor: 'pointer'
              }}
            >
              {creatingReceiptOrder || uploadingReceipt
                ? 'Procesando...'
                : 'Confirmar reserva'}
            </button>

            <button
              onClick={cancelReceiptFlow}
              type="button"
              style={{
                background: 'transparent',
                border: '1px solid #9CA3AF',
                padding: '8px 12px',
                borderRadius: 10,
                cursor: 'pointer'
              }}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {paymentMode === 'manual' && !orderResult && (
        <div
          className="app-card"
          style={{
            marginTop: 20,
            padding: 20,
            border: '1px solid #E5E7EB',
            borderRadius: 16
          }}
        >
          <h3 style={{ marginTop: 0 }}>Confirmando compra</h3>

          <div style={{ marginBottom: 20, color: '#374151' }}>
            <strong>Datos del comprador:</strong>
            <div style={{ marginTop: 6 }}>Nombre: {customer.name || '—'}</div>
            <div style={{ marginTop: 4 }}>Email: {customer.email || '—'}</div>
            <div style={{ marginTop: 4 }}>Teléfono: {customer.phone || '—'}</div>
            <div style={{ marginTop: 4 }}>Cédula: {customer.cc || '—'}</div>
          </div>

          <div style={{ color: '#6B7280', fontSize: 14 }}>
            Procesando la orden...
          </div>
        </div>
      )}

      {orderResult && (() => {
        const orderObj = orderResult.order || orderResult
        const ticketsArr = Array.isArray(orderResult.tickets) ? orderResult.tickets : []
        const isInstallmentReceipt = Boolean(
          orderResult.isPartialInstallment ||
          (orderObj?.is_installment_payment &&
            Number(orderObj?.remaining_balance_cents || 0) > 0 &&
            ticketsArr.length === 0)
        )

        if (isInstallmentReceipt) {
          const totalCop = Number(orderObj?.total_pesos || Math.round(Number(orderObj?.total_cents || 0) / 100))
          const paidCop = Math.round(Number(orderResult.abonoCents ?? orderObj?.total_paid_cents ?? orderObj?.payment_amount_cents ?? 0) / 100)
          const remainingCop = Math.round(Number(orderResult.remainingBalanceCents ?? orderObj?.remaining_balance_cents ?? 0) / 100)

          return (
            <div style={{ marginTop: '20px' }}>
              <div
                style={{
                  background: '#fffbeb',
                  border: '1px solid #fcd34d',
                  borderRadius: '16px',
                  padding: '22px'
                }}
              >
                <h3 style={{ margin: '0 0 8px 0', fontSize: '20px', color: '#92400e' }}>
                  🧾 Recibo de Abono Registrado
                </h3>
                <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: '#78350f' }}>
                  Orden <strong>#{orderObj?.id}</strong> — Tu abono inicial fue confirmado y descontado del saldo total.
                </p>

                <div
                  style={{
                    background: '#ffffff',
                    border: '1px solid #fde68a',
                    borderRadius: '12px',
                    padding: '16px',
                    display: 'grid',
                    gap: '8px',
                    fontSize: '14px',
                    color: '#1f2937',
                    marginBottom: '16px'
                  }}
                >
                  <div><strong>Comprador:</strong> {orderObj?.buyer_name || customer.name || '—'}</div>
                  <div><strong>Correo:</strong> {orderObj?.buyer_email || customer.email || '—'}</div>
                  <div><strong>Teléfono:</strong> {orderObj?.buyer_phone || customer.phone || '—'}</div>
                  <hr style={{ border: 'none', borderTop: '1px solid #f3f4f6', margin: '4px 0' }} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <span>Total de la compra:</span>
                    <strong>${formatPrice(totalCop)} COP</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, color: '#15803d' }}>
                    <span>Abono inicial confirmado:</span>
                    <strong>${formatPrice(paidCop)} COP</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, color: '#b45309', fontSize: '16px' }}>
                    <span>Saldo pendiente:</span>
                    <strong>${formatPrice(remainingCop)} COP</strong>
                  </div>
                </div>

                <div style={{ fontSize: '13px', color: '#78350f', lineHeight: 1.5, marginBottom: '16px' }}>
                  Al ser un pago parcial, <strong>no se generaron boletos con QR todavía</strong>. Se envió el recibo de abono al correo y WhatsApp del comprador.
                  Los boletos con QR se generarán automáticamente cuando se complete el 100% del pago (desde <strong>Mis Tickets</strong> o en <strong>Taquilla</strong>).
                </div>

                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setOrderResult(null)
                    setPaymentMode(null)
                    setQuantities({})
                    setUseInstallments(false)
                    setAbonoAmountPesos('')
                  }}
                >
                  Registrar otra compra
                </button>
              </div>
            </div>
          )
        }

        return (
        <div style={{ marginTop: '20px' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '20px',
              flexWrap: 'wrap',
              gap: '12px',
              background: '#f8fafc',
              padding: '16px 20px',
              borderRadius: '16px',
              border: '1px solid #e2e8f0'
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: '18px', color: '#0f172a' }}>🎉 Tickets generados con éxito</h3>
              <p style={{ margin: '4px 0 0 0', color: '#64748b', fontSize: '14px' }}>
                Orden #{orderResult.order?.id || orderResult.id} – {orderResult.tickets?.length || 0} ticket(s) – Total:{' '}
                ${new Intl.NumberFormat('es-ES').format(orderResult.order?.total_pesos || 0)}
              </p>
            </div>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                className="btn-primary"
                onClick={openOrderEmailDrawer}
                style={{ fontSize: '13px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                ✉️ Enviar Todo por Correo
              </button>

              <button
                className="btn-primary"
                onClick={openOrderWhatsappDrawer}
                style={{
                  fontSize: '13px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: 'linear-gradient(135deg, #25D366, #128C7E)',
                  color: '#ffffff',
                  border: 'none'
                }}
              >
                💬 Enviar Todo por WhatsApp
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '20px' }}>
            {orderResult?.tickets?.map((t) => (
              <div key={t.id} className="app-card" style={{ border: '1px solid #e2e8f0', padding: '20px', borderRadius: '18px', background: '#fff' }}>
                <div style={{ marginBottom: '10px' }}>
                  <strong>Tipo: </strong>
                  <span style={{ fontWeight: 'bold', color: '#2563eb' }}>
                    {ticketTypes?.find(tipo => tipo.id === t.ticket_type_id)?.name || `Tipo #${t.ticket_type_id}`}
                  </span>
                </div>

                <div><strong>Ticket ID:</strong> #{t.id}</div>
                <div><strong>Código único (tid):</strong> {t.unique_code}</div>
                <div><strong>Titular:</strong> {t.holder_name || customer.name || '—'}</div>
                <div><strong>Email:</strong> {t.holder_email || customer.email || '—'}</div>
                <div><strong>Teléfono:</strong> {customer.phone || '—'}</div>
                <div style={{ fontSize: 12, color: 'var(--text-soft)', marginTop: 6 }}>
                  Este ticket permite {Number(t.allowed_entries || 1)} ingreso(s)
                </div>

                <div style={{ marginTop: '14px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <strong>QR:</strong>
                  <div
                    style={{
                      marginTop: '10px',
                      width: '150px',
                      height: '150px',
                      background: '#fff',
                      borderRadius: '16px',
                      padding: '10px',
                      position: 'relative',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 8px 18px rgba(0,0,0,0.10)'
                    }}
                  >
                    <QRCode
                      value={t.qr_payload || t.unique_code}
                      size={130}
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
                        width: '28px',
                        height: '28px',
                        background: '#fff',
                        borderRadius: '8px',
                        padding: '4px',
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
                </div>

                <div style={{ marginTop: '18px', display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
                  <button className="btn-primary" onClick={() => sharePrettyTicketImage(t)} style={{ fontSize: '12px', padding: '8px 12px' }}>
                    📥 Descargar
                  </button>
                  <button className="btn-primary" onClick={() => openEmailDrawer(t)} style={{ fontSize: '12px', padding: '8px 12px' }}>
                    ✉️ Enviar por Correo
                  </button>
                  <button
                    className="btn-primary"
                    onClick={() => openWhatsappDrawer(t)}
                    style={{
                      fontSize: '12px',
                      padding: '8px 12px',
                      background: 'linear-gradient(135deg, #25D366, #128C7E)',
                      color: '#ffffff',
                      border: 'none'
                    }}
                  >
                    💬 Enviar por WhatsApp
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
        )
      })()}

      {/* Drawer Correo Ticket Individual */}
      {emailDrawerOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,.35)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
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
                onClick={() => !sendingEmail && setEmailDrawerOpen(false)}
                style={{ padding: '6px 10px', cursor: 'pointer' }}
              >
                X
              </button>
            </div>

            <div style={{ marginTop: 12, fontSize: 13, color: '#6b7380' }}>
              Ticket #{selectedTicket?.id} • {eventData?.name}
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
            </div>

            <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
              <button
                className="btn-primary"
                disabled={sendingEmail}
                onClick={sendTicketByEmail}
                style={{ flex: 1, opacity: sendingEmail ? 0.7 : 1 }}
              >
                {sendingEmail ? 'Enviando…' : 'Enviar ahora'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Drawer WhatsApp Ticket Individual */}
      {whatsappDrawerOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,.35)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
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
              Ticket #{selectedTicket?.id} • {eventData?.name}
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
                Incluye el código de país sin el signo + (ej: 57 para Colombia).
              </div>
            </div>

            <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
              <button
                className="btn-primary"
                disabled={sendingWhatsapp}
                onClick={sendTicketByWhatsapp}
                style={{ flex: 1, opacity: sendingWhatsapp ? 0.7 : 1, background: 'linear-gradient(135deg, #25D366, #128C7E)', border: 'none' }}
              >
                {sendingWhatsapp ? 'Enviando…' : 'Enviar ahora'}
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

      {/* Drawer Correo Orden Completa */}
      {orderDrawerOpen && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
          display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
        }}>
          <div className="app-card" style={{ width: '90%', maxWidth: '400px', padding: '24px' }}>
            <h3>Enviar todos los tickets por correo</h3>
            <p style={{ fontSize: '14px', color: '#666' }}>
              Se enviará un solo correo con todos los PDFs de la orden.
            </p>

            <div style={{ margin: '20px 0' }}>
              <label style={{ fontSize: '12px', fontWeight: 'bold' }}>Correo de destino:</label>
              <input
                type="email"
                value={orderEmailTo}
                onChange={(e) => setOrderEmailTo(e.target.value)}
                style={{ width: '100%', padding: '10px', marginTop: '5px', borderRadius: '8px', border: '1px solid #ddd' }}
              />
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                className="btn-primary"
                onClick={() => setOrderDrawerOpen(false)}
                style={{ flex: 1 }}
              >
                Cancelar
              </button>
              <button
                className="btn-primary"
                disabled={isSendingBulk}
                onClick={async () => {
                  setIsSendingBulk(true)
                  try {
                    const idReal = orderResult?.order?.id || orderResult?.id
                    await api.post(`/api/orders/${idReal}/resend-email`, { toEmail: orderEmailTo })
                    alert("✅ Todos los tickets han sido enviados por correo.")
                    setOrderDrawerOpen(false)
                  } catch (err) {
                    alert("❌ Error al enviar el paquete de tickets por correo.")
                  } finally {
                    setIsSendingBulk(false)
                  }
                }}
                style={{ flex: 2 }}
              >
                {isSendingBulk ? 'Enviando...' : 'Confirmar y Enviar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Drawer WhatsApp Orden Completa */}
      {orderWhatsappDrawerOpen && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
          display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000
        }}>
          <div className="app-card" style={{ width: '90%', maxWidth: '400px', padding: '24px' }}>
            <h3>Enviar todos los tickets por WhatsApp</h3>
            <p style={{ fontSize: '14px', color: '#666' }}>
              Se enviarán los tickets de la orden directamente por servicio de WhatsApp al teléfono indicado.
            </p>

            <div style={{ margin: '20px 0' }}>
              <label style={{ fontSize: '12px', fontWeight: 'bold' }}>Número de WhatsApp de destino:</label>
              <input
                type="text"
                value={orderWhatsappPhone}
                onChange={(e) => setOrderWhatsappPhone(e.target.value)}
                placeholder="573007811699"
                style={{ width: '100%', padding: '10px', marginTop: '5px', borderRadius: '8px', border: '1px solid #ddd' }}
              />
              <div style={{ marginTop: 6, fontSize: 12, color: '#9ca3af' }}>
                Incluye el código de país sin el signo + (ej: 57 para Colombia).
              </div>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                className="btn-primary"
                onClick={() => setOrderWhatsappDrawerOpen(false)}
                style={{ flex: 1, background: '#111827' }}
              >
                Cancelar
              </button>
              <button
                className="btn-primary"
                disabled={isSendingBulkWhatsapp}
                onClick={sendOrderTicketsByWhatsapp}
                style={{ flex: 2, background: 'linear-gradient(135deg, #25D366, #128C7E)', border: 'none' }}
              >
                {isSendingBulkWhatsapp ? 'Enviando...' : 'Confirmar y Enviar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
