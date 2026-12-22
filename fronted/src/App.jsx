import React, { useEffect, useMemo, useState } from 'react'
import { Routes, Route, NavLink, Navigate, useNavigate, useLocation } from 'react-router-dom'

import EventsPage from './pages/EventsPage'
import LandingPage from './pages/LandingPage'
import PurchasePage from './pages/PurchasePage'
import MyTicketsPage from './pages/MyTicketsPage'
import LoginPage from './pages/LoginPage'
import RegisterPage from './pages/RegisterPage'
import ForgotPasswordPage from './pages/ForgotPasswordPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import PrivacyPage from './pages/PrivacyPage'
import ContactPage from './pages/ContactPage'
import SupportChatWidget from './components/SupportChatWidget'
import PaymentResultPage from './pages/PaymentResultPage'
import EmailOrderApprovePage from './pages/EmailOrderApprovePage'
import RoleRoute from './components/RoleRoute'
import EventAdminRoute from './components/EventAdminRoute'
import AdminEvents from './pages/Admin/AdminEvents'
import AdminEventNew from './pages/Admin/AdminEventsNew'
import AdminEventEdit from './pages/Admin/AdminEventEdit'
import AdminNFCPage from './pages/Admin/AdminNFCPage'
import AdminUsers from './pages/Admin/AdminUsers'
import AdminReports from './pages/Admin/AdminReports';
import AdminTicketTypes from './pages/Admin/AdminTicketTypes'
import AdminLayoutEditor from './pages/Admin/AdminLayoutEditor'
import AdminPayments from './pages/Admin/AdminPayments'
import AdminApprovedOrders from './pages/Admin/AdminApprovedOrders'
import AdminSales from './pages/Admin/AdminSales'
import AdminCheckin from './pages/Admin/AdminCheckin'
import AdminPromotions from './pages/Admin/AdminPromotions'
import AdminBoxOffice from './pages/Admin/AdminBoxOffice'
import AdminPOSDashboard from './pages/Admin/AdminPOSDashboard'
import AdminPOSTerminal from './pages/Admin/AdminPOSTerminal'
import BarStaffTerminalHome from './pages/Admin/BarStaffTerminalHome'
import TaquillaStaffHome from './pages/Admin/TaquillaStaffHome'
import ProtectedRoute from './components/ProtectedRoute'
import PublicEventPage from './pages/PublicEventPage';
import ForcePasswordChangeModal from './components/ForcePasswordChangeModal';
/* ================= ICONOS ================= */

