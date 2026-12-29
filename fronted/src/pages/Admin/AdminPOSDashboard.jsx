import React, { useState, useEffect } from 'react'
import { useParams, Link } from 'react-router-dom'
import api from '../../api'
import EventAdminMenu from '../../components/EventAdminMenu'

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

export default function AdminPOSDashboard() {
  const { id: eventId } = useParams()
  const [activeTab, setActiveTab] = useState('products') // 'products' | 'lists' | 'ingredients' | 'registers' | 'reports' | 'settings'
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [successMsg, setSuccessMsg] = useState(null)

  // Datos del Evento
  const [products, setProducts] = useState([])
  const [priceLists, setPriceLists] = useState([])
  const [ingredients, setIngredients] = useState([])
  const [registers, setRegisters] = useState([])
  const [closings, setClosings] = useState([])
  const [registerUserEmails, setRegisterUserEmails] = useState({})
  const [assigningRegId, setAssigningRegId] = useState(null)

  const handleAddRegisterUser = async (regId) => {
    const email = String(registerUserEmails[regId] || '').trim()
    if (!email) return
    try {
      setAssigningRegId(regId)
      await api.post(`/api/pos/cash-registers/${regId}/users`, { email })
      setRegisterUserEmails(prev => ({ ...prev, [regId]: '' }))
      await loadData()
    } catch (err) {
      alert(err.response?.data?.message || 'No se pudo asignar el usuario a la caja.')
    } finally {
      setAssigningRegId(null)
    }
  }

  const handleRemoveRegisterUser = async (regId, targetUserId) => {
    try {
      await api.delete(`/api/pos/cash-registers/${regId}/users/${targetUserId}`)
      await loadData()
    } catch (err) {
      alert(err.response?.data?.message || 'No se pudo quitar el usuario de la caja.')
    }
  }
  const [summary, setSummary] = useState(null)
  const [refreshingSummary, setRefreshingSummary] = useState(false)
  const [lastSummaryUpdate, setLastSummaryUpdate] = useState(null)

  // Filtros
  const [search, setSearch] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('')
  const [selectedListFilter, setSelectedListFilter] = useState('')

  // Modal Crear / Editar Producto
  const [showProductModal, setShowProductModal] = useState(false)
  const [editingProduct, setEditingProduct] = useState(null)
  const [prodForm, setProdForm] = useState({
    name: '',
    category: 'Licores',
    barcode: '',
    priceCop: '',
    stockCurrent: 0,
    stockMinimumAlert: 5,
    isRecipe: false,
    isActive: true,
    priceListOverrides: {}
  })

  // Modal Importación Excel
  const [showImportModal, setShowImportModal] = useState(false)
  const [importFile, setImportFile] = useState(null)
  const [importing, setImporting] = useState(false)
  const [importReport, setImportReport] = useState(null)

  // Modal Crear Lista de Precios
  const [showListModal, setShowListModal] = useState(false)
  const [listForm, setListForm] = useState({ name: '', validFrom: '', validUntil: '', isActive: true })

  // Bodegas e inventario por bodega
  const [warehouses, setWarehouses] = useState([])
  const [showWarehouseModal, setShowWarehouseModal] = useState(false)
  const [whForm, setWhForm] = useState({ name: '', location: '' })
  const [whStockEdits, setWhStockEdits] = useState({})
  const [whAddForm, setWhAddForm] = useState({})
  const [whBusy, setWhBusy] = useState(null)

  // Meseros e informes de ventas por mesero
  const [waiters, setWaiters] = useState([])
  const [requireWaiterOnSale, setRequireWaiterOnSale] = useState(false)
  const [togglingRequireWaiter, setTogglingRequireWaiter] = useState(false)
  const [waiterReport, setWaiterReport] = useState(null)
  const [waiterReportView, setWaiterReportView] = useState('general') // 'general' | 'detailed'
  const [waiterReportFilter, setWaiterReportFilter] = useState('')
  const [loadingWaiterReport, setLoadingWaiterReport] = useState(false)
  const [showWaiterModal, setShowWaiterModal] = useState(false)
  const [editingWaiter, setEditingWaiter] = useState(null)
  const [waiterForm, setWaiterForm] = useState({ name: '', code: '', phone: '' })

  // Modal Abrir / Cerrar Caja
  const [showRegisterModal, setShowRegisterModal] = useState(false)
  const [regForm, setRegForm] = useState({ name: '', location: '', warehouseId: '' })
  const [openCashModal, setOpenCashModal] = useState(false)
  const [selectedReg, setSelectedReg] = useState(null)
  const [cashBaseCop, setCashBaseCop] = useState(50000)
  const [refreshingRegisters, setRefreshingRegisters] = useState(false)

  // Configuración de Destinatarios WhatsApp
  const [posSettings, setPosSettings] = useState({
    whatsapp_general_phone: '',
    whatsapp_stock_phone: '',
    whatsapp_cash_phone: '',
    whatsapp_closing_phone: '',
    whatsapp_reports_phone: '',
    cash_alert_threshold_cop: 2000000,
    auto_stock_alerts: true,
    auto_cash_alerts: true,
    auto_closing_alerts: true,
    require_waiter_on_sale: false,
    allow_negative_stock: false
  })
  const [allowNegativeStock, setAllowNegativeStock] = useState(false)
  const [togglingAllowNegativeStock, setTogglingAllowNegativeStock] = useState(false)
  const [phoneDrafts, setPhoneDrafts] = useState({
    whatsapp_general_phone: '',
    whatsapp_stock_phone: '',
    whatsapp_cash_phone: '',
    whatsapp_closing_phone: '',
    whatsapp_reports_phone: ''
  })
  const [savingSettings, setSavingSettings] = useState(false)
  const [testingAlert, setTestingAlert] = useState(null)

  // Cargar datos
  const loadData = async () => {
    if (!eventId) return
    setLoading(true)
    setError(null)
    try {
      // 1. Productos
      const pRes = await api.get(`/api/pos/products/${eventId}?listId=${selectedListFilter}&search=${encodeURIComponent(search)}&category=${encodeURIComponent(selectedCategory)}`)
      if (pRes.data?.ok) {
        setProducts(pRes.data.products || [])
        setPriceLists(pRes.data.priceLists || [])
      }

      // 2. Insumos
      const iRes = await api.get(`/api/pos/ingredients/${eventId}`)
      if (iRes.data?.ok) setIngredients(iRes.data.ingredients || [])

      // 3. Cajas
      const cRes = await api.get(`/api/pos/cash-registers/${eventId}`)
      if (cRes.data?.ok) setRegisters(cRes.data.cashRegisters || [])

      // 3.1 Historial de Cierres y Arqueos
      try {
        const clRes = await api.get(`/api/pos/cash-closings/${eventId}`)
        if (clRes.data?.ok) setClosings(clRes.data.closings || [])
      } catch (errCl) {
        console.warn('No se pudo cargar historial de cierres:', errCl.message)
      }

      // 3.2 Bodegas e inventario por bodega
      try {
        const whRes = await api.get(`/api/pos/warehouses/${eventId}`)
        if (whRes.data?.ok) setWarehouses(whRes.data.warehouses || [])
      } catch (errWh) {
        console.warn('No se pudo cargar bodegas:', errWh.message)
      }

      // 3.3 Meseros y reporte de ventas por mesero
      try {
        const wtRes = await api.get(`/api/pos/waiters/${eventId}`)
        if (wtRes.data?.ok) {
          setWaiters(wtRes.data.waiters || [])
          setRequireWaiterOnSale(Boolean(wtRes.data.requireWaiterOnSale))
        }
      } catch (errWt) {
        console.warn('No se pudo cargar meseros:', errWt.message)
      }

      try {
        const wrRes = await api.get(`/api/pos/reports/waiters/${eventId}${waiterReportFilter ? `?waiterId=${encodeURIComponent(waiterReportFilter)}` : ''}`)
        if (wrRes.data?.ok) setWaiterReport(wrRes.data.report || null)
      } catch (errWr) {
        console.warn('No se pudo cargar reporte de meseros:', errWr.message)
      }

      // 4. Resumen
      const sRes = await api.get(`/api/pos/reports/summary/${eventId}`)
      if (sRes.data?.ok) {
        setSummary(sRes.data.summary || null)
        setLastSummaryUpdate(new Date())
      }

      // 5. Configuración de Destinatarios de Alertas
      try {
        const setRes = await api.get(`/api/pos/settings/${eventId}`)
        if (setRes.data?.ok && setRes.data.settings) {
          setPosSettings(setRes.data.settings)
          if (setRes.data.settings.require_waiter_on_sale !== undefined) {
            setRequireWaiterOnSale(Boolean(setRes.data.settings.require_waiter_on_sale))
          }
          if (setRes.data.settings.allow_negative_stock !== undefined) {
            setAllowNegativeStock(Boolean(setRes.data.settings.allow_negative_stock))
          }
        }
      } catch (errSet) {
        console.warn('No se pudo cargar pos_settings:', errSet.message)
      }
    } catch (err) {
      console.error(err)
      setError(err.response?.data?.message || err.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [eventId, selectedListFilter, selectedCategory])

  // Cargar informe de ventas por mesero
  const loadWaiterReport = async (filterVal = waiterReportFilter) => {
    if (!eventId) return
    setLoadingWaiterReport(true)
    try {
      const qs = filterVal ? `?waiterId=${encodeURIComponent(filterVal)}` : ''
      const res = await api.get(`/api/pos/reports/waiters/${eventId}${qs}`)
      if (res.data?.ok) {
        setWaiterReport(res.data.report || null)
      }
    } catch (err) {
      console.error('Error cargando reporte de meseros:', err)
      alert(err.response?.data?.message || 'No se pudo cargar el reporte de meseros.')
    } finally {
      setLoadingWaiterReport(false)
    }
  }

  // Actualización manual del Resumen en Vivo
  const handleRefreshSummary = async () => {
    if (!eventId || refreshingSummary) return
    setRefreshingSummary(true)
    try {
      const sRes = await api.get(`/api/pos/reports/summary/${eventId}`)
      if (sRes.data?.ok) {
        setSummary(sRes.data.summary || null)
        setLastSummaryUpdate(new Date())
      }
      await loadWaiterReport()
    } catch (err) {
      console.error('Error actualizando resumen POS:', err)
      alert(err.response?.data?.message || 'No se pudo actualizar el resumen.')
    } finally {
      setRefreshingSummary(false)
    }
  }

  // Actualización manual de Cajas & Arqueos
  const handleRefreshRegisters = async () => {
    if (!eventId || refreshingRegisters) return
    setRefreshingRegisters(true)
    try {
      const [cRes, clRes] = await Promise.all([
        api.get(`/api/pos/cash-registers/${eventId}`),
        api.get(`/api/pos/cash-closings/${eventId}`)
      ])
      if (cRes.data?.ok) setRegisters(cRes.data.cashRegisters || [])
      if (clRes.data?.ok) setClosings(clRes.data.closings || [])
    } catch (err) {
      console.error('Error actualizando cajas y arqueos:', err)
      alert(err.response?.data?.message || 'No se pudieron actualizar las cajas y arqueos.')
    } finally {
      setRefreshingRegisters(false)
    }
  }

  // Activar/Desactivar mesero obligatorio en cada venta
  const handleToggleRequireWaiter = async (checked) => {
    setTogglingRequireWaiter(true)
    try {
      const res = await api.patch(`/api/pos/settings/${eventId}/require-waiter`, {
        requireWaiterOnSale: Boolean(checked)
      })
      if (res.data?.ok) {
        const nextVal = Boolean(res.data.requireWaiterOnSale)
        setRequireWaiterOnSale(nextVal)
        setPosSettings(prev => ({ ...prev, require_waiter_on_sale: nextVal }))
        setSuccessMsg(nextVal
          ? '✅ Ahora cada venta en el POS requiere seleccionar un mesero.'
          : 'ℹ️ El mesero en las ventas ahora es opcional.')
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    } finally {
      setTogglingRequireWaiter(false)
    }
  }

  // Activar/Desactivar ventas sin stock (stock negativo)
  const handleToggleAllowNegativeStock = async (checked) => {
    setTogglingAllowNegativeStock(true)
    try {
      const res = await api.patch(`/api/pos/settings/${eventId}/allow-negative-stock`, {
        allowNegativeStock: Boolean(checked)
      })
      if (res.data?.ok) {
        const nextVal = Boolean(res.data.allowNegativeStock)
        setAllowNegativeStock(nextVal)
        setPosSettings(prev => ({ ...prev, allow_negative_stock: nextVal }))
        setSuccessMsg(nextVal
          ? '⚠️ Ahora se permiten ventas sin stock (el inventario puede quedar en negativo).'
          : '✅ Control estricto activado: se bloquean las ventas cuando no hay stock disponible en bodega.')
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    } finally {
      setTogglingAllowNegativeStock(false)
    }
  }

  // Abrir modal crear / editar mesero
  const openWaiterModal = (w = null) => {
    setEditingWaiter(w)
    if (w) {
      setWaiterForm({
        name: w.name || '',
        code: w.code || '',
        phone: w.phone || ''
      })
    } else {
      setWaiterForm({ name: '', code: '', phone: '' })
    }
    setShowWaiterModal(true)
  }

  // Guardar mesero (crear o editar)
  const handleSaveWaiter = async (e) => {
    e.preventDefault()
    if (!waiterForm.name.trim()) {
      alert('El nombre del mesero es obligatorio.')
      return
    }
    try {
      if (editingWaiter) {
        await api.patch(`/api/pos/waiters/${editingWaiter.id}`, {
          name: waiterForm.name.trim(),
          code: waiterForm.code.trim(),
          phone: waiterForm.phone.trim()
        })
        setSuccessMsg('Mesero actualizado correctamente.')
      } else {
        await api.post('/api/pos/waiters', {
          eventId: Number(eventId),
          name: waiterForm.name.trim(),
          code: waiterForm.code.trim(),
          phone: waiterForm.phone.trim()
        })
        setSuccessMsg('Mesero creado correctamente.')
      }
      setShowWaiterModal(false)
      setEditingWaiter(null)
      setWaiterForm({ name: '', code: '', phone: '' })
      loadData()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    }
  }

  // Activar / Desactivar mesero
  const handleToggleWaiterActive = async (w) => {
    try {
      await api.patch(`/api/pos/waiters/${w.id}`, { isActive: !w.is_active })
      setSuccessMsg(`Mesero "${w.name}" ${!w.is_active ? 'activado' : 'desactivado'}.`)
      loadData()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    }
  }

  // Eliminar mesero
  const handleDeleteWaiter = async (w) => {
    if (!confirm(`¿Seguro que deseas eliminar al mesero "${w.name}"? Sus ventas históricas se conservarán como "Sin mesero asignado".`)) return
    try {
      await api.delete(`/api/pos/waiters/${w.id}`)
      setSuccessMsg('Mesero eliminado.')
      loadData()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    }
  }

  // Categorías únicas
  const categories = Array.from(new Set(products.map(p => p.category || 'General')))

  // Descarga de Plantilla Excel
  const handleDownloadTemplate = async () => {
    try {
      setLoading(true)
      const res = await api.get(`/api/pos/template/${eventId}`, {
        responseType: 'blob'
      })
      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      })
      const u = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = u
      a.download = `Plantilla_POS_Evento_${eventId}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(u)
      setSuccessMsg('Plantilla descargada correctamente.')
    } catch (err) {
      console.error('Error descargando plantilla:', err)
      alert('Error descargando plantilla: ' + (err.response?.data?.message || err.message))
    } finally {
      setLoading(false)
    }
  }

  // Subir e Importar Excel
  const handleImportSubmit = async (e) => {
    e.preventDefault()
    if (!importFile) {
      alert('Selecciona un archivo Excel (.xlsx)')
      return
    }
    setImporting(true)
    setImportReport(null)
    try {
      const formData = new FormData()
      formData.append('file', importFile)
      const res = await api.post(`/api/pos/import/${eventId}`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      })
      if (res.data?.ok) {
        setImportReport(res.data.data)
        setSuccessMsg('¡Importación completada con éxito!')
        loadData()
      }
    } catch (err) {
      alert('Error en importación: ' + (err.response?.data?.message || err.message))
    } finally {
      setImporting(false)
    }
  }

  // Abrir Modal de Producto
  const openProductForm = (prod = null) => {
    if (prod) {
      setEditingProduct(prod)
      setProdForm({
        name: prod.name,
        category: prod.category || 'General',
        barcode: prod.barcode || '',
        priceCop: Math.round(prod.price_cents / 100),
        stockCurrent: prod.stock_current,
        stockMinimumAlert: prod.stock_minimum_alert,
        isRecipe: prod.is_recipe,
        isActive: prod.is_active,
        priceListOverrides: {}
      })
    } else {
      setEditingProduct(null)
      setProdForm({
        name: '',
        category: 'Licores',
        barcode: '',
        priceCop: '',
        stockCurrent: 50,
        stockMinimumAlert: 5,
        isRecipe: false,
        isActive: true,
        priceListOverrides: {}
      })
    }
    setShowProductModal(true)
  }

  // Guardar Producto
  const handleSaveProduct = async (e) => {
    e.preventDefault()
    try {
      const overridesArray = Object.keys(prodForm.priceListOverrides).map(k => ({
        priceListId: k,
        priceCop: prodForm.priceListOverrides[k]
      }))

      if (editingProduct) {
        await api.put(`/api/pos/products/${editingProduct.id}`, {
          ...prodForm,
          priceListOverrides: overridesArray
        })
        setSuccessMsg('Producto actualizado.')
      } else {
        await api.post('/api/pos/products', {
          ...prodForm,
          eventId,
          priceListOverrides: overridesArray
        })
        setSuccessMsg('Producto creado.')
      }
      setShowProductModal(false)
      loadData()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    }
  }

  // Crear Lista de Precios
  const handleSavePriceList = async (e) => {
    e.preventDefault()
    try {
      await api.post('/api/pos/price-lists', {
        eventId,
        ...listForm
      })
      setShowListModal(false)
      setListForm({ name: '', validFrom: '', validUntil: '', isActive: true })
      setSuccessMsg('Lista de precios creada.')
      loadData()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    }
  }

  // Eliminar Lista de Precios
  const handleDeletePriceList = async (id) => {
    if (!confirm('¿Seguro que deseas desactivar esta lista de precios?')) return
    try {
      await api.delete(`/api/pos/price-lists/${id}`)
      setSuccessMsg('Lista eliminada.')
      loadData()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    }
  }

  // Abrir Caja con base
  const handleOpenRegister = async () => {
    if (!selectedReg) return
    try {
      await api.post('/api/pos/cash-registers/open', {
        cashRegisterId: selectedReg.id,
        openingBalanceCop: cashBaseCop
      })
      setOpenCashModal(false)
      loadData()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    }
  }

  // Helpers para múltiples teléfonos de WhatsApp por tipo de alerta
  const parsePhoneList = (raw) => {
    if (!raw) return []
    const parts = Array.isArray(raw) ? raw : String(raw).split(/[,;\n\r]+/)
    const seen = new Set()
    const list = []
    for (const part of parts) {
      const digits = String(part || '').replace(/\D/g, '')
      if (digits.length >= 10 && !seen.has(digits)) {
        seen.add(digits)
        list.push(digits)
      }
    }
    return list
  }

  const addPhoneToSetting = (fieldKey) => {
    const draftVal = phoneDrafts[fieldKey] || ''
    const newPhones = parsePhoneList(draftVal)
    if (!newPhones.length) {
      alert('Ingresa un número válido de al menos 10 dígitos (ej: 3001234567).')
      return
    }
    setPosSettings(prev => {
      const merged = parsePhoneList([...parsePhoneList(prev[fieldKey]), ...newPhones])
      return { ...prev, [fieldKey]: merged.join(',') }
    })
    setPhoneDrafts(prev => ({ ...prev, [fieldKey]: '' }))
  }

  const removePhoneFromSetting = (fieldKey, phoneToRemove) => {
    setPosSettings(prev => {
      const next = parsePhoneList(prev[fieldKey]).filter(p => p !== phoneToRemove)
      return { ...prev, [fieldKey]: next.join(',') }
    })
  }

  const renderMultiPhoneEditor = (fieldKey, placeholder, chipBg, chipColor) => {
    const phones = parsePhoneList(posSettings[fieldKey])
    return (
      <div>
        {phones.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {phones.map(ph => (
              <span
                key={ph}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 10px',
                  borderRadius: 999,
                  background: chipBg,
                  color: chipColor,
                  fontSize: 12,
                  fontWeight: 700,
                  border: `1px solid ${chipColor}33`
                }}
              >
                <span>🇨🇴 +57 {ph}</span>
                <button
                  type="button"
                  onClick={() => removePhoneFromSetting(fieldKey, ph)}
                  title="Quitar número"
                  style={{
                    background: 'none',
                    border: 'none',
                    color: chipColor,
                    cursor: 'pointer',
                    fontWeight: 900,
                    padding: 0,
                    lineHeight: 1,
                    fontSize: 13
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ padding: '8px 8px', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 13, fontWeight: 600, color: '#475569', whiteSpace: 'nowrap', flexShrink: 0 }}>
            🇨🇴 +57
          </span>
          <input
            type="tel"
            placeholder={placeholder}
            value={phoneDrafts[fieldKey] || ''}
            onChange={e => setPhoneDrafts(prev => ({ ...prev, [fieldKey]: e.target.value }))}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addPhoneToSetting(fieldKey)
              }
            }}
            style={{ flex: '1 1 120px', minWidth: 0, boxSizing: 'border-box', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 14 }}
          />
          <button
            type="button"
            onClick={() => addPhoneToSetting(fieldKey)}
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              background: '#0f172a',
              color: '#fff',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0
            }}
          >
            + Agregar
          </button>
        </div>
        <div style={{ fontSize: 11, color: '#64748b', marginTop: 6 }}>
          {phones.length === 0
            ? 'Sin números asignados (usa el respaldo general si aplica).'
            : `${phones.length} destinatario(s) configurado(s). También puedes pegar varios separados por coma.`}
        </div>
      </div>
    )
  }

  // Enviar alerta WhatsApp de stock bajo y reposición sugerida
  const handleSendStockWhatsApp = async (prod) => {
    const stockPhones = parsePhoneList(posSettings.whatsapp_stock_phone)
    const configuredPhones = stockPhones.length ? stockPhones : parsePhoneList(posSettings.whatsapp_general_phone)
    let targetPhones = configuredPhones
    const whLabel = prod.warehouse_name ? ` (${prod.warehouse_name})` : ''

    if (!configuredPhones.length) {
      const input = prompt('No hay teléfonos de bodega o general configurados para este evento.\nIngresa uno o varios números de WhatsApp separados por coma (ej: 3001234567):')
      targetPhones = parsePhoneList(input)
      if (!targetPhones.length) return
    } else {
      const formattedList = configuredPhones.map(p => `+57 ${p}`).join(', ')
      const confirmSend = confirm(`¿Enviar alerta de reposición de "${prod.name}${whLabel}" a ${formattedList}?`)
      if (!confirmSend) return
    }

    try {
      setLoading(true)
      const res = await api.post('/api/pos/alerts/send-test', {
        to: targetPhones.join(','),
        templateName: 'pos_stock_low_alert',
        eventId,
        productId: prod.id,
        warehouseId: prod.warehouse_id || null
      })
      const sentList = (res.data.recipientsSent || targetPhones).map(p => `+57 ${p}`).join(', ')
      const failNote = (res.data.recipientsFailed || []).length
        ? `\n⚠️ Fallaron: ${res.data.recipientsFailed.map(f => `+57 ${f.phone}`).join(', ')}`
        : ''
      const stockDetail = prod.warehouse_id
        ? `- Stock en bodega (${prod.warehouse_name}): ${prod.stock_current} und\n- Stock general del evento: ${prod.global_stock_current ?? prod.stock_current} und`
        : `- Stock actual: ${prod.stock_current} und`
      alert(`✅ Alerta enviada con éxito a: ${sentList}.${failNote}\n\nParámetros calculados:\n- Producto: ${prod.name}${whLabel}\n${stockDetail}\n- Ritmo: ${prod.prediction?.hourlyRunRate || 0} und/h\n- Sugerido próxima hora: ${prod.prediction?.suggestedNextHourStock || prod.stock_minimum_alert} und`)
    } catch (err) {
      alert('Error enviando alerta: ' + (err.response?.data?.message || err.response?.data?.details || err.message))
    } finally {
      setLoading(false)
    }
  }

  // Guardar Configuración de Destinatarios WhatsApp
  const handleSaveSettings = async (e) => {
    e.preventDefault()
    try {
      setSavingSettings(true)
      // Fusionar automáticamente borradores válidos que aún no se agregaron con "+ Agregar"
      const mergeField = (key) =>
        parsePhoneList([...parsePhoneList(posSettings[key]), ...parsePhoneList(phoneDrafts[key])]).join(',')

      const res = await api.put(`/api/pos/settings/${eventId}`, {
        whatsappGeneralPhone: mergeField('whatsapp_general_phone'),
        whatsappStockPhone: mergeField('whatsapp_stock_phone'),
        whatsappCashPhone: mergeField('whatsapp_cash_phone'),
        whatsappClosingPhone: mergeField('whatsapp_closing_phone'),
        whatsappReportsPhone: mergeField('whatsapp_reports_phone'),
        cashAlertThresholdCop: posSettings.cash_alert_threshold_cop,
        autoStockAlerts: posSettings.auto_stock_alerts,
        autoCashAlerts: posSettings.auto_cash_alerts,
        autoClosingAlerts: posSettings.auto_closing_alerts,
        requireWaiterOnSale: Boolean(posSettings.require_waiter_on_sale),
        allowNegativeStock: Boolean(posSettings.allow_negative_stock)
      })
      if (res.data?.ok) {
        setPosSettings(res.data.settings)
        setPhoneDrafts({
          whatsapp_general_phone: '',
          whatsapp_stock_phone: '',
          whatsapp_cash_phone: '',
          whatsapp_closing_phone: '',
          whatsapp_reports_phone: ''
        })
        setRequireWaiterOnSale(Boolean(res.data.settings?.require_waiter_on_sale))
        setAllowNegativeStock(Boolean(res.data.settings?.allow_negative_stock))
        setSuccessMsg('✅ Configuración de destinatarios de alertas guardada exitosamente.')
      }
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    } finally {
      setSavingSettings(false)
    }
  }

  // Probar envío de plantilla desde panel de configuración
  const handleTestAlertFromSettings = async (templateName, fieldKey) => {
    const fieldPhones = parsePhoneList([...parsePhoneList(posSettings[fieldKey]), ...parsePhoneList(phoneDrafts[fieldKey])])
    const generalPhones = parsePhoneList([...parsePhoneList(posSettings.whatsapp_general_phone), ...parsePhoneList(phoneDrafts.whatsapp_general_phone)])
    const phonesToUse = fieldPhones.length ? fieldPhones : generalPhones

    if (!phonesToUse.length) {
      alert('Debes agregar al menos un número de teléfono en este campo o en el respaldo general para enviar la prueba.')
      return
    }

    try {
      setTestingAlert(templateName)
      const res = await api.post('/api/pos/alerts/send-test', {
        to: phonesToUse.join(','),
        templateName,
        eventId
      })
      const sentList = (res.data.recipientsSent || phonesToUse).map(p => `+57 ${p}`).join(', ')
      const failNote = (res.data.recipientsFailed || []).length
        ? `\n⚠️ Fallaron: ${res.data.recipientsFailed.map(f => `+57 ${f.phone}`).join(', ')}`
        : ''
      alert(`✅ Mensaje de prueba enviado exitosamente a: ${sentList}.${failNote}\nPlantilla ejecutada: "${templateName}"`)
    } catch (err) {
      alert('Error enviando prueba: ' + (err.response?.data?.message || err.response?.data?.details || err.message))
    } finally {
      setTestingAlert(null)
    }
  }

  return (
    <div style={{ maxWidth: 1200, width: '100%', boxSizing: 'border-box', margin: '0 auto', padding: '12px 12px 88px', overflowX: 'clip' }}>
      <EventAdminMenu eventId={eventId} />

      {/* Header del POS */}
      <div style={{ 
        display: 'flex', 
        justifyContent: 'space-between', 
        alignItems: 'center', 
        flexWrap: 'wrap', 
        gap: 16, 
        marginTop: 20, 
        marginBottom: 20 
      }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 10 }}>
            <span>🍺</span> Sistema POS Barra & Inventario
          </h1>
          <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 14 }}>
            Control de barra en vivo, multi-catálogos de precios, inventario por recetas y caja offline.
          </p>
        </div>

        {/* Botón de Lanzar Terminal de Cobro */}
        <div style={{ display: 'flex', gap: 10 }}>
          <Link
            to={`/admin/events/${eventId}/pos/terminal`}
            className="btn-primary"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '10px 20px',
              fontWeight: 700,
              fontSize: 15,
              background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
              borderColor: '#059669',
              boxShadow: '0 4px 14px rgba(16, 185, 129, 0.35)'
            }}
          >
            <span>⚡</span> ABRIR TERMINAL DE BARRA (POS)
          </Link>
        </div>
      </div>

      {/* Notificaciones */}
      {successMsg && (
        <div style={{ padding: '10px 16px', background: '#ecfdf5', color: '#065f46', borderRadius: 8, marginBottom: 16, display: 'flex', justifyContent: 'space-between' }}>
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}>✕</button>
        </div>
      )}

      {error && (
        <div style={{ padding: '10px 16px', background: '#fef2f2', color: '#991b1b', borderRadius: 8, marginBottom: 16 }}>
          {error}
        </div>
      )}

      {/* Tabs Principales */}
      <div style={{ display: 'flex', gap: 8, borderBottom: '2px solid #e5e7eb', marginBottom: 20, overflowX: 'auto' }}>
        {[
          { key: 'products', label: '📦 Catálogo & Precios' },
          { key: 'lists', label: '🏷️ Listas de Precios (Catálogos)' },
          { key: 'ingredients', label: '🧪 Insumos & Recetas' },
          { key: 'warehouses', label: '🏭 Bodegas' },
          { key: 'waiters', label: '🤵 Meseros' },
          { key: 'registers', label: '💵 Cajas & Arqueos' },
          { key: 'reports', label: '📊 Resumen en Vivo' },
          { key: 'settings', label: '📲 Destinatarios WhatsApp' }
        ].map(t => (
          <button
            key={t.key}
            onClick={() => setActiveTab(t.key)}
            style={{
              padding: '10px 18px',
              border: 'none',
              borderBottom: activeTab === t.key ? '3px solid var(--accent)' : '3px solid transparent',
              background: 'none',
              fontWeight: activeTab === t.key ? 700 : 500,
              color: activeTab === t.key ? 'var(--accent)' : 'var(--text-soft)',
              cursor: 'pointer',
              whiteSpace: 'nowrap'
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB 1: PRODUCTOS Y CATÁLOGOS DE PRECIOS */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'products' && (
        <div>
          {/* Barra de Acciones de Productos */}
          <div style={{ 
            display: 'flex', 
            justifyContent: 'space-between', 
            alignItems: 'center', 
            flexWrap: 'wrap', 
            gap: 12, 
            marginBottom: 16,
            background: '#ffffff',
            padding: 14,
            borderRadius: 12,
            boxShadow: '0 2px 8px rgba(0,0,0,0.04)'
          }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', flex: 1 }}>
              <input
                type="text"
                placeholder="🔍 Buscar por nombre o código de barras..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                style={{ minWidth: 240, padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
              />

              <select
                value={selectedCategory}
                onChange={e => setSelectedCategory(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
              >
                <option value="">Todas las categorías</option>
                {categories.map(c => <option key={c} value={c}>{c}</option>)}
              </select>

              <select
                value={selectedListFilter}
                onChange={e => setSelectedListFilter(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#f8fafc' }}
              >
                <option value="">Lista Base (Precio General)</option>
                {priceLists.map(pl => (
                  <option key={pl.id} value={pl.id}>Precios: {pl.name}</option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button onClick={() => openProductForm()} className="btn-primary" style={{ padding: '8px 14px' }}>
                + Nuevo Producto
              </button>
              <button onClick={handleDownloadTemplate} className="btn-outline" style={{ padding: '8px 14px' }}>
                📥 Descargar Plantilla Excel
              </button>
              <button onClick={() => { setImportReport(null); setShowImportModal(true) }} className="btn-outline" style={{ padding: '8px 14px' }}>
                📤 Importar Catálogo Excel
              </button>
            </div>
          </div>

          {/* Grilla de Productos */}
          {loading ? (
            <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-soft)' }}>Cargando catálogo...</div>
          ) : products.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 50, background: '#fff', borderRadius: 12 }}>
              <h3>No hay productos registrados</h3>
              <p style={{ color: 'var(--text-soft)' }}>
                Crea tu primer producto manualmente o descarga e importa la plantilla de Excel.
              </p>
              <button onClick={() => openProductForm()} className="btn-primary" style={{ marginTop: 10 }}>
                Crear Producto
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 16 }}>
              {products.map(prod => (
                <div
                  key={prod.id}
                  style={{
                    background: '#ffffff',
                    borderRadius: 12,
                    border: '1px solid #e2e8f0',
                    padding: 16,
                    boxShadow: '0 2px 6px rgba(0,0,0,0.03)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between'
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <span style={{ fontSize: 11, background: '#f1f5f9', color: '#475569', padding: '2px 8px', borderRadius: 6, fontWeight: 600 }}>
                        {prod.category}
                      </span>
                      {prod.is_recipe && (
                        <span style={{ fontSize: 11, background: '#ede9fe', color: '#6d28d9', padding: '2px 8px', borderRadius: 6, fontWeight: 600 }}>
                          🧪 Receta
                        </span>
                      )}
                    </div>

                    <h4 style={{ margin: '10px 0 6px 0', fontSize: 16, color: '#0f172a' }}>{prod.name}</h4>
                    
                    {prod.barcode && (
                      <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span>🏷️</span> <code>{prod.barcode}</code>
                      </div>
                    )}

                    <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent)', margin: '8px 0' }}>
                      {formatMoney(prod.effective_price_cents)}
                    </div>
                  </div>

                  <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: 10, marginTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontSize: 12 }}>
                      <span style={{ color: prod.stock_current <= prod.stock_minimum_alert ? '#dc2626' : '#16a34a', fontWeight: 600 }}>
                        Stock: {prod.stock_current} und
                      </span>
                    </div>
                    <button
                      onClick={() => openProductForm(prod)}
                      style={{ background: 'none', border: '1px solid #cbd5e1', borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer' }}
                    >
                      ✏️ Editar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB 2: LISTAS DE PRECIOS */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'lists' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>Listas de Precios y Catálogos</h3>
              <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 14 }}>
                Crea listas especiales (ej. Happy Hour, VIP, Preventa) y asigna precios diferenciados.
              </p>
            </div>
            <button onClick={() => setShowListModal(true)} className="btn-primary" style={{ padding: '8px 16px' }}>
              + Crear Lista de Precios
            </button>
          </div>

          <div style={{ background: '#fff', borderRadius: 12, overflowX: 'auto', boxShadow: '0 2px 8px rgba(0,0,0,0.04)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 14 }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
                  <th style={{ padding: '12px 16px' }}>Nombre</th>
                  <th style={{ padding: '12px 16px' }}>Vigencia Desde</th>
                  <th style={{ padding: '12px 16px' }}>Vigencia Hasta</th>
                  <th style={{ padding: '12px 16px' }}>Estado</th>
                  <th style={{ padding: '12px 16px', textAlign: 'right' }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {priceLists.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>
                      No hay listas de precios especiales registradas. Todos los productos usan la lista base.
                    </td>
                  </tr>
                ) : (
                  priceLists.map(pl => (
                    <tr key={pl.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '12px 16px', fontWeight: 600 }}>{pl.name}</td>
                      <td style={{ padding: '12px 16px', color: '#64748b' }}>
                        {pl.valid_from ? new Date(pl.valid_from).toLocaleString('es-CO', { timeZone: 'America/Bogota' }) : 'Permanente'}
                      </td>
                      <td style={{ padding: '12px 16px', color: '#64748b' }}>
                        {pl.valid_until ? new Date(pl.valid_until).toLocaleString('es-CO', { timeZone: 'America/Bogota' }) : 'Permanente'}
                      </td>
                      <td style={{ padding: '12px 16px' }}>
                        <span style={{ 
                          padding: '3px 8px', 
                          borderRadius: 6, 
                          fontSize: 12, 
                          fontWeight: 600,
                          background: pl.is_active ? '#dcfce7' : '#fee2e2',
                          color: pl.is_active ? '#15803d' : '#991b1b'
                        }}>
                          {pl.is_active ? 'Activa' : 'Inactiva'}
                        </span>
                      </td>
                      <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                        <button
                          onClick={() => { setSelectedListFilter(String(pl.id)); setActiveTab('products') }}
                          style={{ marginRight: 8, padding: '4px 10px', fontSize: 12, background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer' }}
                        >
                          Ver Productos
                        </button>
                        <button
                          onClick={() => handleDeletePriceList(pl.id)}
                          style={{ padding: '4px 10px', fontSize: 12, background: '#fee2e2', color: '#991b1b', border: 'none', borderRadius: 6, cursor: 'pointer' }}
                        >
                          Eliminar
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB 3: INSUMOS Y RECETAS */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'ingredients' && (
        <div>
          <div style={{ marginBottom: 16 }}>
            <h3 style={{ margin: 0 }}>Materias Primas e Insumos de Barra</h3>
            <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 14 }}>
              Cuando se vende un cóctel elaborado, el POS descuenta automáticamente las porciones de sus insumos.
            </p>
          </div>

          <div style={{ background: '#fff', borderRadius: 12, overflowX: 'auto', boxShadow: '0 2px 8px rgba(0,0,0,0.04)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 14 }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
                  <th style={{ padding: '12px 16px' }}>Insumo</th>
                  <th style={{ padding: '12px 16px' }}>Unidad de Medida</th>
                  <th style={{ padding: '12px 16px' }}>Stock Actual</th>
                  <th style={{ padding: '12px 16px' }}>Alerta Mínima</th>
                  <th style={{ padding: '12px 16px' }}>Costo Aprox.</th>
                </tr>
              </thead>
              <tbody>
                {ingredients.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>
                      No hay insumos registrados. Sube la plantilla de Excel con la hoja "Insumos" completa.
                    </td>
                  </tr>
                ) : (
                  ingredients.map(ing => {
                    const isLow = Number(ing.stock_current) <= Number(ing.stock_minimum_alert)
                    return (
                      <tr key={ing.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '12px 16px', fontWeight: 600 }}>{ing.name}</td>
                        <td style={{ padding: '12px 16px' }}>{ing.unit}</td>
                        <td style={{ padding: '12px 16px' }}>
                          <span style={{ 
                            padding: '2px 8px', 
                            borderRadius: 8, 
                            background: isLow ? '#fee2e2' : '#f0fdf4',
                            color: isLow ? '#991b1b' : '#166534',
                            fontWeight: isLow ? 700 : 500
                          }}>
                            {Number(ing.stock_current).toFixed(2)} {ing.unit} {isLow ? '⚠️ Crítico' : ''}
                          </span>
                        </td>
                        <td style={{ padding: '12px 16px', color: '#64748b' }}>
                          {Number(ing.stock_minimum_alert).toFixed(2)} {ing.unit}
                        </td>
                        <td style={{ padding: '12px 16px' }}>
                          {formatMoney(ing.cost_cents)}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB: MESEROS E INFORMES DE VENTAS POR MESERO */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'waiters' && (
        <div>
          {/* Encabezado y toggle obligatorio */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            background: '#fff',
            border: '1px solid #e2e8f0',
            borderRadius: 12,
            padding: 16,
            marginBottom: 18
          }}>
            <div>
              <h3 style={{ margin: 0 }}>🤵 Meseros y Ventas por Mesero</h3>
              <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 13 }}>
                Gestiona los meseros del evento, define si son obligatorios al vender y consulta los reportes general y detallado.
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 8,
                border: `1px solid ${requireWaiterOnSale ? '#7c3aed' : '#cbd5e1'}`,
                background: requireWaiterOnSale ? '#f5f3ff' : '#f8fafc',
                color: requireWaiterOnSale ? '#5b21b6' : '#334155',
                fontSize: 13,
                fontWeight: 600,
                cursor: togglingRequireWaiter ? 'wait' : 'pointer'
              }}>
                <input
                  type="checkbox"
                  checked={requireWaiterOnSale}
                  disabled={togglingRequireWaiter}
                  onChange={e => handleToggleRequireWaiter(e.target.checked)}
                  style={{ width: 16, height: 16 }}
                />
                <span>Exigir mesero obligatorio en cada venta</span>
              </label>

              <button
                onClick={() => loadWaiterReport()}
                disabled={loadingWaiterReport}
                className="btn-outline"
                style={{ padding: '8px 14px', fontSize: 13 }}
              >
                {loadingWaiterReport ? 'Actualizando...' : '🔄 Actualizar Informes'}
              </button>

              <button
                onClick={() => openWaiterModal(null)}
                className="btn-primary"
                style={{ padding: '8px 16px', fontSize: 13 }}
              >
                + Nuevo Mesero
              </button>
            </div>
          </div>

          {/* Lista de Meseros */}
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto', marginBottom: 24 }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14, color: '#0f172a' }}>Equipo de Meseros ({waiters.length})</strong>
              <span style={{ fontSize: 12, color: '#64748b' }}>
                También puedes cargarlos masivamente desde la hoja <code>Meseros</code> del Excel.
              </span>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
                  <th style={{ padding: '10px 14px' }}>Nombre</th>
                  <th style={{ padding: '10px 14px' }}>Código</th>
                  <th style={{ padding: '10px 14px' }}>Teléfono</th>
                  <th style={{ padding: '10px 14px' }}>Estado</th>
                  <th style={{ padding: '10px 14px', textAlign: 'right' }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {waiters.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 20, textAlign: 'center', color: '#94a3b8' }}>
                      Aún no hay meseros registrados para este evento. Crea uno o impórtalos desde Excel.
                    </td>
                  </tr>
                ) : (
                  waiters.map(w => (
                    <tr key={w.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '10px 14px', fontWeight: 600, color: '#0f172a' }}>{w.name}</td>
                      <td style={{ padding: '10px 14px', color: '#475569' }}>{w.code || '-'}</td>
                      <td style={{ padding: '10px 14px', color: '#475569' }}>{w.phone || '-'}</td>
                      <td style={{ padding: '10px 14px' }}>
                        <span style={{
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontSize: 11,
                          fontWeight: 700,
                          background: w.is_active ? '#dcfce7' : '#fee2e2',
                          color: w.is_active ? '#15803d' : '#991b1b'
                        }}>
                          {w.is_active ? 'Activo' : 'Inactivo'}
                        </span>
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          onClick={() => openWaiterModal(w)}
                          style={{ marginRight: 6, padding: '4px 10px', fontSize: 12, background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer' }}
                        >
                          ✏️ Editar
                        </button>
                        <button
                          onClick={() => handleToggleWaiterActive(w)}
                          style={{ marginRight: 6, padding: '4px 10px', fontSize: 12, background: w.is_active ? '#fef3c7' : '#dcfce7', color: w.is_active ? '#92400e' : '#166534', border: 'none', borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}
                        >
                          {w.is_active ? 'Desactivar' : 'Activar'}
                        </button>
                        <button
                          onClick={() => handleDeleteWaiter(w)}
                          style={{ padding: '4px 10px', fontSize: 12, background: '#fee2e2', color: '#991b1b', border: 'none', borderRadius: 6, cursor: 'pointer' }}
                        >
                          Eliminar
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* KPIs rápidos del informe */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, marginBottom: 16 }}>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, color: '#64748b' }}>Meseros Activos</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: '#4c1d95', marginTop: 4 }}>
                {waiters.filter(w => w.is_active).length}
              </div>
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, color: '#64748b' }}>Total Ventas (tx)</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: '#0f172a', marginTop: 4 }}>
                {waiterReport?.totals?.transactionsCount || 0}
              </div>
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, color: '#64748b' }}>Unidades Vendidas</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: '#0284c7', marginTop: 4 }}>
                {waiterReport?.totals?.totalUnits || 0}
              </div>
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, padding: 14 }}>
              <div style={{ fontSize: 12, color: '#64748b' }}>Total Recaudado</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: '#059669', marginTop: 4 }}>
                {formatCop(waiterReport?.totals?.totalSalesCop || 0)}
              </div>
            </div>
          </div>

          {/* Selector de vista General / Detallado */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={() => setWaiterReportView('general')}
                style={{
                  padding: '8px 14px',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  background: waiterReportView === 'general' ? '#4c1d95' : '#fff',
                  color: waiterReportView === 'general' ? '#fff' : '#334155',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                📊 Informe General por Mesero
              </button>
              <button
                onClick={() => setWaiterReportView('detailed')}
                style={{
                  padding: '8px 14px',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  background: waiterReportView === 'detailed' ? '#4c1d95' : '#fff',
                  color: waiterReportView === 'detailed' ? '#fff' : '#334155',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                🧾 Informe Detallado de Ventas
              </button>
            </div>

            {waiterReportView === 'detailed' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13, color: '#475569', fontWeight: 600 }}>Filtrar mesero:</span>
                <select
                  value={waiterReportFilter}
                  onChange={e => {
                    const val = e.target.value
                    setWaiterReportFilter(val)
                    loadWaiterReport(val)
                  }}
                  style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
                >
                  <option value="">Todos los meseros</option>
                  {waiters.map(w => (
                    <option key={w.id} value={String(w.id)}>
                      {w.code ? `[${w.code}] ` : ''}{w.name}
                    </option>
                  ))}
                  <option value="unassigned">Sin mesero asignado</option>
                </select>
              </div>
            )}
          </div>

          {/* Vista: INFORME GENERAL */}
          {waiterReportView === 'general' && (
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13, minWidth: 860 }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
                    <th style={{ padding: '10px 14px' }}>Mesero</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}># Ventas</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Unidades</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Efectivo</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Tarjeta</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Transferencia</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>RFID</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Total Vendido</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {!(waiterReport?.general || []).length ? (
                    <tr>
                      <td colSpan={9} style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>
                        No hay datos de ventas por mesero aún.
                      </td>
                    </tr>
                  ) : (
                    waiterReport.general.map(row => (
                      <tr key={row.waiter_id === null ? 'unassigned' : row.waiter_id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px 14px', fontWeight: 600 }}>
                          {row.waiter_name}
                          {row.waiter_code && (
                            <span style={{ marginLeft: 6, fontSize: 11, color: '#64748b', background: '#f1f5f9', padding: '1px 6px', borderRadius: 4 }}>
                              {row.waiter_code}
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right' }}>{row.transactions_count}</td>
                        <td style={{ padding: '10px 14px', textAlign: 'right' }}>{row.total_units}</td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', color: '#475569' }}>
                          {formatCop(row.sales_by_method?.EFECTIVO || 0)}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', color: '#475569' }}>
                          {formatCop(row.sales_by_method?.TARJETA || 0)}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', color: '#475569' }}>
                          {formatCop(row.sales_by_method?.TRANSFERENCIA || 0)}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', color: '#475569' }}>
                          {formatCop(row.sales_by_method?.RFID_CASHLESS || 0)}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 800, color: '#059669' }}>
                          {formatCop(row.total_sales_cop)}
                        </td>
                        <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                          <button
                            onClick={() => {
                              const nextFilter = row.waiter_id === null ? 'unassigned' : String(row.waiter_id)
                              setWaiterReportFilter(nextFilter)
                              setWaiterReportView('detailed')
                              loadWaiterReport(nextFilter)
                            }}
                            style={{ padding: '4px 10px', fontSize: 12, background: '#f5f3ff', color: '#5b21b6', border: '1px solid #ddd6fe', borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}
                          >
                            Ver detalle →
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Vista: INFORME DETALLADO */}
          {waiterReportView === 'detailed' && (
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12, minWidth: 940 }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
                    <th style={{ padding: '10px 12px' }}># Venta</th>
                    <th style={{ padding: '10px 12px' }}>Fecha / Hora (CO)</th>
                    <th style={{ padding: '10px 12px' }}>Mesero</th>
                    <th style={{ padding: '10px 12px' }}>Caja / Cajero</th>
                    <th style={{ padding: '10px 12px' }}>Productos</th>
                    <th style={{ padding: '10px 12px' }}>Forma(s) de Pago</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {!(waiterReport?.detailed || []).length ? (
                    <tr>
                      <td colSpan={7} style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>
                        No hay ventas registradas para el filtro seleccionado.
                      </td>
                    </tr>
                  ) : (
                    waiterReport.detailed.map(sale => (
                      <tr key={sale.sale_id} style={{ borderBottom: '1px solid #f1f5f9', verticalAlign: 'top' }}>
                        <td style={{ padding: '10px 12px', fontWeight: 700, color: '#334155' }}>#{sale.sale_id}</td>
                        <td style={{ padding: '10px 12px', color: '#475569', whiteSpace: 'nowrap' }}>
                          {sale.created_at
                            ? new Date(sale.created_at).toLocaleString('es-CO', { timeZone: 'America/Bogota' })
                            : '-'}
                        </td>
                        <td style={{ padding: '10px 12px', fontWeight: 600 }}>
                          {sale.waiter_name}
                          {sale.waiter_code && (
                            <span style={{ marginLeft: 4, fontSize: 10, color: '#64748b' }}>({sale.waiter_code})</span>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px', color: '#475569' }}>
                          <div>{sale.register_name}</div>
                          <div style={{ fontSize: 11, color: '#94a3b8' }}>{sale.cashier_name}</div>
                        </td>
                        <td style={{ padding: '10px 12px', color: '#334155' }}>
                          {(sale.items || []).map((it, idx) => (
                            <div key={idx} style={{ fontSize: 11.5 }}>
                              {it.quantity}× {it.product_name}
                              <span style={{ color: '#94a3b8' }}> ({formatCop(it.subtotal_cop)})</span>
                            </div>
                          ))}
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          {(sale.payments || []).map((p, idx) => (
                            <div key={idx} style={{ fontSize: 11.5, color: '#334155' }}>
                              <span style={{ fontWeight: 600 }}>{p.payment_method}</span>
                              {sale.payments.length > 1 && `: ${formatCop(p.amount_cop)}`}
                            </div>
                          ))}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 800, color: '#059669', whiteSpace: 'nowrap' }}>
                          {formatCop(sale.total_cop)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB 4: CONTROL DE CAJAS Y ARQUEOS */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'registers' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>Cajas Registradoras de Barra</h3>
              <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 14 }}>
                Control de apertura, saldo en efectivo, cajero responsable y arqueo preventivo.
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={handleRefreshRegisters}
                disabled={refreshingRegisters}
                className="btn-outline"
                style={{ padding: '8px 14px', fontSize: 13 }}
              >
                {refreshingRegisters ? 'Actualizando...' : '🔄 Actualizar'}
              </button>
              <button onClick={() => setShowRegisterModal(true)} className="btn-primary" style={{ padding: '8px 16px' }}>
                + Crear Nueva Caja
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))', gap: 16 }}>
            {registers.map(reg => (
              <div key={reg.id} style={{ background: '#fff', borderRadius: 12, padding: 14, minWidth: 0, boxSizing: 'border-box', border: '1px solid #e2e8f0', boxShadow: '0 2px 6px rgba(0,0,0,0.03)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  <h4 style={{ margin: 0, fontSize: 18, color: '#0f172a', minWidth: 0, wordBreak: 'break-word' }}>{reg.name}</h4>
                  <span style={{ 
                    padding: '3px 10px', 
                    borderRadius: 12, 
                    fontSize: 12, 
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    background: reg.is_open ? '#dcfce7' : '#f3f4f6',
                    color: reg.is_open ? '#15803d' : '#64748b'
                  }}>
                    {reg.is_open ? '🟢 ABIERTA' : '🔴 CERRADA'}
                  </span>
                </div>

                <p style={{ fontSize: 13, color: '#64748b', margin: '4px 0' }}>
                  <strong>Ubicación:</strong> {reg.location || 'Barra General'}
                </p>

                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, margin: '8px 0' }}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', whiteSpace: 'nowrap' }}>
                    🏭 Bodega:
                  </label>
                  <select
                    value={reg.warehouse_id || ''}
                    onChange={async (e) => {
                      const nextWh = e.target.value ? Number(e.target.value) : null
                      try {
                        await api.patch(`/api/pos/cash-registers/${reg.id}/warehouse`, { warehouseId: nextWh })
                        loadData()
                      } catch (err) {
                        alert(err.response?.data?.message || 'No se pudo asignar la bodega a la caja.')
                      }
                    }}
                    style={{ flex: 1, minWidth: 0, maxWidth: '100%', boxSizing: 'border-box', padding: '5px 8px', fontSize: 12, borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff' }}
                  >
                    <option value="">Inventario global (sin bodega)</option>
                    {warehouses.map(w => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                </div>

                <div style={{ background: '#f8fafc', padding: 12, borderRadius: 8, margin: '12px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
                    <span style={{ color: '#64748b' }}>Saldo actual en efectivo:</span>
                    <strong style={{ fontSize: 16, color: '#0f172a' }}>{formatMoney(reg.current_balance_cents)}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 12, marginTop: 4 }}>
                    <span style={{ color: '#94a3b8' }}>Base inicial:</span>
                    <span>{formatMoney(reg.opening_balance_cents)}</span>
                  </div>

                  {/* Ventas del turno por forma de pago */}
                  <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid #e2e8f0' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>
                      <span>Ventas del turno ({reg.shift_transactions_count || 0} tx)</span>
                      <span style={{ color: '#059669' }}>{formatMoney(reg.shift_total_sales_cents || 0)}</span>
                    </div>
                    {Object.entries(reg.shift_sales_by_method || {}).length === 0 ? (
                      <div style={{ fontSize: 11, color: '#94a3b8' }}>Sin ventas en este turno</div>
                    ) : (
                      <div style={{ display: 'grid', gap: 2, fontSize: 12, color: '#475569' }}>
                        {Object.entries(reg.shift_sales_by_method).map(([method, info]) => (
                          <div key={method} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                            <span>• {method} ({info?.txCount || 0})</span>
                            <strong>{formatMoney(info?.totalCents || 0)}</strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Responsables de Caja */}
                <div style={{ marginBottom: 12, padding: 10, background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 6 }}>
                    👤 Responsables autorizados ({(reg.assigned_users || []).length})
                  </div>
                  {(reg.assigned_users || []).length === 0 ? (
                    <div style={{ fontSize: 11, color: '#64748b', marginBottom: 8 }}>
                      Sin restricción: cualquier usuario POS autorizado puede operar esta caja.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                      {reg.assigned_users.map(u => (
                        <span
                          key={u.user_id}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: '#e0e7ff',
                            color: '#1e40af',
                            fontSize: 11,
                            fontWeight: 600
                          }}
                        >
                          {u.name || u.email}
                          <button
                            type="button"
                            onClick={() => handleRemoveRegisterUser(reg.id, u.user_id)}
                            title="Quitar responsable"
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: '#1e40af',
                              cursor: 'pointer',
                              fontWeight: 700,
                              padding: 0,
                              lineHeight: 1
                            }}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <input
                      type="email"
                      placeholder="Correo del responsable..."
                      value={registerUserEmails[reg.id] || ''}
                      onChange={e => setRegisterUserEmails(prev => ({ ...prev, [reg.id]: e.target.value }))}
                      style={{ flex: '1 1 150px', minWidth: 0, boxSizing: 'border-box', padding: '6px 8px', fontSize: 12, borderRadius: 6, border: '1px solid #cbd5e1' }}
                    />
                    <button
                      type="button"
                      className="btn-outline"
                      disabled={assigningRegId === reg.id}
                      onClick={() => handleAddRegisterUser(reg.id)}
                      style={{ padding: '6px 10px', fontSize: 12, flexShrink: 0, whiteSpace: 'nowrap' }}
                    >
                      {assigningRegId === reg.id ? '...' : '+ Asignar'}
                    </button>
                  </div>
                </div>

                {reg.is_open ? (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      onClick={() => {
                        const reported = prompt('Arqueo preventivo de caja:\nIngresa el monto de efectivo físicamente contado (COP):')
                        if (reported === null || reported.trim() === '') return
                        api.post('/api/pos/session/close', {
                          cashRegisterId: reg.id,
                          physicalCashReportedCop: Number(reported),
                          isPreventive: true,
                          notes: 'Auditoría preventiva en vivo'
                        }).then(r => {
                          const s = r.data.summary || {}
                          const diff = s.differenceCop || 0
                          const methodsText = Object.entries(s.salesByMethod || {})
                            .map(([m, info]) => `  • ${m}: ${formatCop(info?.totalCop ?? Math.round(Number(info || 0) / 100))} (${info?.txCount ?? '-'} tx)`)
                            .join('\n')
                          alert(`🔍 Arqueo registrado (#${r.data.closingId})\n- Ventas del turno: ${formatCop(s.totalSalesCop)} (${s.transactionsCount || 0} tx)${methodsText ? '\n' + methodsText : ''}\n- Efectivo esperado: ${formatCop(s.expectedCashCop)}\n- Efectivo contado: ${formatCop(s.reportedCashCop)}\n- Diferencia: ${formatCop(diff)} (${s.status || (diff === 0 ? 'CUADRADO' : diff > 0 ? 'SOBRANTE' : 'FALTANTE')})`)
                          loadData()
                        }).catch(e => alert(e.response?.data?.message || e.message))
                      }}
                      className="btn-outline"
                      style={{ flex: 1, minWidth: 120, padding: '8px', fontSize: 13 }}
                    >
                      🔍 Arqueo Rápido
                    </button>
                    <button
                      onClick={() => {
                        const reported = prompt('Cierre formal de turno:\nIngresa el efectivo final contado en caja (COP):')
                        if (reported === null || reported.trim() === '') return
                        api.post('/api/pos/session/close', {
                          cashRegisterId: reg.id,
                          physicalCashReportedCop: Number(reported),
                          isPreventive: false,
                          notes: 'Cierre de turno de barra'
                        }).then(r => {
                          const s = r.data.summary || {}
                          const diff = s.differenceCop || 0
                          const methodsText = Object.entries(s.salesByMethod || {})
                            .map(([m, info]) => `  • ${m}: ${formatCop(info?.totalCop ?? Math.round(Number(info || 0) / 100))} (${info?.txCount ?? '-'} tx)`)
                            .join('\n')
                          alert(`✅ Turno cerrado con éxito (Registro #${r.data.closingId})\n- Ventas del turno: ${formatCop(s.totalSalesCop)} (${s.transactionsCount || 0} tx)${methodsText ? '\n' + methodsText : ''}\n- Efectivo esperado: ${formatCop(s.expectedCashCop)}\n- Efectivo entregado: ${formatCop(s.reportedCashCop)}\n- Diferencia: ${formatCop(diff)} (${s.status || (diff === 0 ? 'CUADRADO' : diff > 0 ? 'SOBRANTE' : 'FALTANTE')})`)
                          loadData()
                        }).catch(e => alert(e.response?.data?.message || e.message))
                      }}
                      style={{ flex: 1, minWidth: 120, padding: '8px', fontSize: 13, background: '#fee2e2', color: '#991b1b', border: 'none', borderRadius: 8, fontWeight: 600, cursor: 'pointer' }}
                    >
                      🔒 Cerrar Caja
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => { setSelectedReg(reg); setOpenCashModal(true) }}
                    className="btn-primary"
                    style={{ width: '100%', padding: '8px', fontSize: 13 }}
                  >
                    🔓 Abrir Caja con Base
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Historial de Cierres y Arqueos */}
          <div style={{ marginTop: 28 }}>
            <h3 style={{ margin: '0 0 12px 0' }}>📋 Historial de Cierres y Arqueos</h3>
            {closings.length === 0 ? (
              <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 18, color: '#64748b', fontSize: 13 }}>
                Aún no hay cierres ni arqueos registrados para este evento.
              </div>
            ) : (
              <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, maxWidth: '100%', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, minWidth: 920 }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
                      <th style={{ padding: '10px 12px' }}>#</th>
                      <th style={{ padding: '10px 12px' }}>Fecha / Hora</th>
                      <th style={{ padding: '10px 12px' }}>Caja</th>
                      <th style={{ padding: '10px 12px' }}>Tipo</th>
                      <th style={{ padding: '10px 12px' }}>Responsable</th>
                      <th style={{ padding: '10px 12px' }}>Ventas</th>
                      <th style={{ padding: '10px 12px' }}>Por Forma de Pago</th>
                      <th style={{ padding: '10px 12px' }}>Base</th>
                      <th style={{ padding: '10px 12px' }}>Esperado</th>
                      <th style={{ padding: '10px 12px' }}>Entregado</th>
                      <th style={{ padding: '10px 12px' }}>Diferencia</th>
                      <th style={{ padding: '10px 12px' }}>Observaciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {closings.map(c => {
                      const diffCents = Number(c.difference_cents || 0)
                      const status = c.status || (diffCents === 0 ? 'CUADRADO' : diffCents > 0 ? 'SOBRANTE' : 'FALTANTE')
                      const statusColor = status === 'CUADRADO' ? '#15803d' : (status === 'SOBRANTE' ? '#1d4ed8' : '#b91c1c')
                      const statusBg = status === 'CUADRADO' ? '#dcfce7' : (status === 'SOBRANTE' ? '#dbeafe' : '#fee2e2')
                      const methods = c.sales_by_method || {}
                      const methodEntries = Object.entries(methods)

                      return (
                        <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9', verticalAlign: 'top' }}>
                          <td style={{ padding: '10px 12px', fontWeight: 700 }}>#{c.id}</td>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>
                            {c.closed_at ? new Date(c.closed_at).toLocaleString('es-CO') : '—'}
                          </td>
                          <td style={{ padding: '10px 12px', fontWeight: 600 }}>{c.register_name || `Caja #${c.cash_register_id}`}</td>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>
                            {c.is_preventive ? '🔍 Arqueo' : '🔒 Cierre'}
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <div>{c.closed_by_name || c.closed_by_email || '—'}</div>
                            {c.closed_by_name && c.closed_by_email && (
                              <div style={{ color: '#64748b', fontSize: 11 }}>{c.closed_by_email}</div>
                            )}
                          </td>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>
                            <strong>{formatMoney(c.total_sales_cents)}</strong>
                            <div style={{ color: '#64748b', fontSize: 11 }}>{c.transactions_count || 0} tx</div>
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            {methodEntries.length === 0 ? (
                              <span style={{ color: '#94a3b8' }}>Sin ventas</span>
                            ) : (
                              methodEntries.map(([m, info]) => {
                                const valCents = typeof info === 'object' && info !== null ? info.totalCents : Number(info || 0)
                                const tx = typeof info === 'object' && info !== null ? info.txCount : null
                                return (
                                  <div key={m} style={{ whiteSpace: 'nowrap' }}>
                                    <strong>{m}:</strong> {formatMoney(valCents)}{tx !== null ? ` (${tx})` : ''}
                                  </div>
                                )
                              })
                            )}
                          </td>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>{formatMoney(c.opening_balance_cents)}</td>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>{formatMoney(c.expected_cash_cents)}</td>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap', fontWeight: 700 }}>{formatMoney(c.reported_cash_cents)}</td>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>
                            <span style={{ background: statusBg, color: statusColor, padding: '2px 8px', borderRadius: 999, fontWeight: 700, fontSize: 11, display: 'inline-block' }}>
                              {formatMoney(diffCents)} · {status}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', maxWidth: 200, color: '#475569' }}>{c.notes || '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB: BODEGAS E INVENTARIO POR BODEGA */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'warehouses' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>Bodegas e Inventario por Bodega</h3>
              <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 14 }}>
                Crea bodegas, asigna el stock de cada producto y vincula una bodega a cada caja registradora.
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 8,
                border: `1px solid ${allowNegativeStock ? '#d97706' : '#cbd5e1'}`,
                background: allowNegativeStock ? '#fffbeb' : '#f8fafc',
                color: allowNegativeStock ? '#92400e' : '#334155',
                fontSize: 13,
                fontWeight: 600,
                maxWidth: '100%',
                boxSizing: 'border-box',
                cursor: togglingAllowNegativeStock ? 'wait' : 'pointer'
              }}>
                <input
                  type="checkbox"
                  checked={allowNegativeStock}
                  disabled={togglingAllowNegativeStock}
                  onChange={e => handleToggleAllowNegativeStock(e.target.checked)}
                  style={{ width: 16, height: 16 }}
                />
                <span>Permitir ventas sin stock (stock negativo)</span>
              </label>

              <button
                type="button"
                onClick={() => setShowWarehouseModal(true)}
                className="btn-primary"
                style={{ padding: '8px 16px' }}
              >
                + Nueva Bodega
              </button>
            </div>
          </div>

          {warehouses.length === 0 ? (
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 24, textAlign: 'center', color: '#64748b' }}>
              Aún no hay bodegas creadas para este evento. Crea una bodega o cárgalas desde la hoja <strong>Bodegas</strong> del importador Excel.
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))', gap: 16 }}>
              {warehouses.map(wh => {
                const addState = whAddForm[wh.id] || { productId: '', stockCurrent: '' }
                return (
                  <div key={wh.id} style={{ background: '#fff', borderRadius: 12, padding: 14, minWidth: 0, boxSizing: 'border-box', border: '1px solid #e2e8f0', boxShadow: '0 2px 6px rgba(0,0,0,0.03)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                      <h4 style={{ margin: 0, fontSize: 17, color: '#0f172a', minWidth: 0, wordBreak: 'break-word' }}>🏭 {wh.name}</h4>
                      <span style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: '#e0e7ff', color: '#3730a3', whiteSpace: 'nowrap', flexShrink: 0 }}>
                        {wh.total_units || 0} und
                      </span>
                    </div>
                    <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 12px 0' }}>
                      <strong>Ubicación:</strong> {wh.location || 'Sin ubicación'}
                    </p>

                    <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, marginBottom: 12 }}>
                      {(wh.items || []).length === 0 ? (
                        <div style={{ padding: 12, fontSize: 12, color: '#94a3b8', textAlign: 'center' }}>
                          Sin productos asignados a esta bodega.
                        </div>
                      ) : (
                        wh.items.map(it => {
                          const editKey = `${wh.id}_${it.product_id}`
                          const editVal = whStockEdits[editKey] !== undefined ? whStockEdits[editKey] : String(it.stock_current)
                          return (
                            <div key={it.product_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '8px 10px', borderBottom: '1px solid #f1f5f9', fontSize: 12 }}>
                              <div style={{ flex: '1 1 110px', minWidth: 0 }}>
                                <div style={{ fontWeight: 600, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {it.product_name}
                                </div>
                                <div style={{ fontSize: 11, color: '#64748b' }}>{it.category || 'General'}</div>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                <input
                                  type="number"
                                  value={editVal}
                                  onChange={e => setWhStockEdits(prev => ({ ...prev, [editKey]: e.target.value }))}
                                  style={{ width: 64, boxSizing: 'border-box', padding: '4px 6px', borderRadius: 6, border: '1px solid #cbd5e1', textAlign: 'right', fontSize: 12 }}
                                />
                                <button
                                  type="button"
                                  className="btn-outline"
                                  disabled={whBusy === editKey}
                                  onClick={async () => {
                                    try {
                                      setWhBusy(editKey)
                                      await api.put(`/api/pos/warehouses/${wh.id}/stock`, {
                                        productId: it.product_id,
                                        stockCurrent: Number(editVal || 0)
                                      })
                                      await loadData()
                                    } catch (err) {
                                      alert(err.response?.data?.message || 'Error actualizando stock.')
                                    } finally {
                                      setWhBusy(null)
                                    }
                                  }}
                                  style={{ padding: '4px 8px', fontSize: 11, whiteSpace: 'nowrap', flexShrink: 0 }}
                                >
                                  {whBusy === editKey ? '...' : 'Guardar'}
                                </button>
                              </div>
                            </div>
                          )
                        })
                      )}
                    </div>

                    {/* Asignar producto a bodega */}
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <select
                        value={addState.productId}
                        onChange={e => setWhAddForm(prev => ({ ...prev, [wh.id]: { ...addState, productId: e.target.value } }))}
                        style={{ flex: '1 1 170px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: 12, borderRadius: 6, border: '1px solid #cbd5e1' }}
                      >
                        <option value="">Seleccionar producto...</option>
                        {products.filter(p => !p.is_recipe).map(p => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flex: '0 0 auto' }}>
                        <input
                          type="number"
                          placeholder="Stock"
                          value={addState.stockCurrent}
                          onChange={e => setWhAddForm(prev => ({ ...prev, [wh.id]: { ...addState, stockCurrent: e.target.value } }))}
                          style={{ width: 76, boxSizing: 'border-box', padding: '6px 8px', fontSize: 12, borderRadius: 6, border: '1px solid #cbd5e1', textAlign: 'right' }}
                        />
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={whBusy === `add_${wh.id}` || !addState.productId}
                          onClick={async () => {
                            try {
                              setWhBusy(`add_${wh.id}`)
                              await api.put(`/api/pos/warehouses/${wh.id}/stock`, {
                                productId: Number(addState.productId),
                                stockCurrent: Number(addState.stockCurrent || 0)
                              })
                              setWhAddForm(prev => ({ ...prev, [wh.id]: { productId: '', stockCurrent: '' } }))
                              await loadData()
                            } catch (err) {
                              alert(err.response?.data?.message || 'Error asignando stock.')
                            } finally {
                              setWhBusy(null)
                            }
                          }}
                          style={{ padding: '6px 10px', fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
                        >
                          {whBusy === `add_${wh.id}` ? '...' : '+ Asignar'}
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB 5: REPORTES Y AUDITORÍA EN TIEMPO REAL */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'reports' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>Resumen en Vivo</h3>
              {lastSummaryUpdate && (
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                  Última actualización: {lastSummaryUpdate.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn-primary"
              onClick={handleRefreshSummary}
              disabled={refreshingSummary}
              style={{ padding: '8px 16px', display: 'inline-flex', alignItems: 'center', gap: 6, cursor: refreshingSummary ? 'not-allowed' : 'pointer' }}
            >
              {refreshingSummary ? '🔄 Actualizando...' : '🔄 Actualizar'}
            </button>
          </div>
          {summary ? (
            <div>
              {/* Tarjetas Superiores de Métricas */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 16, marginBottom: 20 }}>
                <div style={{ background: '#fff', padding: 14, minWidth: 0, boxSizing: 'border-box', borderRadius: 12, border: '1px solid #e2e8f0' }}>
                  <div style={{ color: '#64748b', fontSize: 13 }}>Total Recaudado en Barra</div>
                  <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--accent)', marginTop: 6 }}>
                    {formatCop(summary.totalRevenueCop)}
                  </div>
                </div>

                <div style={{ background: '#fff', padding: 14, minWidth: 0, boxSizing: 'border-box', borderRadius: 12, border: '1px solid #e2e8f0' }}>
                  <div style={{ color: '#64748b', fontSize: 13 }}>Transacciones Registradas</div>
                  <div style={{ fontSize: 26, fontWeight: 800, color: '#0f172a', marginTop: 6 }}>
                    {summary.totalTransactions}
                  </div>
                </div>

                <div style={{ background: '#fff', padding: 14, minWidth: 0, boxSizing: 'border-box', borderRadius: 12, border: '1px solid #e2e8f0' }}>
                  <div style={{ color: '#64748b', fontSize: 13 }}>Ticket Promedio</div>
                  <div style={{ fontSize: 26, fontWeight: 800, color: '#059669', marginTop: 6 }}>
                    {summary.totalTransactions > 0 
                      ? formatCop(Math.round(summary.totalRevenueCop / summary.totalTransactions))
                      : '$0'}
                  </div>
                </div>
              </div>

              {/* Formas de Pago */}
              <div style={{ background: '#fff', padding: 16, boxSizing: 'border-box', borderRadius: 12, border: '1px solid #e2e8f0', marginBottom: 20 }}>
                <h4 style={{ margin: '0 0 16px 0', fontSize: 16 }}>Desglose por Formas de Pago</h4>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 145px), 1fr))', gap: 12 }}>
                  {Object.keys(summary.paymentBreakdown || {}).map(method => {
                    const data = summary.paymentBreakdown[method]
                    return (
                      <div key={method} style={{ background: '#f8fafc', padding: 14, minWidth: 0, boxSizing: 'border-box', borderRadius: 8, borderLeft: '4px solid var(--accent)' }}>
                        <div style={{ fontSize: 13, color: '#475569', fontWeight: 600 }}>{method}</div>
                        <div style={{ fontSize: 18, fontWeight: 700, marginTop: 4 }}>{formatCop(data.totalCop)}</div>
                        <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>{data.txCount} transacciones</div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Top Productos */}
              <div style={{ background: '#fff', padding: 16, boxSizing: 'border-box', borderRadius: 12, border: '1px solid #e2e8f0' }}>
                <h4 style={{ margin: '0 0 16px 0', fontSize: 16 }}>Top 10 Productos Más Vendidos</h4>
                <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 14 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid #e2e8f0', color: '#64748b' }}>
                        <th style={{ padding: '8px 0' }}>Producto</th>
                        <th style={{ padding: '8px 0', textAlign: 'center' }}>Unidades Vendidas</th>
                        <th style={{ padding: '8px 0', textAlign: 'right' }}>Recaudado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.topProducts?.map((tp, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 0', fontWeight: 600 }}>{tp.name}</td>
                          <td style={{ padding: '10px 0', textAlign: 'center' }}>{tp.unitsSold}</td>
                          <td style={{ padding: '10px 0', textAlign: 'right', fontWeight: 700 }}>{formatCop(tp.revenueCop)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Alertas de Stock Crítico y Predicción Proactiva */}
              <div style={{ background: '#fff', padding: 14, boxSizing: 'border-box', borderRadius: 12, border: '1px solid #e2e8f0', marginTop: 20 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                  <div>
                    <h4 style={{ margin: 0, fontSize: 16, color: '#991b1b', display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>🚨</span> Monitoreo de Stock y Predicción Próxima Hora
                    </h4>
                    <p style={{ margin: '4px 0 0 0', fontSize: 13, color: '#64748b' }}>
                      Cálculo en vivo de velocidad de ventas y reposición sugerida para evitar quiebres de barra.
                    </p>
                  </div>
                </div>

                {!summary.lowStockAlerts?.products?.length && !summary.lowStockAlerts?.ingredients?.length ? (
                  <div style={{ padding: 16, background: '#f0fdf4', color: '#166534', borderRadius: 8, fontSize: 14 }}>
                    ✅ Todos los productos e insumos tienen inventario suficiente sobre sus umbrales mínimos.
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 14 }}>
                    {summary.lowStockAlerts?.products?.map((prod) => (
                      <div key={prod.alert_key || `${prod.warehouse_id || 'global'}_${prod.id}`} style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: 12, minWidth: 0, boxSizing: 'border-box' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <strong style={{ fontSize: 15, color: '#991b1b', display: 'block', wordBreak: 'break-word' }}>{prod.name}</strong>
                            <span style={{
                              display: 'inline-block',
                              marginTop: 4,
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: 6,
                              background: prod.warehouse_name ? '#e0e7ff' : '#e2e8f0',
                              color: prod.warehouse_name ? '#3730a3' : '#334155'
                            }}>
                              {prod.warehouse_name ? `🏭 ${prod.warehouse_name}` : '🌐 Inventario General'}
                            </span>
                          </div>
                          <span style={{ fontSize: 11, background: '#fee2e2', color: '#b91c1c', padding: '2px 6px', borderRadius: 6, fontWeight: 700, whiteSpace: 'nowrap', flexShrink: 0 }}>
                            {prod.category || 'Barra'}
                          </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, marginTop: 10 }}>
                          <span style={{ color: '#64748b' }}>
                            {prod.warehouse_id ? 'Stock en bodega:' : 'Stock general:'}
                          </span>
                          <strong style={{ color: '#dc2626', whiteSpace: 'nowrap' }}>{prod.stock_current} und</strong>
                        </div>
                        {prod.warehouse_id && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, marginTop: 4 }}>
                            <span style={{ color: '#64748b' }}>Stock general del evento:</span>
                            <strong style={{ color: Number(prod.global_stock_current || 0) > Number(prod.stock_current || 0) ? '#0369a1' : '#475569', whiteSpace: 'nowrap' }}>
                              {prod.global_stock_current ?? prod.stock_current} und
                            </strong>
                          </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, marginTop: 4 }}>
                          <span style={{ color: '#64748b' }}>Umbral de alerta mínima:</span>
                          <span style={{ whiteSpace: 'nowrap' }}>{prod.stock_minimum_alert} und</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, marginTop: 4 }}>
                          <span style={{ color: '#64748b' }}>Ritmo de venta calculado:</span>
                          <span style={{ fontWeight: 600, color: '#1e293b', whiteSpace: 'nowrap' }}>{prod.prediction?.hourlyRunRate || 0} und / hora</span>
                        </div>
                        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed #fca5a5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                          <div>
                            <div style={{ fontSize: 11, color: '#7f1d1d', textTransform: 'uppercase', fontWeight: 700 }}>Sugerido Próxima Hora</div>
                            <div style={{ fontSize: 18, fontWeight: 800, color: '#991b1b' }}>
                              {prod.prediction?.suggestedNextHourStock || prod.stock_minimum_alert} und
                            </div>
                          </div>
                          <button
                            onClick={() => handleSendStockWhatsApp(prod)}
                            style={{
                              background: '#25D366',
                              color: '#fff',
                              border: 'none',
                              borderRadius: 8,
                              padding: '6px 12px',
                              fontSize: 12,
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              whiteSpace: 'nowrap',
                              flexShrink: 0
                            }}
                          >
                            📲 Alertar WhatsApp
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: 40, color: '#94a3b8' }}>
              No hay datos de ventas registrados para este evento aún.
            </div>
          )}
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* TAB 6: CONFIGURACIÓN & DESTINATARIOS DE ALERTAS WHATSAPP */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {activeTab === 'settings' && (
        <div>
          <div style={{ marginBottom: 20 }}>
            <h3 style={{ margin: 0, fontSize: 20, display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>📲</span> Destinatarios de Alertas y Notificaciones WhatsApp
            </h3>
            <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 14 }}>
              Configura los números de WhatsApp por rol operativo para que las alertas del evento se dirijan automáticamente a la persona responsable.
            </p>
          </div>

          <form onSubmit={handleSaveSettings}>
            {/* Tarjetas de Teléfonos por Rol */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 16, marginBottom: 24 }}>
              
              {/* 1. Teléfono General / Administrador */}
              <div style={{ background: '#fff', padding: 16, minWidth: 0, boxSizing: 'border-box', borderRadius: 14, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.03)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  <strong style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span>👑</span> Administrador / Principal
                  </strong>
                  <span style={{ fontSize: 11, background: '#f1f5f9', color: '#475569', padding: '2px 8px', borderRadius: 6, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    Respaldo General
                  </span>
                </div>
                <p style={{ fontSize: 13, color: '#64748b', margin: '0 0 14px 0' }}>
                  Recibe todas las alertas del evento o actúa como respaldo si algún rol no tiene un teléfono específico asignado.
                </p>
                {renderMultiPhoneEditor('whatsapp_general_phone', 'Ej: 3001234567', '#f1f5f9', '#334155')}
                <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => handleTestAlertFromSettings('pos_stock_low_alert', 'whatsapp_general_phone')}
                    disabled={testingAlert !== null}
                    style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', padding: '6px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600, color: '#334155' }}
                  >
                    {testingAlert === 'pos_stock_low_alert' ? 'Enviando...' : '🧪 Probar Envío'}
                  </button>
                </div>
              </div>

              {/* 2. Supervisor de Bodega / Inventario */}
              <div style={{ background: '#fff', padding: 16, minWidth: 0, boxSizing: 'border-box', borderRadius: 14, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.03)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  <strong style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 6, color: '#b91c1c' }}>
                    <span>📦</span> Supervisor de Bodega
                  </strong>
                  <span style={{ fontSize: 11, background: '#fee2e2', color: '#991b1b', padding: '2px 8px', borderRadius: 6, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    Stock & Insumos
                  </span>
                </div>
                <p style={{ fontSize: 13, color: '#64748b', margin: '0 0 14px 0' }}>
                  Recibe alertas cuando un producto o insumo llega al umbral crítico, con el <strong>sugerido predictivo de la próxima hora</strong>.
                </p>
                {renderMultiPhoneEditor('whatsapp_stock_phone', 'Ej: 3109876543', '#fee2e2', '#991b1b')}
                <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => handleTestAlertFromSettings('pos_stock_low_alert', 'whatsapp_stock_phone')}
                    disabled={testingAlert !== null}
                    style={{ background: '#fee2e2', border: '1px solid #fca5a5', padding: '6px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600, color: '#991b1b' }}
                  >
                    {testingAlert === 'pos_stock_low_alert' ? 'Enviando...' : '🧪 Probar Alerta Stock'}
                  </button>
                </div>
              </div>

              {/* 3. Seguridad & Tesorería */}
              <div style={{ background: '#fff', padding: 16, minWidth: 0, boxSizing: 'border-box', borderRadius: 14, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.03)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  <strong style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 6, color: '#b45309' }}>
                    <span>🛡️</span> Seguridad & Tesorería
                  </strong>
                  <span style={{ fontSize: 11, background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: 6, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    Alto Efectivo
                  </span>
                </div>
                <p style={{ fontSize: 13, color: '#64748b', margin: '0 0 14px 0' }}>
                  Recibe alertas inmediatas cuando una caja registradora supera el monto máximo de efectivo en gaveta para realizar arqueos.
                </p>
                {renderMultiPhoneEditor('whatsapp_cash_phone', 'Ej: 3205551234', '#fef3c7', '#92400e')}
                <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => handleTestAlertFromSettings('pos_cash_high_alert', 'whatsapp_cash_phone')}
                    disabled={testingAlert !== null}
                    style={{ background: '#fef3c7', border: '1px solid #fde68a', padding: '6px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600, color: '#92400e' }}
                  >
                    {testingAlert === 'pos_cash_high_alert' ? 'Enviando...' : '🧪 Probar Alerta Seguridad'}
                  </button>
                </div>
              </div>

              {/* 4. Auditoría Contable / Cierres de Turno */}
              <div style={{ background: '#fff', padding: 16, minWidth: 0, boxSizing: 'border-box', borderRadius: 14, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.03)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  <strong style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 6, color: '#0369a1' }}>
                    <span>📋</span> Auditoría / Cierres de Turno
                  </strong>
                  <span style={{ fontSize: 11, background: '#e0f2fe', color: '#075985', padding: '2px 8px', borderRadius: 6, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    Cuadres de Caja
                  </span>
                </div>
                <p style={{ fontSize: 13, color: '#64748b', margin: '0 0 14px 0' }}>
                  Recibe el informe de cierre de turno al momento que cualquier cajero realiza su cuadre, con efectivo esperado, contado y diferencias.
                </p>
                {renderMultiPhoneEditor('whatsapp_closing_phone', 'Ej: 3154449876', '#e0f2fe', '#075985')}
                <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => handleTestAlertFromSettings('pos_shift_close_alert', 'whatsapp_closing_phone')}
                    disabled={testingAlert !== null}
                    style={{ background: '#e0f2fe', border: '1px solid #bae6fd', padding: '6px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600, color: '#0369a1' }}
                  >
                    {testingAlert === 'pos_shift_close_alert' ? 'Enviando...' : '🧪 Probar Alerta Cierre'}
                  </button>
                </div>
              </div>

              {/* 5. Productores & Gerencia */}
              <div style={{ background: '#fff', padding: 16, minWidth: 0, boxSizing: 'border-box', borderRadius: 14, border: '1px solid #e2e8f0', boxShadow: '0 2px 8px rgba(0,0,0,0.03)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  <strong style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 6, color: '#4338ca' }}>
                    <span>📈</span> Productores / Gerencia
                  </strong>
                  <span style={{ fontSize: 11, background: '#e0e7ff', color: '#3730a3', padding: '2px 8px', borderRadius: 6, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>
                    Reportes Periódicos
                  </span>
                </div>
                <p style={{ fontSize: 13, color: '#64748b', margin: '0 0 14px 0' }}>
                  Recibe resúmenes periódicos de ventas, recaudación total por medios de pago (efectivo vs cashless) y productos más vendidos.
                </p>
                {renderMultiPhoneEditor('whatsapp_reports_phone', 'Ej: 3112223344', '#e0e7ff', '#3730a3')}
                <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => handleTestAlertFromSettings('pos_sales_summary_hour', 'whatsapp_reports_phone')}
                    disabled={testingAlert !== null}
                    style={{ background: '#e0e7ff', border: '1px solid #c7d2fe', padding: '6px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer', fontWeight: 600, color: '#4338ca' }}
                  >
                    {testingAlert === 'pos_sales_summary_hour' ? 'Enviando...' : '🧪 Probar Resumen Ventas'}
                  </button>
                </div>
              </div>
            </div>

            {/* Parámetros Operativos y Automatizaciones */}
            <div style={{ background: '#fff', padding: 16, boxSizing: 'border-box', borderRadius: 14, border: '1px solid #e2e8f0', marginBottom: 24 }}>
              <h4 style={{ margin: '0 0 16px 0', fontSize: 17, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>⚙️</span> Umbrales de Seguridad y Disparo Automático
              </h4>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 20, marginBottom: 20 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#334155' }}>
                    Umbral de Efectivo en Caja para Alerta de Seguridad (COP):
                  </label>
                  <input
                    type="number"
                    min="100000"
                    step="50000"
                    value={posSettings.cash_alert_threshold_cop || 2000000}
                    onChange={e => setPosSettings({ ...posSettings, cash_alert_threshold_cop: Number(e.target.value) })}
                    style={{ width: '100%', boxSizing: 'border-box', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 15, fontWeight: 700 }}
                  />
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>
                    Dispara alerta a Seguridad cuando el saldo en efectivo de la gaveta supere este valor.
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, justifyContent: 'center' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 14, color: '#1e293b' }}>
                    <input
                      type="checkbox"
                      checked={posSettings.auto_stock_alerts !== false}
                      onChange={e => setPosSettings({ ...posSettings, auto_stock_alerts: e.target.checked })}
                      style={{ width: 18, height: 18, flexShrink: 0 }}
                    />
                    <span>Activar alertas automáticas de Stock Crítico al vender</span>
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 14, color: '#1e293b' }}>
                    <input
                      type="checkbox"
                      checked={posSettings.auto_cash_alerts !== false}
                      onChange={e => setPosSettings({ ...posSettings, auto_cash_alerts: e.target.checked })}
                      style={{ width: 18, height: 18, flexShrink: 0 }}
                    />
                    <span>Activar alertas automáticas de Alto Efectivo en Caja</span>
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 14, color: '#1e293b' }}>
                    <input
                      type="checkbox"
                      checked={posSettings.auto_closing_alerts !== false}
                      onChange={e => setPosSettings({ ...posSettings, auto_closing_alerts: e.target.checked })}
                      style={{ width: 18, height: 18, flexShrink: 0 }}
                    />
                    <span>Activar notificación automática al cerrar turno de barra</span>
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 14, color: '#4c1d95', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(posSettings.require_waiter_on_sale)}
                      onChange={e => setPosSettings({ ...posSettings, require_waiter_on_sale: e.target.checked })}
                      style={{ width: 18, height: 18, flexShrink: 0 }}
                    />
                    <span>Exigir mesero obligatorio en cada venta del POS</span>
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: 14, color: '#92400e', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(posSettings.allow_negative_stock)}
                      onChange={e => setPosSettings({ ...posSettings, allow_negative_stock: e.target.checked })}
                      style={{ width: 18, height: 18, flexShrink: 0 }}
                    />
                    <span>Permitir ventas sin stock (stock negativo en bodega)</span>
                  </label>
                </div>
              </div>

              {/* Botón Guardar */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 16, borderTop: '1px solid #f1f5f9' }}>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="btn-primary"
                  style={{
                    padding: '12px 28px',
                    fontSize: 15,
                    fontWeight: 700,
                    maxWidth: '100%',
                    justifyContent: 'center',
                    textAlign: 'center',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    cursor: savingSettings ? 'not-allowed' : 'pointer'
                  }}
                >
                  <span>💾</span> {savingSettings ? 'Guardando...' : 'Guardar Configuración de Destinatarios'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* MODAL IMPORTAR EXCEL */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {showImportModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 540, width: '100%', padding: 24, boxShadow: '0 20px 40px rgba(0,0,0,0.2)' }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: 20 }}>Importar Catálogo POS desde Excel</h3>
            <p style={{ fontSize: 14, color: '#64748b', marginBottom: 16 }}>
              Sube el archivo Excel diligenciado. El sistema creará los productos, recetas, insumos y asignará los precios en cada catálogo especificado en las columnas <code>lista:Nombre</code>.
            </p>

            <form onSubmit={handleImportSubmit}>
              <div style={{ border: '2px dashed #cbd5e1', padding: 24, borderRadius: 12, textAlign: 'center', marginBottom: 16, background: '#f8fafc' }}>
                <input
                  type="file"
                  accept=".xlsx, .xls"
                  onChange={e => setImportFile(e.target.files[0])}
                  style={{ display: 'none' }}
                  id="excelFileInput"
                />
                <label htmlFor="excelFileInput" style={{ cursor: 'pointer', display: 'block' }}>
                  <div style={{ fontSize: 32, marginBottom: 8 }}>📁</div>
                  <strong style={{ color: 'var(--accent)' }}>
                    {importFile ? importFile.name : 'Haz clic para seleccionar el archivo Excel'}
                  </strong>
                  <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>Formato soportado: .xlsx</div>
                </label>
              </div>

              {importReport && (
                <div style={{ background: '#ecfdf5', padding: 14, borderRadius: 8, marginBottom: 16, fontSize: 13, color: '#065f46' }}>
                  <strong>✅ Resumen de Importación:</strong>
                  <ul style={{ margin: '6px 0 0 0', paddingLeft: 20 }}>
                    <li>Productos creados: {importReport.productsCreated}</li>
                    <li>Productos actualizados: {importReport.productsUpdated}</li>
                    <li>Precios en catálogos asignados: {importReport.priceOverridesSaved}</li>
                    <li>Listas de precios creadas: {importReport.listsCreated}</li>
                    <li>Bodegas creadas: {importReport.warehousesCreated || 0}</li>
                    <li>Stocks por bodega asignados: {importReport.warehouseStocksSaved || 0}</li>
                    <li>Meseros creados: {importReport.waitersCreated || 0}</li>
                    <li>Meseros actualizados: {importReport.waitersUpdated || 0}</li>
                    <li>Insumos procesados: {importReport.ingredientsProcessed}</li>
                    <li>Recetas vinculadas: {importReport.recipesSaved}</li>
                  </ul>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setShowImportModal(false)}
                  className="btn-outline"
                >
                  Cerrar
                </button>
                <button
                  type="submit"
                  disabled={importing || !importFile}
                  className="btn-primary"
                >
                  {importing ? 'Procesando archivo...' : 'Comenzar Importación'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* MODAL CREAR / EDITAR PRODUCTO */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {showProductModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 580, width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: 24 }}>
            <h3 style={{ margin: '0 0 16px 0', fontSize: 20 }}>
              {editingProduct ? 'Editar Producto' : 'Crear Nuevo Producto de Barra'}
            </h3>

            <form onSubmit={handleSaveProduct}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                <div style={{ gridColumn: 'span 2' }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Nombre del Producto *</label>
                  <input
                    type="text"
                    required
                    value={prodForm.name}
                    onChange={e => setProdForm({ ...prodForm, name: e.target.value })}
                    placeholder="Ej: Cerveza Corona 355ml"
                    style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Categoría *</label>
                  <input
                    type="text"
                    required
                    value={prodForm.category}
                    onChange={e => setProdForm({ ...prodForm, category: e.target.value })}
                    placeholder="Ej: Cervezas, Licores, Cócteles"
                    style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Código de Barras</label>
                  <input
                    type="text"
                    value={prodForm.barcode}
                    onChange={e => setProdForm({ ...prodForm, barcode: e.target.value })}
                    placeholder="EAN-13 o escaneado"
                    style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Precio Base (COP) *</label>
                  <input
                    type="number"
                    required
                    value={prodForm.priceCop}
                    onChange={e => setProdForm({ ...prodForm, priceCop: e.target.value })}
                    placeholder="15000"
                    style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Stock Actual (Unidades)</label>
                  <input
                    type="number"
                    value={prodForm.stockCurrent}
                    onChange={e => setProdForm({ ...prodForm, stockCurrent: Number(e.target.value) })}
                    style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Alerta Mínima de Stock</label>
                  <input
                    type="number"
                    value={prodForm.stockMinimumAlert}
                    onChange={e => setProdForm({ ...prodForm, stockMinimumAlert: Number(e.target.value) })}
                    style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 20 }}>
                  <input
                    type="checkbox"
                    id="isRecipeCheck"
                    checked={prodForm.isRecipe}
                    onChange={e => setProdForm({ ...prodForm, isRecipe: e.target.checked })}
                  />
                  <label htmlFor="isRecipeCheck" style={{ fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                    ¿Es un producto por receta/cóctel?
                  </label>
                </div>
              </div>

              {/* Precios Diferenciados en Listas */}
              {priceLists.length > 0 && (
                <div style={{ marginTop: 16, background: '#f8fafc', padding: 14, borderRadius: 8 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>Precios Específicos por Lista de Precios:</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    {priceLists.map(pl => (
                      <div key={pl.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 12, flex: 1 }}>{pl.name}:</span>
                        <input
                          type="number"
                          placeholder="Mismo precio base"
                          value={prodForm.priceListOverrides[pl.id] || ''}
                          onChange={e => setProdForm({
                            ...prodForm,
                            priceListOverrides: { ...prodForm.priceListOverrides, [pl.id]: e.target.value }
                          })}
                          style={{ width: 110, padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13 }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
                <button type="button" onClick={() => setShowProductModal(false)} className="btn-outline">
                  Cancelar
                </button>
                <button type="submit" className="btn-primary">
                  {editingProduct ? 'Actualizar Producto' : 'Guardar Producto'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* MODAL CREAR LISTA DE PRECIOS */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {showListModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 440, width: '100%', padding: 24 }}>
            <h3 style={{ margin: '0 0 16px 0', fontSize: 18 }}>Nueva Lista de Precios</h3>
            <form onSubmit={handleSavePriceList}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Nombre de la Lista *</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Happy Hour, Zona VIP, Preventa"
                  value={listForm.name}
                  onChange={e => setListForm({ ...listForm, name: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Válido Desde (Opcional)</label>
                <input
                  type="datetime-local"
                  value={listForm.validFrom}
                  onChange={e => setListForm({ ...listForm, validFrom: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Válido Hasta (Opcional)</label>
                <input
                  type="datetime-local"
                  value={listForm.validUntil}
                  onChange={e => setListForm({ ...listForm, validUntil: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" onClick={() => setShowListModal(false)} className="btn-outline">
                  Cancelar
                </button>
                <button type="submit" className="btn-primary">
                  Crear Lista
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* MODAL CREAR CAJA REGISTRADORA */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {showRegisterModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 440, width: '100%', padding: 24 }}>
            <h3 style={{ margin: '0 0 16px 0', fontSize: 18 }}>Crear Caja Registradora</h3>
            <form onSubmit={async (e) => {
              e.preventDefault()
              try {
                await api.post('/api/pos/cash-registers', {
                  eventId,
                  ...regForm
                })
                setShowRegisterModal(false)
                setRegForm({ name: '', location: '', warehouseId: '' })
                loadData()
              } catch (err) {
                alert(err.response?.data?.message || err.message)
              }
            }}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Nombre / Identificador de la Caja *</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Barra Principal - Caja 01"
                  value={regForm.name}
                  onChange={e => setRegForm({ ...regForm, name: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Ubicación en el Evento</label>
                <input
                  type="text"
                  placeholder="Ej: Carpa VIP, Zona General Sur"
                  value={regForm.location}
                  onChange={e => setRegForm({ ...regForm, location: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Bodega Asociada (Opcional)</label>
                <select
                  value={regForm.warehouseId || ''}
                  onChange={e => setRegForm({ ...regForm, warehouseId: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                >
                  <option value="">Inventario global (sin bodega)</option>
                  {warehouses.map(w => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" onClick={() => setShowRegisterModal(false)} className="btn-outline">
                  Cancelar
                </button>
                <button type="submit" className="btn-primary">
                  Crear Caja
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* MODAL CREAR BODEGA */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {showWarehouseModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 440, width: '100%', padding: 24 }}>
            <h3 style={{ margin: '0 0 16px 0', fontSize: 18 }}>Nueva Bodega de Inventario</h3>
            <form onSubmit={async (e) => {
              e.preventDefault()
              try {
                await api.post('/api/pos/warehouses', {
                  eventId,
                  name: whForm.name,
                  location: whForm.location
                })
                setShowWarehouseModal(false)
                setWhForm({ name: '', location: '' })
                loadData()
              } catch (err) {
                alert(err.response?.data?.message || err.message)
              }
            }}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Nombre de la Bodega *</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Bodega Principal, Barra VIP"
                  value={whForm.name}
                  onChange={e => setWhForm({ ...whForm, name: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Ubicación</label>
                <input
                  type="text"
                  placeholder="Ej: Backstage, Zona Norte"
                  value={whForm.location}
                  onChange={e => setWhForm({ ...whForm, location: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" onClick={() => setShowWarehouseModal(false)} className="btn-outline">
                  Cancelar
                </button>
                <button type="submit" className="btn-primary">
                  Crear Bodega
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* MODAL CREAR / EDITAR MESERO */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {showWaiterModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 420, width: '100%', padding: 24 }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: 18 }}>
              {editingWaiter ? 'Editar Mesero' : 'Nuevo Mesero'}
            </h3>
            <form onSubmit={handleSaveWaiter}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Nombre Completo *</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Carlos Pérez"
                  value={waiterForm.name}
                  onChange={e => setWaiterForm({ ...waiterForm, name: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Código (Opcional)</label>
                <input
                  type="text"
                  placeholder="Ej: M01"
                  value={waiterForm.code}
                  onChange={e => setWaiterForm({ ...waiterForm, code: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Teléfono (Opcional)</label>
                <input
                  type="text"
                  placeholder="Ej: 3001234567"
                  value={waiterForm.phone}
                  onChange={e => setWaiterForm({ ...waiterForm, phone: e.target.value })}
                  style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => { setShowWaiterModal(false); setEditingWaiter(null) }}
                  className="btn-outline"
                >
                  Cancelar
                </button>
                <button type="submit" className="btn-primary">
                  {editingWaiter ? 'Guardar Cambios' : 'Crear Mesero'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────────── */}
      {/* MODAL ABRIR CAJA CON BASE */}
      {/* ───────────────────────────────────────────────────────────────── */}
      {openCashModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 420, width: '100%', padding: 24 }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: 18 }}>Apertura de Turno de Barra</h3>
            <p style={{ fontSize: 13, color: '#64748b', marginBottom: 16 }}>
              Ingresa la base en efectivo con la que se entrega la gaveta a <strong>{selectedReg?.name}</strong>:
            </p>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Base en Efectivo (COP) *</label>
              <input
                type="number"
                min="0"
                step="10000"
                value={cashBaseCop}
                onChange={e => setCashBaseCop(Number(e.target.value))}
                style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 16, fontWeight: 700 }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button onClick={() => setOpenCashModal(false)} className="btn-outline">
                Cancelar
              </button>
              <button onClick={handleOpenRegister} className="btn-primary">
                Confirmar Apertura
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
