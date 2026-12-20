import React, { useEffect, useState } from 'react'
import { NavLink } from 'react-router-dom'
import api from '../api'

const navItems = [
  { key: 'edit', label: 'Evento', to: id => `/admin/events/${id}/edit` },
  { key: 'tickets', label: 'Tickets', to: id => `/admin/events/${id}/ticket-types` },
  /*{ key: 'layout', label: 'Mapa 2D / Palcos', to: id => `/admin/events/${id}/layout` },*/
  { key: 'payments', label: 'Pagos', to: id => `/admin/events/${id}/payment` },
  { key: 'orders', label: 'Aprobar orden', to: id => `/admin/events/${id}/approvedorder` },
  { key: 'boxoffice', label: 'Taquilla', to: id => `/admin/events/${id}/boxoffice` },
  { key: 'promotions', label: 'Promociones', to: id => `/admin/events/${id}/promotions` },
  { key: 'pos', label: 'POS Barra', to: id => `/admin/events/${id}/pos` },
  { key: 'posterminal', label: 'Terminal Barra', to: id => `/admin/events/${id}/pos/terminal` },
  { key: 'checkin', label: 'Ingreso Puerta', to: id => `/admin/events/${id}/checkin` },
  { key: 'view', label: 'Ver evento', to: id => `/events/${id}` },
  { key: 'reports', label: 'Reportes', to: id => `/admin/events/${id}/reports` }
]

export default function EventAdminMenu({ eventId }) {
  const user = (() => {
    try {
      return JSON.parse(localStorage.getItem('user') || 'null')
    } catch {
      return null
    }
  })()
  const isAdmin = user?.role === 'ADMIN'

  const [isBoxofficeEnabled, setIsBoxofficeEnabled] = useState(true)
  const [canShowMenu, setCanShowMenu] = useState(isAdmin)

  useEffect(() => {
    if (!eventId || !user) {
      setCanShowMenu(false)
      return
    }

    let cancelled = false
    setCanShowMenu(isAdmin)

    async function checkEvent() {
      try {
        const res = await api.get(`/api/events/${eventId}`)
        if (cancelled) return
        if (res.data && res.data.is_boxoffice_enabled !== undefined) {
          setIsBoxofficeEnabled(res.data.is_boxoffice_enabled)
        }
        const isOwner = Boolean(
          res.data?.created_by_user_id &&
          Number(res.data.created_by_user_id) === Number(user.id)
        )
        setCanShowMenu(isAdmin || isOwner)
      } catch (err) {
        if (cancelled) return
        console.error('Error fetching event boxoffice status:', err)
        if (!isAdmin) setCanShowMenu(false)
      }
    }
    checkEvent()

    return () => {
      cancelled = true
    }
  }, [eventId, user?.id, isAdmin])

  if (!eventId || !user || !canShowMenu) return null

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'nowrap',
        overflowX: 'auto',
        gap: 8,
        padding: 10,
        borderRadius: 16,
        border: '1px solid #dfe3ea',
        background: 'linear-gradient(135deg, #f9fbff 0%, #eef4ff 100%)',
        WebkitOverflowScrolling: 'touch',
        scrollbarWidth: 'thin'
      }}
    >
      {navItems.map(item => {
        const isBoxofficeKey = item.key === 'boxoffice'
        const isDisabled = isBoxofficeKey && !isBoxofficeEnabled && !isAdmin

        return (
          <NavLink
            key={item.key}
            to={isDisabled ? '#' : item.to(eventId)}
            onClick={(e) => {
              if (isDisabled) {
                e.preventDefault()
                alert('La página de Taquilla se encuentra deshabilitada para este evento.')
              }
            }}
            className={({ isActive }) => (isActive && !isDisabled ? 'btn-primary' : 'btn-outline')}
            style={{
              flexShrink: 0,
              whiteSpace: 'nowrap',
              padding: '8px 14px',
              fontSize: 13,
              boxSizing: 'border-box',
              opacity: isDisabled ? 0.45 : 1,
              filter: isDisabled ? 'grayscale(1)' : 'none',
              cursor: isDisabled ? 'not-allowed' : 'pointer',
              background: isDisabled ? '#f3f4f6' : undefined,
              borderColor: isDisabled ? '#d1d5db' : undefined,
              color: isDisabled ? '#6b7280' : undefined
            }}
            end={item.key === 'view'}
          >
            {item.label} {isBoxofficeKey && !isBoxofficeEnabled ? '(Inactiva)' : ''}
          </NavLink>
        )
      })}
    </div>
  )
}
