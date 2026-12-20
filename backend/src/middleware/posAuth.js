const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../config');
const db = require('../db');

/**
 * Middleware de autenticación y control de roles para el módulo POS Barra
 * @param {string[]} allowedRoles - Roles permitidos ('ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'PARKING_STAFF', 'STAFF')
 */
function posAuth(allowedRoles = ['ADMIN', 'SUPERVISOR', 'BAR_STAFF']) {
  return async (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();

    if (!token) {
      return res.status(401).json({
        ok: false,
        error: 'NO_TOKEN',
        message: 'Sesión no encontrada o token ausente.'
      });
    }

    try {
      const decoded = jwt.verify(token, jwtSecret);
      req.user = decoded;

      // Cálculo de tiempo restante de vigencia del token (en minutos)
      const nowSec = Math.floor(Date.now() / 1000);
      const remainingSec = decoded.exp ? (decoded.exp - nowSec) : 3600;
      const remainingMin = Math.max(0, Math.floor(remainingSec / 60));

      req.tokenRemainingMinutes = remainingMin;

      // Cabecera informativa para que la app sepa si debe solicitar refresh silencioso
      res.setHeader('X-POS-Token-Expires-In-Minutes', remainingMin);
      if (remainingMin <= 30) {
        res.setHeader('X-POS-Token-Expiring-Soon', 'true');
      }

      // Validación de roles
      const userRole = (decoded.role || '').toUpperCase();
      const rolesNormalized = allowedRoles.map(r => r.toUpperCase());

      // ADMIN siempre tiene acceso a todo
      if (userRole !== 'ADMIN' && rolesNormalized.length > 0 && !rolesNormalized.includes(userRole)) {
        return res.status(403).json({
          ok: false,
          error: 'FORBIDDEN_ROLE',
          message: `Acceso denegado. Rol '${userRole}' no autorizado para este módulo.`
        });
      }

      next();
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({
          ok: false,
          error: 'TOKEN_EXPIRED',
          message: 'La sesión ha expirado por seguridad. Utilice su PIN o credenciales para renovarla.'
        });
      }
      return res.status(401).json({
        ok: false,
        error: 'INVALID_TOKEN',
        message: 'Token de sesión inválido.'
      });
    }
  };
}

module.exports = posAuth;
