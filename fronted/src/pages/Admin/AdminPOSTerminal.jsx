import React, { useState, useEffect, useRef } from 'react'
import { useParams, useSearchParams, useNavigate } from 'react-router-dom'
import api from '../../api'

function formatMoney(cents) {
  const n = Math.round((Number(cents) || 0) / 100)
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(n)
}

function formatCop(val) {
  const n = Number(val) || 0
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(n)
}

function generateUuidV4() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export default function AdminPOSTerminal() {
  const { id: eventId } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()

  // Detección de pantalla móvil
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 900)
  const [mobileTab, setMobileTab] = useState('catalog') // 'catalog' | 'cart'

  // Parámetros de caja
  const regIdParam = searchParams.get('regId')
  const [selectedRegId, setSelectedRegId] = useState(regIdParam || '')
  const [registers, setRegisters] = useState([])
  const [currentRegister, setCurrentRegister] = useState(null)

  // Catálogo y listas de precios
  const [products, setProducts] = useState([])
  const [priceLists, setPriceLists] = useState([])
  const [selectedListId, setSelectedListId] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  // Carrito de compras
  const [cart, setCart] = useState([])

  // Meseros
  const [waiters, setWaiters] = useState([])
  const [requireWaiterOnSale, setRequireWaiterOnSale] = useState(false)
  const [selectedWaiterId, setSelectedWaiterId] = useState('')
  const [allowNegativeStock, setAllowNegativeStock] = useState(false)

  // Método de pago y cobro
  const [paymentMethod, setPaymentMethod] = useState('EFECTIVO') // 'EFECTIVO' | 'RFID_CASHLESS' | 'TARJETA' | 'TRANSFERENCIA' | 'MIXTO'
  const [splitPayments, setSplitPayments] = useState([
    { method: 'EFECTIVO', amount: '' },
    { method: 'TRANSFERENCIA', amount: '' }
  ])
  const [activeSplitIdx, setActiveSplitIdx] = useState(0)
  const [cashReceived, setCashReceived] = useState('')
  const [rfidUid, setRfidUid] = useState('')
  const [rfidBalance, setRfidBalance] = useState(null)
  const [checkingRfid, setCheckingRfid] = useState(false)

  // Estado operativo
  const [isOnline, setIsOnline] = useState(navigator.onLine)
  const [offlineQueue, setOfflineQueue] = useState([])
  const [syncingOffline, setSyncingOffline] = useState(false)
  const syncingOfflineRef = useRef(false)
  const [processingSale, setProcessingSale] = useState(false)
  const [saleSuccessModal, setSaleSuccessModal] = useState(null)

  // Vigencia de sesión y Cierres Preventivos
  const [tokenMinutesLeft, setTokenMinutesLeft] = useState(240)
  const [showPreventiveModal, setShowPreventiveModal] = useState(false)
  const [closingCashReported, setClosingCashReported] = useState('')
  const [closingNotes, setClosingNotes] = useState('')
  const [preventiveSummary, setPreventiveSummary] = useState(null)
  const [closingBusy, setClosingBusy] = useState(false)

  // Buffer para captura de lector de código de barras USB
  const barcodeBufferRef = useRef('')
  const lastKeyTimeRef = useRef(0)
  const searchInputRef = useRef(null)

  // Totales
  const totalCents = cart.reduce((acc, item) => acc + (item.effective_price_cents * item.quantity), 0)
  const totalCop = Math.round(totalCents / 100)
  const totalItemsCount = cart.reduce((acc, item) => acc + item.quantity, 0)
  const cashNum = Number(cashReceived) || 0
  const changeCop = Math.max(0, cashNum - totalCop)
  const isRegisterOpen = Boolean(currentRegister && currentRegister.is_open)
  const splitAssignedCop = splitPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0)
  const splitRemainingCop = totalCop - splitAssignedCop
  const splitRfidAmountCop = splitPayments
    .filter(p => p.method === 'RFID_CASHLESS')
    .reduce((acc, p) => acc + (Number(p.amount) || 0), 0)

  // Listener para redimensionamiento de ventana
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 900)
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // Cargar colas offline desde localStorage y sincronizar si hay conexión
  useEffect(() => {
    try {
      const stored = localStorage.getItem(`pos_offline_queue_${eventId}`)
      const parsed = stored ? JSON.parse(stored) : []
      if (Array.isArray(parsed)) {
        setOfflineQueue(parsed)
        if (parsed.length > 0 && navigator.onLine) {
          syncOfflineQueue(false)
        }
      }
    } catch (_) { }
  }, [eventId])

  // Escuchar estado de red
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true)
      syncOfflineQueue(false)
    }
    const handleOffline = () => setIsOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [eventId])

  // Heartbeat y vigencia de sesión cada 2 minutos (y al volver de segundo plano)
  useEffect(() => {
    const checkHeartbeat = async () => {
      if (!navigator.onLine) return
      try {
        const res = await api.post('/api/pos/session/heartbeat')
        if (res.data?.ok) {
          localStorage.setItem('lastActivity', String(Date.now()))
          setTokenMinutesLeft(res.data.remainingMinutes)
          if (res.data.refreshedToken) {
            localStorage.setItem('token', res.data.refreshedToken)
          }
          syncOfflineQueue(false)
        }
      } catch (err) {
        if (navigator.onLine && err.response?.data?.error === 'TOKEN_EXPIRED') {
          alert('Tu sesión ha expirado por inactividad. Por favor ingresa nuevamente.')
          navigate('/login')
        }
      }
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        checkHeartbeat()
      }
    }

    checkHeartbeat()
    const timer = setInterval(checkHeartbeat, 120000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [navigate])

  // Cargar Cajas y Catálogo (con stock de la bodega asociada a la caja activa)
  const loadTerminalData = async () => {
    try {
      let activeReg = null
      const regRes = await api.get(`/api/pos/cash-registers/${eventId}`)
      if (regRes.data?.ok) {
        const list = regRes.data.cashRegisters || []
        setRegisters(list)
        if (!selectedRegId && list.length > 0) {
          const authRegs = list.filter(r => r.is_authorized !== false)
          activeReg = authRegs.find(r => r.is_open) || authRegs[0] || list[0]
          setSelectedRegId(String(activeReg.id))
        } else if (selectedRegId) {
          activeReg = list.find(r => String(r.id) === String(selectedRegId)) || null
        }
      }

      const whParam = activeReg?.warehouse_id ? `&warehouseId=${activeReg.warehouse_id}` : ''
      const prodRes = await api.get(`/api/pos/products/${eventId}?listId=${selectedListId}${whParam}`)
      if (prodRes.data?.ok) {
        setProducts(prodRes.data.products || [])
        setPriceLists(prodRes.data.priceLists || [])
        if (prodRes.data.allowNegativeStock !== undefined) {
          setAllowNegativeStock(Boolean(prodRes.data.allowNegativeStock))
        }
      }

      try {
        const wRes = await api.get(`/api/pos/waiters/${eventId}`)
        if (wRes.data?.ok) {
          const activeWaiters = (wRes.data.waiters || []).filter(w => w.is_active !== false)
          setWaiters(activeWaiters)
          setRequireWaiterOnSale(Boolean(wRes.data.requireWaiterOnSale))
        }
      } catch (wErr) {
        console.warn('No se pudieron cargar los meseros:', wErr.message)
      }
    } catch (err) {
      console.error(err)
    }
  }

  useEffect(() => {
    loadTerminalData()
  }, [eventId, selectedListId, selectedRegId])

  useEffect(() => {
    if (selectedRegId && registers.length) {
      const r = registers.find(x => String(x.id) === String(selectedRegId))
      setCurrentRegister(r || null)
    }
  }, [selectedRegId, registers])

  // Detección global de escáner USB HID
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      const activeEl = document.activeElement
      const isInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
      if (isInput && activeEl !== searchInputRef.current) return

      const now = Date.now()
      if (now - lastKeyTimeRef.current > 150) {
        barcodeBufferRef.current = ''
      }
      lastKeyTimeRef.current = now

      if (e.key === 'Enter') {
        const scannedCode = barcodeBufferRef.current.trim()
        barcodeBufferRef.current = ''
        if (scannedCode.length >= 3) {
          e.preventDefault()
          handleBarcodeScanned(scannedCode)
        }
      } else if (e.key.length === 1) {
        barcodeBufferRef.current += e.key
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [products])

  const handleBarcodeScanned = (code) => {
    const found = products.find(p => p.barcode && p.barcode.toLowerCase() === code.toLowerCase())
    if (found) {
      addToCart(found)
      playBeep()
    } else {
      alert(`⚠️ Código no registrado: ${code}`)
    }
  }

  const playBeep = () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)()
      const osc = ctx.createOscillator()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(880, ctx.currentTime)
      osc.connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.08)
    } catch (_) { }
  }

  // Manejo del Carrito
  const addToCart = (prod) => {
    if (!allowNegativeStock && !prod.is_recipe) {
      const available = Number(prod.stock_current ?? 0)
      const currentQty = cart.find(item => item.id === prod.id)?.quantity || 0
      if (currentQty + 1 > available) {
        alert(`Stock insuficiente para "${prod.name}". Disponible: ${available} und.`)
        return
      }
    }
    setCart(prev => {
      const idx = prev.findIndex(item => item.id === prod.id)
      if (idx >= 0) {
        const next = [...prev]
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 }
        return next
      } else {
        return [...prev, { ...prod, quantity: 1 }]
      }
    })
  }

  const updateQuantity = (prodId, delta) => {
    if (delta > 0 && !allowNegativeStock) {
      const liveProd = products.find(p => p.id === prodId)
      const itemInCart = cart.find(i => i.id === prodId)
      const refProd = liveProd || itemInCart
      if (refProd && !refProd.is_recipe) {
        const available = Number(refProd.stock_current ?? 0)
        const nextQty = (itemInCart?.quantity || 0) + delta
        if (nextQty > available) {
          alert(`Stock insuficiente para "${refProd.name}". Disponible: ${available} und.`)
          return
        }
      }
    }
    setCart(prev => {
      return prev.map(item => {
        if (item.id === prodId) {
          const q = item.quantity + delta
          return q > 0 ? { ...item, quantity: q } : null
        }
        return item
      }).filter(Boolean)
    })
  }

  const clearCart = () => {
    setCart([])
    setCashReceived('')
    setRfidUid('')
    setRfidBalance(null)
    setSplitPayments([
      { method: 'EFECTIVO', amount: '' },
      { method: 'TRANSFERENCIA', amount: '' }
    ])
    setActiveSplitIdx(0)
    setSelectedWaiterId('')
  }

  // Consultar saldo RFID
  const checkRfidWallet = async () => {
    if (!rfidUid.trim()) return
    setCheckingRfid(true)
    try {
      const res = await api.get(`/api/pos/rfid/${encodeURIComponent(rfidUid.trim())}?eventId=${eventId}`)
      if (res.data?.ok) {
        setRfidBalance(res.data.wallet.balanceCop)
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Pulsera no encontrada o no vinculada.')
      setRfidBalance(null)
    } finally {
      setCheckingRfid(false)
    }
  }

  // Procesar Venta
  const handleProcessSale = async () => {
    if (cart.length === 0) return
    if (!currentRegister || !currentRegister.is_open) {
      alert('La caja seleccionada está cerrada. Debes abrirla antes de registrar ventas.')
      return
    }
    if (requireWaiterOnSale && !selectedWaiterId) {
      alert('Debes seleccionar un mesero para registrar esta venta.')
      return
    }
    if (!allowNegativeStock) {
      for (const item of cart) {
        const liveProd = products.find(p => p.id === item.id) || item
        if (!liveProd.is_recipe) {
          const available = Number(liveProd.stock_current ?? 0)
          if (item.quantity > available) {
            alert(`Stock insuficiente para "${liveProd.name}". Disponible: ${available} und, en comanda: ${item.quantity} und.`)
            return
          }
        }
      }
    }

    let paymentsPayload = [{ method: paymentMethod, amountCop: totalCop }]
    let rfidToSend = null

    if (paymentMethod === 'MIXTO') {
      const activeRows = splitPayments
        .map(p => ({ method: p.method, amountCop: Number(p.amount) || 0 }))
        .filter(p => p.amountCop > 0)

      if (activeRows.length === 0) {
        alert('Ingresa el monto en al menos una forma de pago.')
        return
      }

      const sumCop = activeRows.reduce((acc, p) => acc + p.amountCop, 0)
      if (sumCop !== totalCop) {
        alert(`La suma de las formas de pago (${formatCop(sumCop)}) debe ser igual al total (${formatCop(totalCop)}).`)
        return
      }

      const hasRfid = activeRows.some(p => p.method === 'RFID_CASHLESS')
      if (hasRfid && !rfidUid.trim()) {
        alert('Por favor acerque o digite la pulsera RFID para la porción Cashless.')
        return
      }

      paymentsPayload = activeRows
      rfidToSend = hasRfid ? rfidUid.trim() : null
    } else {
      if (paymentMethod === 'EFECTIVO' && cashReceived && cashNum < totalCop) {
        alert('El efectivo recibido es menor al total a cobrar.')
        return
      }
      if (paymentMethod === 'RFID_CASHLESS' && !rfidUid.trim()) {
        alert('Por favor acerque o digite la pulsera RFID.')
        return
      }
      rfidToSend = paymentMethod === 'RFID_CASHLESS' ? rfidUid.trim() : null
    }

    setProcessingSale(true)
    const salePayload = {
      offlineUuid: generateUuidV4(),
      eventId: Number(eventId),
      cashRegisterId: selectedRegId ? Number(selectedRegId) : null,
      waiterId: selectedWaiterId ? Number(selectedWaiterId) : null,
      paymentMethod,
      payments: paymentsPayload,
      totalCop,
      receivedAmountCop: paymentMethod === 'EFECTIVO' ? (cashNum || totalCop) : totalCop,
      items: cart.map(i => ({
        productId: i.id,
        quantity: i.quantity,
        unitPriceCop: Math.round(i.effective_price_cents / 100)
      })),
      rfidUid: rfidToSend
    }

    if (isOnline) {
      try {
        const res = await api.post('/api/pos/sales', salePayload)
        if (res.data?.ok) {
          setSaleSuccessModal({
            totalCop,
            changeCop: paymentMethod === 'EFECTIVO' ? changeCop : 0,
            paymentMethod: res.data?.data?.paymentMethod || paymentMethod,
            offline: false
          })
          clearCart()
          if (isMobile) setMobileTab('catalog')
          loadTerminalData()
          syncOfflineQueue(false)
        }
      } catch (err) {
        if (!err.response || err.response.status >= 500) {
          saveSaleOffline(salePayload)
        } else {
          alert(err.response?.data?.message || 'No se pudo registrar la venta.')
        }
      } finally {
        setProcessingSale(false)
      }
    } else {
      saveSaleOffline(salePayload)
      setProcessingSale(false)
    }
  }

  const saveSaleOffline = (payload) => {
    let existing = []
    try {
      const stored = localStorage.getItem(`pos_offline_queue_${eventId}`)
      const parsed = stored ? JSON.parse(stored) : []
      if (Array.isArray(parsed)) existing = parsed
    } catch (_) { }
    const updatedQueue = [...existing, payload]
    setOfflineQueue(updatedQueue)
    localStorage.setItem(`pos_offline_queue_${eventId}`, JSON.stringify(updatedQueue))
    setSaleSuccessModal({
      totalCop,
      changeCop: paymentMethod === 'EFECTIVO' ? changeCop : 0,
      paymentMethod,
      offline: true
    })
    clearCart()
    if (isMobile) setMobileTab('catalog')
  }

  const syncOfflineQueue = async (manual = false) => {
    let queue = []
    try {
      const stored = localStorage.getItem(`pos_offline_queue_${eventId}`)
      const parsed = stored ? JSON.parse(stored) : []
      if (Array.isArray(parsed)) queue = parsed
    } catch (_) { }

    if (!queue.length || syncingOfflineRef.current) return

    if (!navigator.onLine) {
      if (manual) alert('Sin conexión a internet para sincronizar.')
      return
    }

    syncingOfflineRef.current = true
    setSyncingOffline(true)
    try {
      const res = await api.post('/api/pos/sync', { sales: queue })
      if (res.data?.ok) {
        const { syncedCount = 0, duplicatesCount = 0, errors = [] } = res.data.data || {}
        const failedUuids = new Set(errors.map(e => e.offlineUuid))
        const remaining = queue.filter(s => failedUuids.has(s.offlineUuid))

        setOfflineQueue(remaining)
        if (remaining.length > 0) {
          localStorage.setItem(`pos_offline_queue_${eventId}`, JSON.stringify(remaining))
        } else {
          localStorage.removeItem(`pos_offline_queue_${eventId}`)
        }

        if (syncedCount > 0 || duplicatesCount > 0 || remaining.length < queue.length) {
          loadTerminalData()
        }

        if (manual) {
          if (remaining.length === 0) {
            alert(`✅ Ventas sincronizadas (${syncedCount} nueva(s)${duplicatesCount > 0 ? `, ${duplicatesCount} duplicada(s)` : ''}).`)
          } else {
            const detail = errors.map(e => e.error).join('; ')
            alert(`⚠️ ${syncedCount} sincronizada(s), ${remaining.length} pendiente(s) con error: ${detail}`)
          }
        }
      }
    } catch (err) {
      console.warn('Sync offline retry failed:', err)
      if (manual) {
        alert(err.response?.data?.message || 'No se pudieron sincronizar las ventas pendientes.')
      }
    } finally {
      syncingOfflineRef.current = false
      setSyncingOffline(false)
    }
  }

  // Cierre preventivo / Arqueo
  const handlePreventiveClose = async (isPreventive) => {
    if (!selectedRegId) {
      alert('No hay caja seleccionada.')
      return
    }
    if (String(closingCashReported).trim() === '') {
      alert('Ingresa el efectivo contado en caja (puede ser 0).')
      return
    }
    setClosingBusy(true)
    try {
      const res = await api.post('/api/pos/session/close', {
        cashRegisterId: selectedRegId,
        physicalCashReportedCop: Number(closingCashReported),
        notes: closingNotes,
        isPreventive
      })
      if (res.data?.ok) {
        setPreventiveSummary(res.data.summary)
        if (!isPreventive) {
          loadTerminalData()
          setClosingCashReported('')
          setClosingNotes('')
          alert(`✅ Caja cerrada correctamente (Registro #${res.data.closingId}).`)
        }
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    } finally {
      setClosingBusy(false)
    }
  }

  // Filtrado de productos en UI
  const filteredProducts = products.filter(p => {
    const matchesCat = !selectedCategory || p.category === selectedCategory
    const matchesSearch = !searchQuery ||
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.barcode && p.barcode.includes(searchQuery))
    return matchesCat && matchesSearch
  })

  const categories = Array.from(new Set(products.map(p => p.category || 'General')))

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100dvh',
      width: '100vw',
      maxWidth: '100%',
      background: '#0b1120',
      color: '#f8fafc',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      overflow: 'hidden',
      position: 'relative'
    }}>
      {/* ── CABECERA PRINCIPAL ADAPTATIVA ───────────────────────────── */}
      <header style={{
        background: '#131e36',
        borderBottom: '1px solid #1e293b',
        padding: isMobile ? '8px 12px' : '10px 18px',
        flexShrink: 0
      }}>
        {/* Fila 1: Control de Caja y Conexión */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8
        }}>
          {/* Botón Volver + Nombre de Caja */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
            <button
              onClick={() => {
                const u = JSON.parse(localStorage.getItem('user') || 'null')
                if (u?.role === 'BAR_STAFF') {
                  navigate('/bar-terminal')
                } else {
                  navigate(`/admin/events/${eventId}/pos`)
                }
              }}
              title="Volver al Panel"
              style={{
                background: '#1e293b',
                color: '#94a3b8',
                border: '1px solid #334155',
                padding: '6px 10px',
                borderRadius: 8,
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                flexShrink: 0
              }}
            >
              ← Salir
            </button>

            {/* Selector de Caja Registradora */}
            <div style={{ flex: 1, minWidth: 0 }}>
              <select
                value={selectedRegId}
                onChange={e => setSelectedRegId(e.target.value)}
                style={{
                  width: '100%',
                  maxWidth: isMobile ? 180 : 260,
                  background: '#0b1120',
                  color: '#f8fafc',
                  border: '1px solid #334155',
                  borderRadius: 8,
                  padding: '5px 8px',
                  fontSize: 13,
                  fontWeight: 600,
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden'
                }}
              >
                {registers.length === 0 ? (
                  <option value="">Sin Cajas Creadas</option>
                ) : (
                  registers.map(r => (
                    <option key={r.id} value={r.id} disabled={r.is_authorized === false}>
                      {r.name} {r.is_authorized === false ? '🔒 (No autorizado)' : r.is_open ? '🟢' : '🔴'}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {/* Estado de Red & Botón de Arqueo */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => syncOfflineQueue(true)}
              disabled={syncingOffline || offlineQueue.length === 0}
              title={
                offlineQueue.length > 0
                  ? 'Toca para sincronizar las ventas pendientes'
                  : isOnline
                    ? 'Conexión activa con el servidor'
                    : 'Modo Offline: Las ventas se guardan en el celular'
              }
              style={{
                padding: '4px 8px',
                borderRadius: 12,
                border: 'none',
                fontSize: 11,
                fontWeight: 700,
                background: isOnline ? '#064e3b' : '#7f1d1d',
                color: isOnline ? '#34d399' : '#fca5a5',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                cursor: offlineQueue.length > 0 && !syncingOffline ? 'pointer' : 'default'
              }}
            >
              <span>{syncingOffline ? '⏳' : isOnline ? '🟢' : '🟠'}</span>
              <span style={{ display: isMobile ? 'none' : 'inline' }}>
                {syncingOffline ? 'Sincronizando...' : isOnline ? 'Online' : 'Offline'}
              </span>
              {offlineQueue.length > 0 && (
                <span style={{ background: '#ef4444', color: '#fff', padding: '1px 5px', borderRadius: 8, fontSize: 10 }}>
                  {offlineQueue.length}
                </span>
              )}
            </button>

            <button
              onClick={() => { setPreventiveSummary(null); setShowPreventiveModal(true); }}
              title="Arqueo / Cierre Preventivo"
              style={{
                background: '#d97706',
                color: '#fff',
                border: 'none',
                padding: '6px 10px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4
              }}
            >
              <span>🔒</span>
              <span style={{ display: isMobile ? 'none' : 'inline' }}>Arqueo</span>
            </button>
          </div>
        </div>

        {/* Fila 2: Selector de Catálogo / Lista de Precios */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          marginTop: 6,
          paddingTop: 6,
          borderTop: '1px solid #1e293b'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', fontWeight: 700, flexShrink: 0 }}>
              🏷️ Tarifa:
            </span>
            <select
              value={selectedListId}
              onChange={e => setSelectedListId(e.target.value)}
              style={{
                flex: 1,
                background: '#0b1120',
                color: '#34d399',
                border: '1px solid #059669',
                borderRadius: 6,
                padding: '4px 8px',
                fontSize: 12,
                fontWeight: 700,
                outline: 'none'
              }}
            >
              <option value="">Tarifa Base Estándar</option>
              {priceLists.map(pl => (
                <option key={pl.id} value={pl.id}>{pl.name}</option>
              ))}
            </select>
            {currentRegister?.warehouse_name && (
              <span
                title="Bodega de donde se descuenta el inventario de esta caja"
                style={{
                  padding: '3px 8px',
                  borderRadius: 6,
                  background: '#1e1b4b',
                  color: '#c7d2fe',
                  border: '1px solid #4338ca',
                  fontSize: 11,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  flexShrink: 0
                }}
              >
                🏭 {currentRegister.warehouse_name}
              </span>
            )}
          </div>

          <div style={{ fontSize: 11, color: '#64748b', flexShrink: 0 }}>
            Turno: <strong style={{ color: '#94a3b8' }}>{tokenMinutesLeft}m</strong>
          </div>
        </div>
      </header>

      {/* ── CUERPO PRINCIPAL DEL POS ─────────────────────────────────── */}
      <div style={{
        display: 'flex',
        flex: 1,
        overflow: 'hidden',
        position: 'relative'
      }}>
        {/* VISTA 1: CATÁLOGO DE PRODUCTOS (Visible en desktop o cuando mobileTab === 'catalog') */}
        <div style={{
          flex: 1,
          display: (!isMobile || mobileTab === 'catalog') ? 'flex' : 'none',
          flexDirection: 'column',
          padding: isMobile ? '10px 10px 70px 10px' : '14px',
          overflow: 'hidden',
          width: '100%'
        }}>
          {/* Barra de Búsqueda y Escáner */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexShrink: 0 }}>
            <div style={{ position: 'relative', flex: 1 }}>
              <input
                ref={searchInputRef}
                type="text"
                placeholder="🔍 Buscar o escanear código..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && searchQuery.trim()) {
                    handleBarcodeScanned(searchQuery.trim())
                    setSearchQuery('')
                  }
                }}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: 10,
                  border: '1px solid #334155',
                  background: '#131e36',
                  color: '#fff',
                  fontSize: 14,
                  boxSizing: 'border-box'
                }}
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  style={{
                    position: 'absolute',
                    right: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'none',
                    border: 'none',
                    color: '#94a3b8',
                    fontSize: 16,
                    cursor: 'pointer'
                  }}
                >
                  ✕
                </button>
              )}
            </div>
          </div>

          {/* Chips de Categorías Horizontales */}
          <div style={{
            display: 'flex',
            gap: 6,
            overflowX: 'auto',
            paddingBottom: 6,
            marginBottom: 8,
            flexShrink: 0,
            WebkitOverflowScrolling: 'touch',
            scrollbarWidth: 'none'
          }}>
            <button
              onClick={() => setSelectedCategory('')}
              style={{
                padding: '6px 12px',
                borderRadius: 16,
                border: 'none',
                background: selectedCategory === '' ? 'var(--accent)' : '#1e293b',
                color: '#fff',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              Todos ({products.length})
            </button>
            {categories.map(cat => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                style={{
                  padding: '6px 12px',
                  borderRadius: 16,
                  border: 'none',
                  background: selectedCategory === cat ? 'var(--accent)' : '#1e293b',
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap'
                }}
              >
                {cat}
              </button>
            ))}
          </div>

          {/* Grid de Productos Táctiles */}
          <div style={{
            flex: 1,
            overflowY: 'auto',
            display: 'grid',
            gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(170px, 1fr))',
            gap: isMobile ? 8 : 12,
            alignContent: 'start',
            paddingBottom: 20
          }}>
            {filteredProducts.length === 0 ? (
              <div style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '40px 10px', color: '#64748b' }}>
                No se encontraron productos con el filtro aplicado.
              </div>
            ) : (
              filteredProducts.map(prod => {
                const inCart = cart.find(x => x.id === prod.id)
                const qtyInCart = inCart ? inCart.quantity : 0
                const isOutOfStock = !allowNegativeStock && !prod.is_recipe && Number(prod.stock_current ?? 0) <= 0

                return (
                  <button
                    key={prod.id}
                    onClick={() => {
                      addToCart(prod)
                      if (!isOutOfStock) playBeep()
                    }}
                    style={{
                      background: qtyInCart > 0 ? '#1e293b' : '#131e36',
                      border: qtyInCart > 0 ? '2px solid #10b981' : isOutOfStock ? '1px solid #7f1d1d' : '1px solid #1e293b',
                      borderRadius: 12,
                      padding: isMobile ? '10px' : '12px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      textAlign: 'left',
                      cursor: isOutOfStock ? 'not-allowed' : 'pointer',
                      position: 'relative',
                      minHeight: isMobile ? 95 : 110,
                      userSelect: 'none',
                      opacity: isOutOfStock ? 0.45 : 1,
                      boxShadow: qtyInCart > 0 ? '0 0 12px rgba(16, 185, 129, 0.25)' : 'none',
                      transition: 'transform 0.08s ease'
                    }}
                    onMouseDown={e => e.currentTarget.style.transform = 'scale(0.96)'}
                    onMouseUp={e => e.currentTarget.style.transform = 'scale(1)'}
                  >
                    {/* Badge de cantidad en carrito */}
                    {qtyInCart > 0 && (
                      <span style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        background: '#10b981',
                        color: '#064e3b',
                        fontWeight: 900,
                        fontSize: 12,
                        width: 22,
                        height: 22,
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 2px 6px rgba(0,0,0,0.3)'
                      }}>
                        {qtyInCart}
                      </span>
                    )}

                    <div>
                      <span style={{ fontSize: 10, color: '#64748b', textTransform: 'uppercase', fontWeight: 600, display: 'block' }}>
                        {prod.category}
                      </span>
                      <strong style={{
                        fontSize: isMobile ? 13 : 14,
                        color: '#f8fafc',
                        lineHeight: 1.25,
                        marginTop: 2,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden'
                      }}>
                        {prod.name}
                      </strong>
                    </div>

                    <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                      <div style={{ fontSize: isMobile ? 14 : 16, fontWeight: 800, color: '#34d399' }}>
                        {formatMoney(prod.effective_price_cents)}
                      </div>
                      {!prod.is_recipe && (
                        isOutOfStock ? (
                          <span style={{ fontSize: 10, fontWeight: 800, color: '#fca5a5', background: '#7f1d1d', padding: '1px 5px', borderRadius: 4 }}>
                            SIN STOCK
                          </span>
                        ) : (
                          <span style={{ fontSize: 10, color: prod.stock_current <= prod.stock_minimum_alert ? '#ef4444' : '#64748b' }}>
                            {prod.stock_current}
                          </span>
                        )
                      )}
                    </div>
                  </button>
                )
              })
            )}
          </div>

          {/* BARRA FLOTANTE INFERIOR DE CARRITO EN MÓVIL */}
          {isMobile && cart.length > 0 && (
            <div style={{
              position: 'fixed',
              bottom: 0,
              left: 0,
              right: 0,
              background: 'linear-gradient(180deg, rgba(11,17,32,0.95) 0%, rgba(19,30,54,1) 100%)',
              borderTop: '2px solid #10b981',
              padding: '10px 14px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              zIndex: 999,
              boxShadow: '0 -8px 24px rgba(0,0,0,0.5)'
            }}>
              <div>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>
                  {totalItemsCount} {totalItemsCount === 1 ? 'producto' : 'productos'} en comanda
                </div>
                <div style={{ fontSize: 20, fontWeight: 900, color: '#34d399' }}>
                  {formatCop(totalCop)}
                </div>
              </div>

              <button
                onClick={() => setMobileTab('cart')}
                style={{
                  background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                  color: '#fff',
                  border: 'none',
                  padding: '12px 20px',
                  borderRadius: 12,
                  fontSize: 15,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  boxShadow: '0 4px 14px rgba(16, 185, 129, 0.4)'
                }}
              >
                <span>VER COMANDA ({totalItemsCount})</span>
                <span>→</span>
              </button>
            </div>
          )}
        </div>

        {/* VISTA 2: COMANDA / PANEL DE COBRO (Visible en desktop o cuando mobileTab === 'cart') */}
        <div style={{
          width: isMobile ? '100%' : 380,
          background: '#131e36',
          borderLeft: isMobile ? 'none' : '1px solid #1e293b',
          display: (!isMobile || mobileTab === 'cart') ? 'flex' : 'none',
          flexDirection: 'column',
          padding: isMobile ? '12px' : '16px',
          height: '100%',
          overflow: 'hidden',
          boxSizing: 'border-box'
        }}>
          {/* Header de Comanda */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 10,
            borderBottom: '1px solid #1e293b',
            paddingBottom: 8,
            flexShrink: 0
          }}>
            {isMobile && (
              <button
                onClick={() => setMobileTab('catalog')}
                style={{
                  background: '#1e293b',
                  color: '#38bdf8',
                  border: '1px solid #334155',
                  padding: '6px 12px',
                  borderRadius: 8,
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4
                }}
              >
                <span>← Agregar Más</span>
              </button>
            )}

            <h3 style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>🛒</span> Comanda ({totalItemsCount})
            </h3>

            {cart.length > 0 && (
              <button
                onClick={clearCart}
                style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}
              >
                Vaciar
              </button>
            )}
          </div>

          {/* Lista de Ítems en Comanda */}
          <div style={{ flex: 1, overflowY: 'auto', marginBottom: 10, paddingRight: 4 }}>
            {cart.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '40px 10px', color: '#64748b' }}>
                <div style={{ fontSize: 36, marginBottom: 8 }}>🛒</div>
                Tu comanda está vacía.
                {isMobile && (
                  <div style={{ marginTop: 12 }}>
                    <button
                      onClick={() => setMobileTab('catalog')}
                      className="btn-primary"
                      style={{ padding: '8px 16px', fontSize: 13 }}
                    >
                      Ir al Catálogo de Productos
                    </button>
                  </div>
                )}
              </div>
            ) : (
              cart.map(item => (
                <div key={item.id} style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '8px 0',
                  borderBottom: '1px solid #1e293b'
                }}>
                  <div style={{ flex: 1, paddingRight: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#f8fafc' }}>{item.name}</div>
                    <div style={{ fontSize: 12, color: '#34d399', fontWeight: 700 }}>
                      {formatMoney(item.effective_price_cents)} c/u
                    </div>
                  </div>

                  {/* Controles Táctiles + / - */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      onClick={() => updateQuantity(item.id, -1)}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        border: 'none',
                        background: '#1e293b',
                        color: '#f8fafc',
                        fontSize: 16,
                        fontWeight: 'bold',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      -
                    </button>
                    <span style={{ minWidth: 26, textAlign: 'center', fontWeight: 800, fontSize: 15 }}>
                      {item.quantity}
                    </span>
                    <button
                      onClick={() => updateQuantity(item.id, 1)}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        border: 'none',
                        background: '#1e293b',
                        color: '#f8fafc',
                        fontSize: 16,
                        fontWeight: 'bold',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      +
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Formas de Pago y Cobro (Fijo abajo) */}
          {cart.length > 0 && (
            <div style={{ flexShrink: 0, borderTop: '1px solid #1e293b', paddingTop: 8 }}>
              {/* Selector de Mesero */}
              {(requireWaiterOnSale || waiters.length > 0) && (
                <div style={{ marginBottom: 8 }}>
                  <div style={{ fontSize: 11, color: requireWaiterOnSale && !selectedWaiterId ? '#fbbf24' : '#94a3b8', marginBottom: 4, textTransform: 'uppercase', fontWeight: 700, display: 'flex', justifyContent: 'space-between' }}>
                    <span>🤵 Mesero</span>
                    {requireWaiterOnSale && (
                      <span style={{ color: !selectedWaiterId ? '#f87171' : '#34d399' }}>
                        {!selectedWaiterId ? '(Obligatorio)' : '✓ Seleccionado'}
                      </span>
                    )}
                  </div>
                  <select
                    value={selectedWaiterId}
                    onChange={e => setSelectedWaiterId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: `1px solid ${requireWaiterOnSale && !selectedWaiterId ? '#ef4444' : '#334155'}`,
                      background: '#0b1120',
                      color: '#f8fafc',
                      fontSize: 13,
                      fontWeight: 600
                    }}
                  >
                    <option value="">
                      {requireWaiterOnSale ? '-- Seleccionar mesero (Obligatorio) --' : '-- Sin mesero (Opcional) --'}
                    </option>
                    {waiters.map(w => (
                      <option key={w.id} value={String(w.id)}>
                        {w.code ? `[${w.code}] ` : ''}{w.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Selector de Forma de Pago */}
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 4, textTransform: 'uppercase', fontWeight: 700 }}>
                  Forma de Pago:
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 4 }}>
                  {[
                    { key: 'EFECTIVO', label: '💵 Efec' },
                    { key: 'RFID_CASHLESS', label: '🏷️ RFID' },
                    { key: 'TARJETA', label: '💳 Dataf' },
                    { key: 'TRANSFERENCIA', label: '📱 Transf' },
                    { key: 'MIXTO', label: '🔀 Mixto' }
                  ].map(m => (
                    <button
                      key={m.key}
                      onClick={() => setPaymentMethod(m.key)}
                      style={{
                        padding: '8px 2px',
                        borderRadius: 8,
                        border: 'none',
                        background: paymentMethod === m.key ? 'var(--accent)' : '#1e293b',
                        color: '#fff',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        textAlign: 'center'
                      }}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Detalle si es Efectivo */}
              {paymentMethod === 'EFECTIVO' && (
                <div style={{ background: '#0b1120', padding: 8, borderRadius: 8, marginBottom: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: '#94a3b8' }}>Efectivo Recibido:</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      placeholder="Monto"
                      value={cashReceived}
                      onChange={e => setCashReceived(e.target.value)}
                      style={{
                        width: 130,
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: '1px solid #334155',
                        background: '#131e36',
                        color: '#fff',
                        textAlign: 'right',
                        fontWeight: 700,
                        fontSize: 14
                      }}
                    />
                  </div>

                  {/* Billetes rápidos */}
                  <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                    <button
                      onClick={() => setCashReceived(String(totalCop))}
                      style={{ flex: 1, padding: '5px', background: '#1e293b', color: '#38bdf8', border: '1px solid #334155', borderRadius: 4, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                    >
                      Exacto
                    </button>
                    {[10000, 20000, 50000, 100000].map(val => (
                      <button
                        key={val}
                        onClick={() => setCashReceived(String(val))}
                        style={{ flex: 1, padding: '5px', background: '#1e293b', color: '#fff', border: '1px solid #334155', borderRadius: 4, fontSize: 11, cursor: 'pointer' }}
                      >
                        ${val / 1000}k
                      </button>
                    ))}
                  </div>

                  {cashReceived && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 12 }}>
                      <span style={{ color: '#94a3b8' }}>Cambio / Vuelto:</span>
                      <strong style={{ color: '#34d399', fontSize: 15 }}>{formatCop(changeCop)}</strong>
                    </div>
                  )}
                </div>
              )}

              {/* Detalle si es RFID */}
              {paymentMethod === 'RFID_CASHLESS' && (
                <div style={{ background: '#0b1120', padding: 8, borderRadius: 8, marginBottom: 8 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="text"
                      placeholder="Acerque pulsera RFID..."
                      value={rfidUid}
                      onChange={e => setRfidUid(e.target.value)}
                      style={{ flex: 1, padding: '6px 8px', borderRadius: 6, border: '1px solid #334155', background: '#131e36', color: '#fff', fontSize: 13 }}
                    />
                    <button
                      onClick={checkRfidWallet}
                      disabled={checkingRfid}
                      style={{ padding: '6px 10px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                    >
                      Saldo
                    </button>
                  </div>
                  {rfidBalance !== null && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 12 }}>
                      <span style={{ color: '#94a3b8' }}>Saldo Pulsera:</span>
                      <strong style={{ color: rfidBalance >= totalCop ? '#34d399' : '#ef4444' }}>
                        {formatCop(rfidBalance)}
                      </strong>
                    </div>
                  )}
                </div>
              )}

              {/* Detalle si es Pago Mixto (múltiples formas de pago) */}
              {paymentMethod === 'MIXTO' && (
                <div style={{ background: '#0b1120', padding: 8, borderRadius: 8, marginBottom: 8 }}>
                  <div style={{ display: 'grid', gap: 6 }}>
                    {splitPayments.map((row, idx) => {
                      const otherSum = splitPayments.reduce((acc, p, i) => i === idx ? acc : acc + (Number(p.amount) || 0), 0)
                      const restoVal = Math.max(0, totalCop - otherSum)
                      return (
                        <div key={idx} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                          <select
                            value={row.method}
                            onChange={e => setSplitPayments(prev => prev.map((p, i) => i === idx ? { ...p, method: e.target.value } : p))}
                            style={{ flex: 1, minWidth: 0, padding: '6px 4px', borderRadius: 6, border: '1px solid #334155', background: '#131e36', color: '#fff', fontSize: 11 }}
                          >
                            <option value="TRANSFERENCIA">Transferencia</option>
                            <option value="EFECTIVO">Efectivo</option>
                            <option value="TARJETA">Datáfono</option>
                            <option value="RFID_CASHLESS">RFID</option>
                          </select>
                          <input
                            type="number"
                            inputMode="numeric"
                            placeholder="Monto"
                            value={row.amount}
                            onFocus={() => setActiveSplitIdx(idx)}
                            onChange={e => setSplitPayments(prev => prev.map((p, i) => i === idx ? { ...p, amount: e.target.value } : p))}
                            style={{ width: 92, padding: '6px 6px', borderRadius: 6, border: activeSplitIdx === idx ? '1px solid #38bdf8' : '1px solid #334155', background: '#131e36', color: '#fff', textAlign: 'right', fontSize: 12, fontWeight: 700 }}
                          />
                          <button
                            type="button"
                            onClick={() => setSplitPayments(prev => prev.map((p, i) => i === idx ? { ...p, amount: String(restoVal) } : p))}
                            style={{ padding: '6px 6px', background: '#1e293b', color: '#38bdf8', border: '1px solid #334155', borderRadius: 6, fontSize: 10, fontWeight: 700, cursor: 'pointer' }}
                          >
                            Resto
                          </button>
                          {splitPayments.length > 2 && (
                            <button
                              type="button"
                              onClick={() => setSplitPayments(prev => prev.filter((_, i) => i !== idx))}
                              style={{ padding: '6px 7px', background: '#7f1d1d', color: '#fecaca', border: 'none', borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>

                  {/* Denominaciones rápidas para la fila seleccionada */}
                  <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                    {[10000, 20000, 50000, 100000].map(val => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          const targetIdx = activeSplitIdx < splitPayments.length ? activeSplitIdx : 0
                          setSplitPayments(prev => prev.map((p, i) => i === targetIdx ? { ...p, amount: String(val) } : p))
                        }}
                        style={{ flex: 1, padding: '5px', background: '#1e293b', color: '#fff', border: '1px solid #334155', borderRadius: 4, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
                      >
                        ${val / 1000}k
                      </button>
                    ))}
                  </div>

                  {splitPayments.length < 4 && (
                    <button
                      type="button"
                      onClick={() => setSplitPayments(prev => [...prev, { method: 'TRANSFERENCIA', amount: '' }])}
                      style={{ marginTop: 6, width: '100%', padding: '5px', background: '#1e293b', color: '#cbd5e1', border: '1px dashed #475569', borderRadius: 6, fontSize: 11, cursor: 'pointer' }}
                    >
                      + Agregar otra forma de pago
                    </button>
                  )}

                  {splitPayments.some(p => p.method === 'RFID_CASHLESS') && (
                    <div style={{ marginTop: 8 }}>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="text"
                          placeholder="Acerque pulsera RFID..."
                          value={rfidUid}
                          onChange={e => setRfidUid(e.target.value)}
                          style={{ flex: 1, padding: '6px 8px', borderRadius: 6, border: '1px solid #334155', background: '#131e36', color: '#fff', fontSize: 12 }}
                        />
                        <button
                          type="button"
                          onClick={checkRfidWallet}
                          disabled={checkingRfid}
                          style={{ padding: '6px 10px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 6, fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                        >
                          Saldo
                        </button>
                      </div>
                      {rfidBalance !== null && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 11 }}>
                          <span style={{ color: '#94a3b8' }}>Saldo Pulsera:</span>
                          <strong style={{ color: rfidBalance >= splitRfidAmountCop ? '#34d399' : '#ef4444' }}>
                            {formatCop(rfidBalance)}
                          </strong>
                        </div>
                      )}
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: 11, borderTop: '1px solid #1e293b', paddingTop: 6 }}>
                    <span style={{ color: '#94a3b8' }}>Asignado: <strong>{formatCop(splitAssignedCop)}</strong></span>
                    <strong style={{ color: splitRemainingCop === 0 ? '#34d399' : (splitRemainingCop > 0 ? '#fbbf24' : '#ef4444') }}>
                      {splitRemainingCop === 0 ? '✓ Completo' : (splitRemainingCop > 0 ? `Falta: ${formatCop(splitRemainingCop)}` : `Excede: ${formatCop(Math.abs(splitRemainingCop))}`)}
                    </strong>
                  </div>
                </div>
              )}

              {!isRegisterOpen && (
                <div style={{ marginBottom: 8, padding: '6px 10px', borderRadius: 8, background: '#7f1d1d', color: '#fecaca', fontSize: 12, fontWeight: 700, textAlign: 'center' }}>
                  🔴 Caja cerrada — abre la caja para registrar ventas
                </div>
              )}

              {/* Total & Botón de Cobro Gigante */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 13, color: '#94a3b8', fontWeight: 700 }}>TOTAL A COBRAR:</span>
                <strong style={{ fontSize: isMobile ? 22 : 26, color: '#34d399', fontWeight: 900 }}>
                  {formatCop(totalCop)}
                </strong>
              </div>

              <button
                onClick={handleProcessSale}
                disabled={processingSale || !isRegisterOpen}
                style={{
                  width: '100%',
                  padding: isMobile ? '14px' : '16px',
                  borderRadius: 12,
                  border: 'none',
                  background: isRegisterOpen ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)' : '#334155',
                  color: '#fff',
                  fontSize: isMobile ? 16 : 18,
                  fontWeight: 800,
                  cursor: processingSale || !isRegisterOpen ? 'not-allowed' : 'pointer',
                  opacity: isRegisterOpen ? 1 : 0.65,
                  boxShadow: isRegisterOpen ? '0 6px 20px rgba(16, 185, 129, 0.45)' : 'none',
                  transition: 'transform 0.1s'
                }}
              >
                {processingSale ? 'PROCESANDO VENTA...' : (!isRegisterOpen ? '🔒 CAJA CERRADA' : `✓ COBRAR ${formatCop(totalCop)}`)}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ── MODAL DE VENTA EXITOSA ───────────────────────────────────── */}
      {saleSuccessModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0,0,0,0.8)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000,
          padding: 16
        }}>
          <div style={{
            background: '#131e36',
            borderRadius: 20,
            maxWidth: 380,
            width: '100%',
            padding: 24,
            textAlign: 'center',
            border: '2px solid #10b981',
            boxShadow: '0 20px 50px rgba(0,0,0,0.6)'
          }}>
            <div style={{ fontSize: 48, marginBottom: 8 }}>🎉</div>
            <h2 style={{ margin: '0 0 6px 0', fontSize: 22, color: '#34d399' }}>
              ¡Venta Cobrada con Éxito!
            </h2>
            <div style={{ fontSize: 13, color: '#94a3b8', marginBottom: 16 }}>
              {saleSuccessModal.offline ? '⚠️ Guardada en modo Offline local' : '✓ Sincronizada con el servidor'}
            </div>

            <div style={{ background: '#0b1120', padding: 14, borderRadius: 12, marginBottom: 20, textAlign: 'left' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                <span style={{ color: '#94a3b8' }}>Total Cobrado:</span>
                <strong>{formatCop(saleSuccessModal.totalCop)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                <span style={{ color: '#94a3b8' }}>Forma de Pago:</span>
                <span style={{ fontWeight: 600 }}>{saleSuccessModal.paymentMethod}</span>
              </div>
              {saleSuccessModal.changeCop > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16, borderTop: '1px solid #1e293b', paddingTop: 8, marginTop: 4 }}>
                  <span style={{ color: '#34d399', fontWeight: 700 }}>Cambio / Vuelto:</span>
                  <strong style={{ color: '#34d399', fontSize: 18 }}>{formatCop(saleSuccessModal.changeCop)}</strong>
                </div>
              )}
            </div>

            <button
              onClick={() => setSaleSuccessModal(null)}
              className="btn-primary"
              style={{
                width: '100%',
                padding: '12px',
                fontSize: 16,
                fontWeight: 700,
                background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)'
              }}
            >
              Listo / Siguiente Venta
            </button>
          </div>
        </div>
      )}

      {/* ── MODAL DE ARQUEO / CIERRE PREVENTIVO DE TURNO ─────────────── */}
      {showPreventiveModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(0,0,0,0.8)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000,
          padding: 16
        }}>
          <div style={{
            background: '#131e36',
            borderRadius: 16,
            maxWidth: 440,
            width: '100%',
            padding: 20,
            border: '1px solid #334155',
            maxHeight: '92vh',
            overflowY: 'auto'
          }}>
            <h3 style={{ margin: '0 0 10px 0', fontSize: 18 }}>🔒 Arqueo / Cierre Preventivo</h3>
            <p style={{ fontSize: 12, color: '#94a3b8', marginBottom: 14 }}>
              Ingresa el conteo físico del efectivo en la gaveta de barra para comparar el cuadre del turno.
            </p>

            {currentRegister && (
              <div style={{ background: '#0b1120', padding: 10, borderRadius: 8, marginBottom: 12 }}>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>Caja Registradora:</div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{currentRegister.name}</div>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                  Saldo Teórico en Sistema: <strong>{formatMoney(currentRegister.current_balance_cents)}</strong>
                </div>
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Efectivo Físico Contado (COP) *
              </label>
              <input
                type="number"
                inputMode="numeric"
                placeholder="ej. 350000"
                value={closingCashReported}
                onChange={e => setClosingCashReported(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid #334155',
                  background: '#0b1120',
                  color: '#fff',
                  fontSize: 16,
                  fontWeight: 700,
                  boxSizing: 'border-box'
                }}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                Observaciones
              </label>
              <textarea
                placeholder="Novedad en barra, billetes, etc."
                value={closingNotes}
                onChange={e => setClosingNotes(e.target.value)}
                rows={2}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid #334155',
                  background: '#0b1120',
                  color: '#fff',
                  fontSize: 12,
                  boxSizing: 'border-box'
                }}
              />
            </div>

            {preventiveSummary && (
              <div style={{ background: '#0b1120', padding: 12, borderRadius: 8, marginBottom: 14, fontSize: 12 }}>
                {preventiveSummary.closingId && (
                  <div style={{ color: '#94a3b8', fontSize: 11, marginBottom: 6 }}>
                    Registro #{preventiveSummary.closingId} · {preventiveSummary.isPreventive ? 'Arqueo preventivo' : 'Cierre formal'}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span>Total Ventas ({preventiveSummary.transactionsCount || 0} tx):</span>
                  <strong>{formatCop(preventiveSummary.totalSalesCop)}</strong>
                </div>
                {Object.entries(preventiveSummary.salesByMethod || {}).length > 0 && (
                  <div style={{ paddingLeft: 8, marginBottom: 6, color: '#cbd5e1', fontSize: 11 }}>
                    {Object.entries(preventiveSummary.salesByMethod).map(([method, info]) => {
                      const val = typeof info === 'object' && info !== null ? info.totalCop : Math.round(Number(info || 0) / 100)
                      const tx = typeof info === 'object' && info !== null ? info.txCount : null
                      return (
                        <div key={method} style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>• {method}{tx !== null ? ` (${tx})` : ''}</span>
                          <span>{formatCop(val)}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span>Esperado en Efectivo:</span>
                  <strong>{formatCop(preventiveSummary.expectedCashCop)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span>Reportado Contado:</span>
                  <strong>{formatCop(preventiveSummary.reportedCashCop)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #1e293b', paddingTop: 6, fontSize: 13 }}>
                  <span>Diferencia:</span>
                  <strong style={{ color: preventiveSummary.differenceCop === 0 ? '#34d399' : (preventiveSummary.differenceCop > 0 ? '#60a5fa' : '#ef4444') }}>
                    {formatCop(preventiveSummary.differenceCop)} {preventiveSummary.differenceCop === 0 ? '✓ CUADRADO' : (preventiveSummary.differenceCop > 0 ? '(Sobrante)' : '(Faltante)')}
                  </strong>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                onClick={() => setShowPreventiveModal(false)}
                style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #475569', background: 'none', color: '#cbd5e1', fontSize: 12, cursor: 'pointer' }}
              >
                Cerrar
              </button>

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  disabled={closingBusy}
                  onClick={() => handlePreventiveClose(true)}
                  style={{ padding: '8px 12px', borderRadius: 8, border: 'none', background: '#2563eb', color: '#fff', fontSize: 12, fontWeight: 700, cursor: closingBusy ? 'not-allowed' : 'pointer', opacity: closingBusy ? 0.6 : 1 }}
                >
                  {closingBusy ? '...' : 'Auditar'}
                </button>
                <button
                  type="button"
                  disabled={closingBusy}
                  onClick={() => handlePreventiveClose(false)}
                  style={{ padding: '8px 12px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', fontSize: 12, fontWeight: 700, cursor: closingBusy ? 'not-allowed' : 'pointer', opacity: closingBusy ? 0.6 : 1 }}
                >
                  {closingBusy ? 'Cerrando...' : 'Cierre de Caja'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