function Icon({ name, size = 18 }) {
  const common = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", xmlns: "http://www.w3.org/2000/svg" }
  switch (name) {
    case "logout":
      return (
        <svg {...common}>
          <path d="M10 7V5.8A2.8 2.8 0 0 1 12.8 3h4.4A2.8 2.8 0 0 1 20 5.8v12.4A2.8 2.8 0 0 1 17.2 21h-4.4A2.8 2.8 0 0 1 10 18.2V17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
          <path d="M3 12h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
          <path d="M6.5 8.5 3 12l3.5 3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      )
    default:
      return null
  }
}

/* ================= HELPERS ================= */

function safeReadUser() {
  try {
    const raw = localStorage.getItem('user')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function clearSession() {
  localStorage.removeItem('token')
  localStorage.removeItem('refreshToken')
  localStorage.removeItem('user')
  localStorage.removeItem('role')
  localStorage.removeItem('lastActivity')
}

/* ================= SHELL ================= */

function AppShell({ user, onLogout, children }) {
  const location = useLocation();
  const isLandingPage = location.pathname === '/';
  const isPosTerminal = location.pathname.includes('/pos/terminal');

  return (
    <div className={`app-shell ${isPosTerminal ? 'pos-terminal-mode' : ''}`}>
      {!isLandingPage && !isPosTerminal && (
        <header className="app-header">
          <div className="top-band" />
          <div className="app-header-inner" style={{ marginTop: '20px' }}>
            <div className="brand">
              <img 
                src="https://cdn.cloud-tickets.com/CT_simbolo_G.jpg" 
                alt="CloudTickets Logo" 
                className="brand-logo"
              />
              <div>
                <div className="brand-title">CloudTickets</div>
                <div className="brand-sub">Potenciando Accesos</div>
                <div className="brand-sub">Conectando Experiencias</div>
              </div>
            </div>

            {user && (
              <div className="header-right">
                {/* Nombre del usuario */}
                <div className="user-name">
                  Hola, <strong>{user.name}</strong>
                </div>

                {/* Navegación */}
                <div className="row centered">
                  <nav className="app-nav">
                    {user.role === 'BAR_STAFF' ? (
                      <NavLink to="/bar-terminal" className={({ isActive }) => isActive ? 'active' : ''}>
                        ⚡ Terminal Barra
                      </NavLink>
                    ) : user.role === 'TAQUILLA_STAFF' ? (
                      <NavLink to="/taquilla-home" className={({ isActive }) => isActive ? 'active' : ''}>
                        🎟️ Taquilla
                      </NavLink>
                    ) : (
                      <>
                        <NavLink to="/events" className={({ isActive }) => isActive ? 'active' : ''}>
                          Eventos
                        </NavLink>

                        <NavLink to="/my-tickets" className={({ isActive }) => isActive ? 'active' : ''}>
                          Mis tickets
                        </NavLink>
                        
                        {(user.role === 'ADMIN' || user.role === 'STAFF') && (
                          <NavLink
                            to="/admin"
                            className={({ isActive }) =>
                              isActive && !location.pathname.startsWith('/admin/users') ? 'active' : ''
                            }
                          >
                            Mis Eventos
                          </NavLink>
                        )}

                        {user.role === 'ADMIN' && (
                          <NavLink to="/admin/users" className={({ isActive }) => isActive ? 'active' : ''}>
                            Usuarios
                          </NavLink>
                        )}
                      </>
                    )}
                  </nav>

                  <button className="btn-primary" onClick={onLogout}>
                    <Icon name="logout" />
                  </button>
                </div>
              </div>
            )}

          </div>
        </header>
      )}

      <main 
        className="app-main"
        style={isPosTerminal ? { padding: 0, margin: 0, maxWidth: '100%', height: '100vh', overflow: 'hidden' } : {}}
      >
        <div 
          className="app-main-inner"
          style={isPosTerminal ? { padding: 0, margin: 0, maxWidth: '100%', height: '100%' } : {}}
        >
          {children}
        </div>
      </main>
      {!isPosTerminal && <SupportChatWidget />}
    </div>
  )
}

/* ================= APP ================= */

export default function App() {
  const navigate = useNavigate()
  const location = useLocation()
  const isPosTerminalRoute = location.pathname.includes('/pos/terminal')
  const [user, setUser] = useState(() => safeReadUser())

  /* ========= LOGOUT ========= */

  const handleLogout = () => {
    clearSession()
    setUser(null)
    navigate('/login', { replace: true })
  }

  /* ========= SESIÓN VIVA (CIERRE TOTAL) ========= */

  useEffect(() => {
    if (!localStorage.getItem('token')) {
      setUser(null)
      return
    }

    const alive = sessionStorage.getItem('app_alive')
    const isPosTerminal = window.location.pathname.includes('/pos/terminal')
    if (!alive && !isPosTerminal) {
      clearSession()
      setUser(null)
    }

    sessionStorage.setItem('app_alive', '1')
  }, [])

  /* ========= INACTIVIDAD 30 MIN (excepto POS Terminal) ========= */

  useEffect(() => {
    if (!user) return

    if (isPosTerminalRoute) {
      localStorage.setItem('lastActivity', String(Date.now()))
      return
    }

    const IDLE_MS = 30 * 60 * 1000
    let timer = null

    const touch = () => {
      localStorage.setItem('lastActivity', String(Date.now()))
    }

    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const last = Number(localStorage.getItem('lastActivity') || '0')
        if (!last || Date.now() - last >= IDLE_MS) {
          handleLogout()
        } else {
          schedule()
        }
      }, IDLE_MS)
    }

    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll']
    events.forEach(e => window.addEventListener(e, touch, { passive: true }))

    touch()
    schedule()

    return () => {
      clearTimeout(timer)
      events.forEach(e => window.removeEventListener(e, touch))
    }
  }, [user, isPosTerminalRoute])

  /* ========= VOLVER DE BACKGROUND (excepto POS Terminal) ========= */

  useEffect(() => {
    if (!user || isPosTerminalRoute) return

    const IDLE_MS = 30 * 60 * 1000
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        const last = Number(localStorage.getItem('lastActivity') || '0')
        if (last && Date.now() - last >= IDLE_MS) {
          handleLogout()
        }
      }
    }

    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [user, isPosTerminalRoute])

  /* ========= CIERRE DE PESTAÑA (WEB) ========= */

  useEffect(() => {
    const onUnload = () => {
      if (window.location.pathname.includes('/pos/terminal')) return
      clearSession()
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [])

  /* ========= ROUTES ========= */

  return (
    <AppShell user={user} onLogout={handleLogout}>
      <ForcePasswordChangeModal user={user} onPasswordChanged={setUser} />
      <Routes>

        <Route
  path="/login"
  element={
    user ? (
      <Navigate
        to={
          user.role === 'BAR_STAFF'
            ? '/bar-terminal'
            : user.role === 'TAQUILLA_STAFF'
              ? '/taquilla-home'
              : (sessionStorage.getItem('postLoginRedirect') || '/events')
        }
        replace
      />
    ) : (
      <div className="app-card">
        <LoginPage setUser={setUser} />
      </div>
    )
  }
/>

<Route
  path="/register"
  element={
    user ? (
      <Navigate
        to={
          user.role === 'BAR_STAFF'
            ? '/bar-terminal'
            : user.role === 'TAQUILLA_STAFF'
              ? '/taquilla-home'
              : (sessionStorage.getItem('postLoginRedirect') || '/events')
        }
        replace
      />
    ) : (
      <div className="app-card">
        <RegisterPage setUser={setUser} />
      </div>
    )
  }
/>

<Route
  path="/forgot-password"
  element={
    <div className="app-card">
      <ForgotPasswordPage />
    </div>
  }
/>

<Route
  path="/reset-password"
  element={
    <div className="app-card">
      <ResetPasswordPage />
    </div>
  }
/>

<Route
  path="/privacy"
  element={
    <PrivacyPage />
  }
/>

<Route
  path="/contact"
  element={
    <ContactPage />
  }
/>

        <Route path="/events" element={
          user?.role === 'BAR_STAFF'
            ? <Navigate to="/bar-terminal" replace />
            : user?.role === 'TAQUILLA_STAFF'
              ? <Navigate to="/taquilla-home" replace />
              : (
                <ProtectedRoute user={user}>
                  <div className="app-card"><EventsPage /></div>
                </ProtectedRoute>
              )
        } />
       
        <Route path="/payment-result" element={
            <div className="app-card"><PaymentResultPage />
            </div>
          }
        />

        <Route path="/email-order-approve" element={<EmailOrderApprovePage />} />
        {/*
        <Route path="/payment-result" element={
            <ProtectedRoute user={user}>
              <PaymentResultPage />
            </ProtectedRoute>
          }
        />
        */}

        <Route path="/events/:id" element={
          <div className="app-card"><PurchasePage /></div>
        } />

        <Route path="/admin/events/:id/edit" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminEventEdit />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/admin/events/:id/ticket-types" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminTicketTypes />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/admin/events/:id/layout" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminLayoutEditor />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/admin/events/:id/payment" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminPayments />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/admin/events/:id/approvedorder" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminApprovedOrders />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/admin/events/:id/sales" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminSales />
            </div>
          </EventAdminRoute>
        } />
        <Route path="/admin/events/:id/boxoffice" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF','TAQUILLA_STAFF']} requireTaquilla>
            <div className="app-card">
              <AdminBoxOffice />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/taquilla-home" element={
          <RoleRoute user={user} allow={['TAQUILLA_STAFF','ADMIN','STAFF']}>
            <div className="app-card">
              <TaquillaStaffHome />
            </div>
          </RoleRoute>
        } />

        <Route path="/admin/events/:id/checkin" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminCheckin />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/admin/events/:id/promotions" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card">
              <AdminPromotions />
            </div>
          </EventAdminRoute>
        } />

        <Route path="/admin/events/:id/pos" element={
          <RoleRoute user={user} allow={['ADMIN','STAFF','SUPERVISOR']}>
            <div className="app-card">
              <AdminPOSDashboard />
            </div>
          </RoleRoute>
        } />

        <Route path="/bar-terminal" element={
          <RoleRoute user={user} allow={['BAR_STAFF','ADMIN','STAFF','SUPERVISOR']}>
            <div className="app-card">
              <BarStaffTerminalHome />
            </div>
          </RoleRoute>
        } />

        <Route path="/admin/events/:id/pos/terminal" element={
          <RoleRoute user={user} allow={['ADMIN','STAFF','BAR_STAFF','SUPERVISOR']}>
            <AdminPOSTerminal />
          </RoleRoute>
        } />

        <Route path="/my-tickets" element={
          user?.role === 'BAR_STAFF'
            ? <Navigate to="/bar-terminal" replace />
            : user?.role === 'TAQUILLA_STAFF'
              ? <Navigate to="/taquilla-home" replace />
              : <div className="app-card"><MyTicketsPage /></div>
        } />

        <Route path="/admin" element={
          <RoleRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card"><AdminEvents /></div>
          </RoleRoute>
        } />

        <Route path="/admin/events/new" element={
          <RoleRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card"><AdminEventNew /></div>
          </RoleRoute>
        } />
        
        <Route path="/admin/events/:id/reports" element={
          <EventAdminRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card"><AdminReports /></div>
          </EventAdminRoute>
        } />

        <Route path="/admin/nfc" element={
          <RoleRoute user={user} allow={['ADMIN','STAFF']}>
            <div className="app-card"><AdminNFCPage user={user} /></div>
          </RoleRoute>
        } />

        <Route path="/admin/users" element={
          <RoleRoute user={user} allow={['ADMIN']}>
            <div className="app-card"><AdminUsers currentUser={user} /></div>
          </RoleRoute>
        } />



        <Route path="/" element={<LandingPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />

        <Route path="/e/:slug" element={<PublicEventPage />} />
      </Routes>
    </AppShell>
  )
}
