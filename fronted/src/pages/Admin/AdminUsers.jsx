import React, { useEffect, useState } from 'react'
import api from '../../api'

const ROLE_OPTIONS = [
  { value: 'ADMIN', label: 'ADMIN (Administrador)', bg: '#fee2e2', color: '#991b1b' },
  { value: 'STAFF', label: 'STAFF (Organizador / Evento)', bg: '#dbeafe', color: '#1e40af' },
  { value: 'SUPERVISOR', label: 'SUPERVISOR (POS)', bg: '#ede9fe', color: '#5b21b6' },
  { value: 'BAR_STAFF', label: 'BAR_STAFF (Terminal Barra)', bg: '#fef3c7', color: '#92400e' },
  { value: 'PARKING_STAFF', label: 'PARKING_STAFF (Parqueadero)', bg: '#e0f2fe', color: '#075985' },
  { value: 'CLIENT', label: 'CLIENT (Cliente)', bg: '#dcfce7', color: '#166534' }
]

const ROLE_META = Object.fromEntries(ROLE_OPTIONS.map(r => [r.value, r]))

const EMPTY_FORM = {
  name: '',
  email: '',
  role: 'CLIENT',
  telefon: '',
  cedula: '',
  password: '',
  mustChangePassword: false
}

export default function AdminUsers({ currentUser }) {
  const [users, setUsers] = useState([])
  const [total, setTotal] = useState(0)
  const [roleCounts, setRoleCounts] = useState({})
  const [page, setPage] = useState(1)
  const limit = 50

  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('')

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')
  const [busyId, setBusyId] = useState(null)

  const [showModal, setShowModal] = useState(false)
  const [editingUser, setEditingUser] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)

  const totalAllRoles = Object.values(roleCounts).reduce((acc, n) => acc + Number(n || 0), 0)
  const totalPages = Math.max(1, Math.ceil(total / limit))

  const fetchUsers = async (opts = {}) => {
    const qPage = opts.page ?? page
    const qSearch = opts.search !== undefined ? opts.search : search
    const qRole = opts.role !== undefined ? opts.role : roleFilter

    setLoading(true)
    setError('')
    try {
      const res = await api.get('/api/users', {
        params: {
          page: qPage,
          limit,
          search: qSearch || undefined,
          role: qRole || undefined
        }
      })
      if (res.data?.ok) {
        setUsers(res.data.users || [])
        setTotal(Number(res.data.total || 0))
        setRoleCounts(res.data.roleCounts || {})
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Error cargando usuarios')
    } finally {
      setLoading(false)
    }
  }

  // Debounce en la búsqueda en vivo
  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1)
      setSearch(searchInput.trim())
    }, 300)
    return () => clearTimeout(t)
  }, [searchInput])

  useEffect(() => {
    fetchUsers({ page, search, role: roleFilter })
  }, [page, search, roleFilter])

  const openCreateModal = () => {
    setEditingUser(null)
    setForm(EMPTY_FORM)
    setShowModal(true)
  }

  const openEditModal = (u) => {
    setEditingUser(u)
    setForm({
      name: u.name || '',
      email: u.email || '',
      role: u.role || 'CLIENT',
      telefon: u.telefon || '',
      cedula: u.cedula || '',
      password: '',
      mustChangePassword: Boolean(u.must_change_password)
    })
    setShowModal(true)
  }

  const handleSave = async (e) => {
    e.preventDefault()
    setError('')
    setSuccessMsg('')

    if (!form.name.trim() || !form.email.trim()) {
      alert('Nombre y correo son obligatorios.')
      return
    }
    if (!editingUser && form.password.length < 6) {
      alert('La contraseña debe tener al menos 6 caracteres.')
      return
    }
    if (editingUser && form.password && form.password.length < 6) {
      alert('La nueva contraseña debe tener al menos 6 caracteres.')
      return
    }

    setSaving(true)
    try {
      const payload = {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        role: form.role,
        telefon: form.telefon.trim(),
        cedula: form.cedula.trim(),
        mustChangePassword: Boolean(form.mustChangePassword)
      }
      if (form.password) payload.password = form.password

      if (editingUser) {
        await api.patch(`/api/users/${editingUser.id}`, payload)
        setSuccessMsg(`✅ Usuario "${payload.name}" actualizado correctamente.`)
      } else {
        await api.post('/api/users', payload)
        setSuccessMsg(`✅ Usuario "${payload.name}" creado correctamente.`)
      }

      setShowModal(false)
      setEditingUser(null)
      setForm(EMPTY_FORM)
      fetchUsers()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    } finally {
      setSaving(false)
    }
  }

  const handleQuickRoleChange = async (u, nextRole) => {
    if (nextRole === u.role) return
    setBusyId(u.id)
    setError('')
    setSuccessMsg('')
    try {
      await api.patch(`/api/users/${u.id}`, { role: nextRole })
      setSuccessMsg(`✅ Rol de "${u.name}" actualizado a ${nextRole}.`)
      fetchUsers()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (u) => {
    if (!confirm(`¿Seguro que deseas eliminar al usuario "${u.name}" (${u.email})?`)) return
    setBusyId(u.id)
    setError('')
    setSuccessMsg('')
    try {
      await api.delete(`/api/users/${u.id}`)
      setSuccessMsg(`🗑️ Usuario "${u.name}" eliminado.`)
      fetchUsers()
    } catch (err) {
      alert(err.response?.data?.message || err.message)
    } finally {
      setBusyId(null)
    }
  }

  const clearFilters = () => {
    setSearchInput('')
    setSearch('')
    setRoleFilter('')
    setPage(1)
  }

  const rangeStart = total === 0 ? 0 : (page - 1) * limit + 1
  const rangeEnd = Math.min(total, page * limit)

  return (
    <div style={{ padding: '4px 0' }}>
      {/* Encabezado */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 24 }}>👥 Gestión de Usuarios</h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--text-soft)', fontSize: 14 }}>
            Administra cuentas, búsqueda rápida y asignación de roles de la plataforma.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-outline"
            onClick={() => fetchUsers()}
            disabled={loading}
            style={{ padding: '8px 14px', fontSize: 13 }}
          >
            {loading ? 'Actualizando...' : '🔄 Actualizar'}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={openCreateModal}
            style={{ padding: '8px 16px', fontSize: 13 }}
          >
            + Nuevo Usuario
          </button>
        </div>
      </div>

      {/* Mensajes */}
      {successMsg && (
        <div style={{ padding: '10px 14px', background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0', borderRadius: 8, marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg('')} style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700, color: '#065f46' }}>✕</button>
        </div>
      )}
      {error && (
        <div style={{ padding: '10px 14px', background: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca', borderRadius: 8, marginBottom: 14, fontSize: 13 }}>
          {error}
        </div>
      )}

      {/* Chips de conteo por rol */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        <button
          type="button"
          onClick={() => { setRoleFilter(''); setPage(1) }}
          style={{
            padding: '6px 12px',
            borderRadius: 999,
            border: roleFilter === '' ? '2px solid var(--accent)' : '1px solid #cbd5e1',
            background: roleFilter === '' ? '#eff6ff' : '#fff',
            color: roleFilter === '' ? 'var(--accent)' : '#334155',
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer'
          }}
        >
          Todos ({totalAllRoles})
        </button>
        {ROLE_OPTIONS.map(r => {
          const active = roleFilter === r.value
          return (
            <button
              key={r.value}
              type="button"
              onClick={() => { setRoleFilter(active ? '' : r.value); setPage(1) }}
              style={{
                padding: '6px 12px',
                borderRadius: 999,
                border: active ? `2px solid ${r.color}` : '1px solid #e2e8f0',
                background: active ? r.bg : '#fff',
                color: active ? r.color : '#475569',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              {r.value} ({roleCounts[r.value] || 0})
            </button>
          )
        })}
      </div>

      {/* Barra de búsqueda y filtro */}
      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 10,
        alignItems: 'center',
        background: '#f8fafc',
        border: '1px solid #e2e8f0',
        borderRadius: 12,
        padding: 12,
        marginBottom: 16
      }}>
        <input
          type="text"
          placeholder="🔍 Buscar por nombre, correo, teléfono, cédula o ID..."
          value={searchInput}
          onChange={e => setSearchInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              setPage(1)
              setSearch(searchInput.trim())
            }
          }}
          style={{ flex: 1, minWidth: 240, padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}
        />

        <select
          value={roleFilter}
          onChange={e => { setRoleFilter(e.target.value); setPage(1) }}
          style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, background: '#fff' }}
        >
          <option value="">Todos los roles</option>
          {ROLE_OPTIONS.map(r => (
            <option key={r.value} value={r.value}>{r.label}</option>
          ))}
        </select>

        {(searchInput || roleFilter) && (
          <button
            type="button"
            className="btn-outline"
            onClick={clearFilters}
            style={{ padding: '8px 12px', fontSize: 13 }}
          >
            Limpiar
          </button>
        )}
      </div>

      {/* Tabla de Usuarios */}
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13, minWidth: 820 }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
              <th style={{ padding: '10px 12px' }}>ID</th>
              <th style={{ padding: '10px 12px' }}>Nombre</th>
              <th style={{ padding: '10px 12px' }}>Correo</th>
              <th style={{ padding: '10px 12px' }}>Teléfono / Cédula</th>
              <th style={{ padding: '10px 12px' }}>Rol</th>
              <th style={{ padding: '10px 12px' }}>Creado (CO)</th>
              <th style={{ padding: '10px 12px', textAlign: 'right' }}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {loading && users.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: 28, textAlign: 'center', color: '#64748b' }}>
                  Cargando usuarios...
                </td>
              </tr>
            ) : users.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: 28, textAlign: 'center', color: '#94a3b8' }}>
                  No se encontraron usuarios con los filtros actuales.
                </td>
              </tr>
            ) : (
              users.map(u => {
                const isSelf = Number(currentUser?.id) === Number(u.id)
                const meta = ROLE_META[u.role] || { bg: '#f1f5f9', color: '#334155' }

                return (
                  <tr key={u.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '10px 12px', fontWeight: 700, color: '#64748b' }}>#{u.id}</td>
                    <td style={{ padding: '10px 12px', fontWeight: 600, color: '#0f172a' }}>
                      {u.name}
                      {isSelf && (
                        <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, background: '#e0e7ff', color: '#3730a3', padding: '1px 6px', borderRadius: 4 }}>
                          Tú
                        </span>
                      )}
                      {u.must_change_password && (
                        <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, background: '#fef3c7', color: '#92400e', padding: '1px 6px', borderRadius: 4 }}>
                          Cambio clave
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#334155' }}>{u.email}</td>
                    <td style={{ padding: '10px 12px', color: '#475569', fontSize: 12 }}>
                      <div>{u.telefon || '—'}</div>
                      <div style={{ color: '#94a3b8' }}>{u.cedula || '—'}</div>
                    </td>
                    <td style={{ padding: '10px 12px' }}>
                      <select
                        value={u.role}
                        disabled={isSelf || busyId === u.id}
                        onChange={e => handleQuickRoleChange(u, e.target.value)}
                        title={isSelf ? 'No puedes cambiar tu propio rol ADMIN' : 'Cambiar rol'}
                        style={{
                          padding: '4px 8px',
                          borderRadius: 6,
                          border: `1px solid ${meta.color}44`,
                          background: meta.bg,
                          color: meta.color,
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: isSelf ? 'not-allowed' : 'pointer'
                        }}
                      >
                        {ROLE_OPTIONS.map(r => (
                          <option key={r.value} value={r.value}>{r.value}</option>
                        ))}
                      </select>
                    </td>
                    <td style={{ padding: '10px 12px', color: '#64748b', fontSize: 12, whiteSpace: 'nowrap' }}>
                      {u.created_at
                        ? new Date(u.created_at).toLocaleString('es-CO', {
                            timeZone: 'America/Bogota',
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                            hour12: true
                          })
                        : '—'}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        onClick={() => openEditModal(u)}
                        disabled={busyId === u.id}
                        style={{ marginRight: 6, padding: '4px 10px', fontSize: 12, background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 6, cursor: 'pointer' }}
                      >
                        ✏️ Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(u)}
                        disabled={isSelf || busyId === u.id}
                        title={isSelf ? 'No puedes eliminar tu propio usuario' : 'Eliminar usuario'}
                        style={{
                          padding: '4px 10px',
                          fontSize: 12,
                          background: isSelf ? '#f1f5f9' : '#fee2e2',
                          color: isSelf ? '#94a3b8' : '#991b1b',
                          border: 'none',
                          borderRadius: 6,
                          cursor: isSelf ? 'not-allowed' : 'pointer'
                        }}
                      >
                        🗑️ Eliminar
                      </button>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Paginación */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 14, fontSize: 13, color: '#475569' }}>
        <span>
          Mostrando <strong>{rangeStart}–{rangeEnd}</strong> de <strong>{total}</strong> usuario(s)
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn-outline"
            disabled={page <= 1 || loading}
            onClick={() => setPage(p => Math.max(1, p - 1))}
            style={{ padding: '6px 12px', fontSize: 12 }}
          >
            ← Anterior
          </button>
          <span>Página <strong>{page}</strong> de <strong>{totalPages}</strong></span>
          <button
            type="button"
            className="btn-outline"
            disabled={page >= totalPages || loading}
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            style={{ padding: '6px 12px', fontSize: 12 }}
          >
            Siguiente →
          </button>
        </div>
      </div>

      {/* Modal Crear / Editar Usuario */}
      {showModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, maxWidth: 480, width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: 24, boxShadow: '0 20px 40px rgba(0,0,0,0.2)' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: 19 }}>
              {editingUser ? `Editar Usuario #${editingUser.id}` : 'Nuevo Usuario'}
            </h3>

            <form onSubmit={handleSave}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Nombre completo *</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={e => setForm({ ...form, name: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Correo electrónico *</label>
                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={e => setForm({ ...form, email: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Rol *</label>
                <select
                  value={form.role}
                  disabled={editingUser && Number(currentUser?.id) === Number(editingUser.id)}
                  onChange={e => setForm({ ...form, role: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff' }}
                >
                  {ROLE_OPTIONS.map(r => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Teléfono</label>
                  <input
                    type="text"
                    value={form.telefon}
                    onChange={e => setForm({ ...form, telefon: e.target.value })}
                    style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Cédula</label>
                  <input
                    type="text"
                    value={form.cedula}
                    onChange={e => setForm({ ...form, cedula: e.target.value })}
                    style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                  {editingUser ? 'Nueva contraseña (opcional, dejar vacía para conservar)' : 'Contraseña * (mínimo 6 caracteres)'}
                </label>
                <input
                  type="password"
                  required={!editingUser}
                  minLength={editingUser ? undefined : 6}
                  placeholder={editingUser ? 'Sin cambios' : '••••••••'}
                  value={form.password}
                  onChange={e => setForm({ ...form, password: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#334155', marginBottom: 18, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={form.mustChangePassword}
                  onChange={e => setForm({ ...form, mustChangePassword: e.target.checked })}
                  style={{ width: 16, height: 16 }}
                />
                <span>Exigir cambio de contraseña al iniciar sesión</span>
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button
                  type="button"
                  className="btn-outline"
                  onClick={() => { setShowModal(false); setEditingUser(null) }}
                  disabled={saving}
                >
                  Cancelar
                </button>
                <button type="submit" className="btn-primary" disabled={saving}>
                  {saving ? 'Guardando...' : editingUser ? 'Guardar Cambios' : 'Crear Usuario'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
