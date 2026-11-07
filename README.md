# Ticketera (CloudTickets) - Sistema Integral de Gestión, Venta y Validación de Tickets (NFC & QR)

[![Version](https://img.shields.io/badge/version-2.2.0-blue.svg)](file:///c:/0DE/Ticketera/README.md)
[![Node](https://img.shields.io/badge/Node.js-18%2B-green.svg)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB.svg)](https://react.dev/)
[![Flutter](https://img.shields.io/badge/Flutter-3.x-02569B.svg)](https://flutter.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-14%2B-336791.svg)](https://www.postgresql.org/)
[![WhatsApp Cloud API](https://img.shields.io/badge/WhatsApp_API-v20.0-25D366.svg)](https://developers.facebook.com/docs/whatsapp/cloud-api)
[![Cloudflare R2](https://img.shields.io/badge/Storage-Cloudflare_R2-F38020.svg)](https://www.cloudflare.com/products/r2/)

---

## 📌 Descripción del Proyecto

**Ticketera (CloudTickets)** es una plataforma tecnológica de nivel empresarial diseñada para la creación, administración, comercialización, distribución y validación de entradas a eventos mediante códigos **QR dinámicos** y pulseras/tarjetas **NFC**.

El ecosistema integra venta en línea con pasarela de pagos (Wompi) y transferencias bancarias, entrega instantánea omnicanal (**Meta WhatsApp Cloud API** y **Email Transaccional** con generación de boletas PDF en alta resolución), mapa interactivo de palcos/asientos con venta por abonos, gestión de promociones con beneficios de cortesía, control de accesos con reglas de ingreso extemporáneo (multas por tardanza) y una app móvil en Flutter para el personal de puerta.

---

## 🔖 Historial de Versiones y Changelog

| Versión | Fecha | Estado | Descripción de Cambios Principales |
| :--- | :---: | :---: | :--- |
| **v2.2.0** | 2026-11 | **Vigente (Actual)** | • Integración oficial de **Meta WhatsApp Cloud API v20.0** (envío automatizado de tickets en PDF, webhooks de entrega, reenvíos y plantillas verificadas).<br>• Módulo visual de **Palcos, Mesas y Asientos** (`/api/palcos`) con soporte para abonos a plazos.<br>• Módulo de **Códigos Promocionales y Beneficios de Cortesía** canjeables en barra/merchandising.<br>• Reglas y reportes de **Ingreso Extemporáneo / Multas por Tardanza** (`entry_deadline_time`, recargos).<br>• Capa de **Seguridad y Rate Limiting** avanzada por IP (login, checkout, lector QR, OTP) y soporte con detección GeoIP.<br>• Actualización completa de documentación de API, colección Postman, costos y propuestas 2026. |
| **v2.1.0** | 2026-07 | Previa | • Integración pasarela de pagos **Wompi** con validación de firmas SHA-256 e IPN webhooks.<br>• Almacenamiento distribuido de comprobantes en **Cloudflare R2**.<br>• Asignación y vinculación de tags NFC a tickets en tiempo real.<br>• Panel administrativo de reportes de ventas y embudos de conversión. |
| **v2.0.0** | 2026-01 | Previa | • Migración frontend a **React 18 + Vite** con empaquetado nativo en **Capacitor**.<br>• Desarrollo de app móvil de lectura en **Flutter** para escaneo QR y lectura NFC en puerta.<br>• Sistema de gestión de staff y permisos por evento. |
| **v1.0.0** | 2025-10 | Inicial | • Lanzamiento inicial de API REST en Node.js y Express.<br>• Base de datos relacional PostgreSQL con autenticación JWT y roles (`ADMIN`, `STAFF`, `CLIENT`). |

---

## 🛠️ Estructura del Repositorio

```text
Ticketera / CloudTickets
 ├── backend/                 --> API REST (Express.js, PostgreSQL, JWT, Wompi, WhatsApp API, R2)
 │    ├── sql/                --> Esquema de base de datos relacional (tablas, vistas, índices)
 │    ├── src/
 │    │    ├── middleware/    --> Autenticación JWT, control de roles y rate limiters
 │    │    ├── routes/        --> Endpoints (auth, events, orders, tickets, whatsapp, palcos, etc.)
 │    │    └── services/      --> Generación PDF (Puppeteer), WhatsApp, email (Resend), criptografía
 │    ├── API_DOCUMENTATION.md--> Documentación exhaustiva de endpoints de la API
 │    └── POSTMAN_COLLECTION_COMPLETA.json --> Colección lista para importar en Postman
 ├── fronted/                 --> Aplicación Web SPA y Móvil (React 18, Vite, Tailwind/CSS, Capacitor)
 │    ├── src/pages/Admin/    --> Módulos de administración (Eventos, Palcos, Reportes, Taquilla)
 │    └── src/pages/Public/   --> Portal de compra, selección de localidades y consulta de boletas
 ├── app_lectura/             --> Aplicación Móvil de Puerta (Flutter / Dart para Android & iOS)
 │    └── nfc_qr_reader_app/  --> Lector rápido QR y lector/grabador de tags NFC
 ├── DEPLOYMENT_COSTS.md      --> Desglose detallado de costos de infraestructura Cloud (Railway, Vercel, R2, WhatsApp)
 ├── PROPOSAL_TEMPLATE.md     --> Plantilla de propuesta comercial con tarifas recalculadas para 2026
 ├── Informes SQL.txt         --> Scripts de reportes y consultas analíticas para la BD
 └── *.bat                    --> Scripts de automatización en Windows (Ngrok, Git Push)
```

---

## 🚀 Capacidades y Módulos Destacados

### 1. 💬 Notificaciones Automáticas por WhatsApp (Meta Cloud API v20.0)
- **Generación Dinámica de Tickets**: Creación de PDFs con Puppeteer en alta nitidez, código QR firmado criptográficamente y dimensiones optimizadas para pantalla móvil e impresión.
- **Subida y CDN**: Carga instantánea a **Cloudflare R2** para servir URLs públicas seguras.
- **Envío Omnicanal**: Disparo automático del documento PDF al número telefónico del comprador mediante la API oficial de WhatsApp.
- **Control de Idempotencia**: Prevención de envíos duplicados con flags de auditoría (`whatsapp_status = 'SENT'`).
- **Webhooks**: Recepción de estados de entrega, lectura y soporte de plantillas aprobadas (Categoría *Utility*).

### 2. 🏟️ Grid de Palcos, Mesas y Venta por Abonos
- **Diseño del Venue**: Editor visual de plano con filas, columnas, distribución de tarima y asignación de asientos/mesas.
- **Venta a Plazos / Abonos**: Capacidad para reservar con cuota inicial (`min_initial_abono_cents`) y registro de abonos parciales con comprobantes de pago.

### 3. 🏷️ Códigos Promocionales y Beneficios de Cortesía
- Descuentos porcentuales o de monto fijo con restricciones de fecha, pedido mínimo y aforo máximo.
- Vinculación de beneficios adicionales (consumo de cortesía, merchandising) canjeables en barra desde la app o panel de staff.

### 4. ⏱️ Control de Ingresos Extemporáneos (Lateness & Multas)
- Parámetros por localidad: hora límite de ingreso (`entry_deadline_time`), recargo económico por llegada tardía (`lateness_surcharge_fee`) o requerimiento de autorización de administrador en puerta.

### 5. 🛡️ Seguridad Perimetral y Auditoría
- **Rate Limiters Diferenciados**: Políticas anti-fuerza bruta para Login (15 req/15min), Registro (5 req/hora), Checkout (8 req/min) y Escáner QR de taquilla (60 req/min).
- **Soporte con Detección GeoIP**: Formulario de atención al cliente con captura de IP, geolocalización (Ciudad, País, ISP) y tipo de conexión.

---

## 📋 Requisitos del Entorno

| Componente | Requisito Recomendado |
| :--- | :--- |
| **Node.js** | v18.x o v20.x LTS |
| **PostgreSQL** | v14.x, v15.x o v16.x |
| **Flutter SDK** | v3.19+ (requerido para compilar la app de lectura) |
| **Git** | v2.30+ |
| **Google Chrome / Chromium** | Requerido en producción por Puppeteer para renderizado de PDFs |

---

## ⚙️ Guía de Instalación y Puesta en Marcha

### 1. Base de Datos (PostgreSQL)

1. Crear la base de datos en PostgreSQL:
   ```sql
   CREATE DATABASE ticketdb;
   ```
2. Ejecutar el esquema y tablas base:
   ```bash
   psql -d ticketdb -f backend/sql/schema.sql
   ```

---

### 2. Backend API (`/backend`)

1. Acceder al directorio e instalar dependencias:
   ```bash
   cd backend
   npm install
   ```
2. Configurar el archivo `.env` tomando como base `.env.example`:
   ```bash
   cp .env.example .env
   ```
3. Completar las credenciales clave:
   ```ini
   PORT=4000
   DATABASE_URL=postgres://usuario:password@localhost:5432/ticketdb
   JWT_SECRET=tu_jwt_secret_64_caracteres
   TICKET_SECRET=tu_ticket_secret_64_caracteres
   
   # Cloudflare R2
   R2_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
   R2_ACCESS_KEY_ID=tu_r2_access_key
   R2_SECRET_ACCESS_KEY=tu_r2_secret_key
   R2_BUCKET=comprobantes-ticketera
   R2_PUBLIC_BASE_URL=https://assets.tudominio.com
   
   # Meta WhatsApp Cloud API
   WHATSAPP_ACCESS_TOKEN=tu_meta_token_permanente
   WHATSAPP_PHONE_NUMBER_ID=tu_phone_number_id
   WHATSAPP_VERIFY_TOKEN=tu_webhook_verify_token
   WHATSAPP_TEMPLATE_NAME=envio_ticket_pdf
   
   # Pasarela Wompi
   WOMPI_PUBLIC_KEY=pub_prod_xxx
   WOMPI_INTEGRITY_SECRET=prod_integrity_secret
   WOMPI_EVENTS_SECRET=prod_events_secret
   ```
4. Iniciar en modo desarrollo:
   ```bash
   npm run dev
   ```

---

### 3. Frontend Web (`/fronted`)

1. Acceder al directorio e instalar dependencias:
   ```bash
   cd fronted
   npm install
   ```
2. Crear archivo `.env`:
   ```env
   VITE_API_URL=http://localhost:4000/api
   ```
3. Iniciar el servidor local de Vite:
   ```bash
   npm run dev
   ```
4. *(Opcional)* Para sincronizar con dispositivo Android mediante Capacitor:
   ```bash
   npm run build
   npx cap sync android
   npx cap open android
   ```

---

### 4. App Móvil Lectora (`/app_lectura/nfc_qr_reader_app`)

1. Acceder al proyecto de Flutter:
   ```bash
   cd app_lectura/nfc_qr_reader_app
   flutter pub get
   ```
2. Conectar un dispositivo físico con sensor NFC y ejecutar:
   ```bash
   flutter run
   ```

---

## 🔌 Resumen de Endpoints de la API

| Módulo | Método | Endpoint | Descripción | Acceso |
| :--- | :---: | :--- | :--- | :--- |
| **Auth** | `POST` | `/api/auth/login` | Autenticación y retorno de JWT | Público |
| **Auth** | `POST` | `/api/auth/register` | Registro de nuevos clientes | Público (Rate-limit) |
| **Eventos** | `GET` | `/api/events` | Listado de eventos activos | Público |
| **Eventos** | `POST` | `/api/events` | Crear nuevo evento | ADMIN / STAFF |
| **Palcos** | `GET` | `/api/palcos/events/:id/grid` | Obtener plano de asientos/palcos | Público |
| **Palcos** | `POST` | `/api/palcos/events/:id/grid` | Guardar configuración y plano del venue | ADMIN / STAFF |
| **Localidades** | `GET` | `/api/ticket-types?eventId=1` | Localidades y precios disponibles | Público |
| **Órdenes** | `POST` | `/api/checkout/start` | Iniciar pago vía Wompi Checkout | CLIENT |
| **Órdenes** | `POST` | `/api/orders/manual-reserve` | Crear reserva para pago por transferencia | CLIENT / STAFF |
| **WhatsApp** | `POST` | `/api/whatsapp/send-order-tickets` | Generar PDFs, subir a R2 y enviar por WhatsApp | ADMIN / STAFF |
| **WhatsApp** | `POST` | `/api/tickets/:id/resend-whatsapp` | Reenvío individual de ticket a un número móvil | CLIENT / STAFF |
| **Promociones** | `POST` | `/api/events/:id/promo-codes` | Crear código de descuento y beneficios | ADMIN / STAFF |
| **Validación** | `POST` | `/api/validate-ticket` | Escaneo y validación de entrada en puerta | Header `x-api-key` |
| **Reportes** | `GET` | `/api/reports/events/:id/summary` | Resumen de ventas, aforo y multas extemporáneas | ADMIN / STAFF |
| **Soporte** | `POST` | `/api/support/contact` | Mensaje de contacto con auditoría GeoIP | Público (Rate-limit) |

---

## 💰 Estimación de Costos de Despliegue (2026)

*Presupuesto mensual base de infraestructura cloud (Tasa de referencia: 1 USD ≈ 4.100 COP):*

- **Railway (Backend Node.js + PostgreSQL)**: ~$25.00 USD / mes (≈ $102.500 COP)
- **Vercel Pro (Frontend React SPA)**: ~$20.00 USD / mes (≈ $82.000 COP)
- **Cloudflare R2 (Almacenamiento de boletas y comprobantes)**: ~$0.75 USD / mes (≈ $3.075 COP)
- **Meta WhatsApp Cloud API**: **1.000 conversaciones gratuitas al mes**. Envíos adicionales de boletas PDF: ~$0.0125 USD (≈ $51,25 COP) por mensaje.
- **Total Fijo Base:** **≈ $191.675 COP / mes**.

---

## 📚 Enlaces a Documentación Detallada

- 📖 [Documentación Técnica Detallada de la API](file:///c:/0DE/Ticketera/backend/API_DOCUMENTATION.md)
- 📮 [Colección Completa de Postman v2.1](file:///c:/0DE/Ticketera/backend/POSTMAN_COLLECTION_COMPLETA.json)
- ☁️ [Guía y Estimación de Costos Cloud 2026](file:///c:/0DE/Ticketera/DEPLOYMENT_COSTS.md)
- 💼 [Plantilla de Propuesta Comercial para Clientes](file:///c:/0DE/Ticketera/PROPOSAL_TEMPLATE.md)
