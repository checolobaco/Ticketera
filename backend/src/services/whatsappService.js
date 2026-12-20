const axios = require('axios');
const db = require('../db');
const puppeteer = require('puppeteer');
const QRCode = require('qrcode');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const { buildTicketPdfHtml, PUPPETEER_LAUNCH_OPTIONS, QR_CENTER_LOGO_URL } = require('./emailService');

// Inicializar cliente R2/S3
const r2Client = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  }
});

/**
 * Normaliza y limpia un número telefónico colombiano para WhatsApp API
 */
function sanitizePhoneNumber(phone) {
  if (!phone) return null;
  // Quitar cualquier carácter que no sea número
  let cleaned = String(phone).replace(/\D/g, '');
  // Si tiene 10 dígitos (ej. 3001234567), le anteponemos el código de país de Colombia (57)
  if (cleaned.length === 10) {
    cleaned = '57' + cleaned;
  }
  // Validar formato celular colombiano (debe tener 12 dígitos iniciando por 57)
  if (cleaned.length !== 12 || !cleaned.startsWith('57')) {
    throw new Error(`El número telefónico "${phone}" es inválido. Debe tener 10 dígitos (ejemplo: 3001234567).`);
  }
  return cleaned;
}

/**
 * Envía un mensaje de WhatsApp con un archivo PDF adjunto
 */
async function sendPDFWhatsApp({ to, pdfUrl, filename, caption, templateName, templateLanguage = 'es', bodyParameters = [] }) {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || process.env.ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    throw new Error('Variables de entorno de WhatsApp (WHATSAPP_ACCESS_TOKEN o WHATSAPP_PHONE_NUMBER_ID) no configuradas.');
  }

  const cleanedTo = sanitizePhoneNumber(to);
  if (!cleanedTo) {
    throw new Error(`El número telefónico "${to}" no es válido.`);
  }

  const url = `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`;
  let payload = {};

  if (templateName) {
    // Escenario A: Mensaje de Plantilla con cabecera de tipo Documento
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanedTo,
      type: 'template',
      template: {
        name: templateName,
        language: { code: templateLanguage },
        components: [
          {
            type: 'header',
            parameters: [
              {
                type: 'document',
                document: { link: pdfUrl, filename }
              }
            ]
          }
        ]
      }
    };

    if (bodyParameters && bodyParameters.length > 0) {
      payload.template.components.push({
        type: 'body',
        parameters: bodyParameters.map(param => ({ type: 'text', text: String(param) }))
      });
    }
  } else {
    // Escenario B: Mensaje de sesión libre (ventana de 24h activa)
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanedTo,
      type: 'document',
      document: {
        link: pdfUrl,
        filename,
        caption: caption || ''
      }
    };
  }

  try {
    let response;
    let retries = 3;
    const httpsAgent = new (require('https').Agent)({ keepAlive: false, family: 4 });
    
    while (retries > 0) {
      try {
        response = await axios.post(url, payload, {
          headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'Connection': 'close'
          },
          httpsAgent
        });
        break; // Éxito
      } catch (err) {
        retries--;
        // Si el error es de red (como ECONNRESET) o un error temporal 5xx, reintentamos
        if (retries > 0 && (!err.response || err.response.status >= 500 || err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT')) {
          console.warn(`⚠️ Error de red enviando WhatsApp a ${cleanedTo} (${err.message}). Reintentando en 2s...`);
          await new Promise(res => setTimeout(res, 2000));
        } else {
          throw err;
        }
      }
    }

    return response.data;
  } catch (error) {
    const metaError = error?.response?.data?.error;
    if (metaError) {
      console.error('❌ Error devuelto por Meta WhatsApp Cloud API:', JSON.stringify(metaError, null, 2));
      if (metaError.code === 100 || metaError.error_subcode === 33) {
        console.error(`💡 PISTA DE CONFIGURACIÓN: El ID "${phoneNumberId}" configurado en WHATSAPP_PHONE_NUMBER_ID corresponde al WABA ID (WhatsApp Business Account ID), no al "Phone Number ID". Debes copiar el "ID del número de teléfono" desde el panel de Meta Developer.`);
      }
      if (metaError.code === 131047) {
        console.error(`💡 POLÍTICA DE 24h DE META (Error 131047): Han pasado más de 24 horas desde que el cliente escribió por última vez a este número de WhatsApp. Para enviar boletas e iniciar conversaciones fuera de las 24h, debes crear una Plantilla (Template) en Meta Developer Console y configurar WHATSAPP_TEMPLATE_NAME en Railway.`);
      }
    }
    throw error;
  }
}

/**
 * Flujo completo para un orderId: genera PDFs de tickets, los sube a Cloudflare R2 y los envía por WhatsApp
 */
async function sendTicketsWhatsAppForOrder(orderId, toPhoneNumberOverride = null, templateOptions = null) {
  let browser = null;
  try {
    // 1. Obtener la orden de la base de datos
    const { rows: orders } = await db.query(
      `SELECT id, buyer_name, buyer_email, buyer_phone, whatsapp_status FROM orders WHERE id = $1`, [orderId]
    );

    if (!orders.length) throw new Error('ORDEN_NO_ENCONTRADA');
    const order = orders[0];

    if (order.whatsapp_status === 'SENT' && !toPhoneNumberOverride) {
      console.log(`ℹ️ [WhatsApp] Las entradas de la orden #${orderId} ya fueron enviadas por WhatsApp anteriormente. Omitiendo duplicado.`);
      return { success: true, skipped: true, reason: 'ALREADY_SENT' };
    }

    // Determinar destinatario
    const recipient = sanitizePhoneNumber(toPhoneNumberOverride || order.buyer_phone);
    if (!recipient) {
      throw new Error(`La orden no contiene un número telefónico de comprador válido: "${order.buyer_phone}"`);
    }

    // 2. Obtener tickets asociados a la orden
    const { rows: tickets } = await db.query(
      `SELECT
          t.*,
          tt.name AS type_name,
          tt.entries_per_ticket,
          tt.entry_deadline_time,
          e.name AS event_name,
          e.start_datetime,
          e.ticket_image_url,
          e.organizer_name,
          e.organizer_nit,
          e.pulep_code,
          COALESCE((
            SELECT json_agg(
              json_build_object(
                'id', bc.id,
                'benefit_name', bc.benefit_name,
                'benefit_description', bc.benefit_description,
                'total_quantity', bc.total_quantity,
                'redeemed_quantity', bc.redeemed_quantity,
                'status', bc.status
              )
              ORDER BY bc.id ASC
            )
            FROM ticket_benefit_claims bc
            WHERE bc.ticket_id = t.id
          ), '[]'::json) AS benefit_claims
      FROM tickets t
      JOIN ticket_types tt ON tt.id = t.ticket_type_id
      JOIN events e ON e.id = tt.event_id
      WHERE t.order_id = $1
      ORDER BY t.id ASC`,
      [orderId]
    );

    if (!tickets.length) throw new Error('LA_ORDEN_NO_TIENE_TICKETS');

    const bucket = process.env.R2_BUCKET;
    const publicBase = process.env.R2_PUBLIC_BASE_URL;

    if (!bucket || !publicBase) {
      throw new Error('Variables de entorno de Cloudflare R2 (R2_BUCKET o R2_PUBLIC_BASE_URL) no configuradas.');
    }

    // 3. Iniciar Puppeteer
    browser = await puppeteer.launch(PUPPETEER_LAUNCH_OPTIONS);
    const sentResults = [];

    // 4. Generar y subir cada ticket secuencialmente (Imágenes y QR nítidos en alta calidad)
    for (const t of tickets) {
      const page = await browser.newPage();
      const finalHolderName = order.buyer_name || 'Cliente';
      
      // QR nítido con nivel de corrección de error alto (Q) para soportar el logo central perfectamente sin borrosidad
      const qrDataUri = await QRCode.toDataURL(t.qr_payload || t.unique_code, { 
        margin: 1, 
        width: 500,
        errorCorrectionLevel: 'Q'
      });

      // Generar HTML
      const pdfHtml = buildTicketPdfHtml({
        order: { buyer_name: finalHolderName, buyer_email: order.buyer_email },
        ticket: t,
        qrDataUri,
        qrLogoUrl: QR_CENTER_LOGO_URL
      });

      // Esperar a que TODAS las imágenes externas (evento y logo del QR) carguen completamente
      await page.setContent(pdfHtml, { waitUntil: 'load', timeout: 60000 });

      // Optimización automática de peso: comprimir y reescalar imágenes pesadas en el DOM antes de generar el PDF
      await page.evaluate(async () => {
        const images = Array.from(document.querySelectorAll('img'));
        for (const img of images) {
          // No tocar el QR si ya es un data URI pequeño
          if (!img.src) continue;
          try {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const maxDim = 700; // Máximo 700px para el banner o logos
            let w = img.naturalWidth || img.width || 700;
            let h = img.naturalHeight || img.height || 500;
            if (w > maxDim || h > maxDim) {
              if (w > h) {
                h = Math.round((h * maxDim) / w);
                w = maxDim;
              } else {
                w = Math.round((w * maxDim) / h);
                h = maxDim;
              }
              canvas.width = w;
              canvas.height = h;
              ctx.drawImage(img, 0, 0, w, h);
              img.src = canvas.toDataURL('image/jpeg', 0.82);
            }
          } catch (e) {
            // Continuar si hay algún detalle de carga
          }
        }
      });
      
      // Renderizar el PDF con máxima nitidez y peso ultra reducido
      const pdfBytes = await page.pdf({
        width: '215.9mm',
        height: '170.7mm',
        printBackground: true,
        margin: { top: '4mm', bottom: '4mm', left: '4mm', right: '4mm' },
        preferCSSPageSize: true
      });
      await page.close();

      const pdfBuffer = Buffer.from(pdfBytes);
      const filename = `ticket-${t.id}-${t.unique_code}.pdf`;
      const key = `tickets/${orderId}/${filename}`;

      // 5. Subir a Cloudflare R2 con reintentos
      let r2Retries = 3;
      while (r2Retries > 0) {
        try {
          await r2Client.send(new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: pdfBuffer,
            ContentType: 'application/pdf'
          }));
          break; // Exito
        } catch (err) {
          r2Retries--;
          if (r2Retries === 0) throw err;
          console.warn(`⚠️ Error subiendo a R2 (intento fallido, reintentando en 1s): ${err.message}`);
          await new Promise(res => setTimeout(res, 1000));
        }
      }

      const pdfPublicUrl = `${publicBase}/${key}`;
      console.log(`[R2] Subido PDF del ticket ${t.id} a R2 exitosamente: ${pdfPublicUrl}`);

      // 6. Enviar por WhatsApp
      console.log(`[WhatsApp] Enviando ticket ${t.id} al número ${recipient}...`);
      
      const payloadOptions = {
        to: recipient,
        pdfUrl: pdfPublicUrl,
        filename: `Ticket_${t.id}_${t.type_name.replace(/\s+/g, '_')}.pdf`,
        caption: `¡Hola, ${finalHolderName}! Aquí tienes tu ticket digital para ${t.event_name}.`
      };

      const envTemplateName = process.env.WHATSAPP_TEMPLATE_NAME || 'envio_ticket_pdf';
      const envTemplateLang = process.env.WHATSAPP_TEMPLATE_LANG || 'es';
      
      const backendBaseUrl = process.env.BACKEND_URL || 'https://api.cloud-tickets.com';
      const frontendBaseUrl = process.env.FRONTEND_URL || 'https://app.cloud-tickets.com';
      
      const ticketWalletUrl = process.env.ENABLE_GOOGLE_WALLET === 'true'
        ? `${backendBaseUrl}/api/tickets/${t.id}/wallet`
        : `${frontendBaseUrl}/my-tickets?id=${t.id}`;

      const activeTemplateName = (templateOptions && templateOptions.templateName) ? templateOptions.templateName : envTemplateName;
      const defaultBodyParameters = activeTemplateName === 'envio_ticket_pdf'
        ? [finalHolderName, t.event_name, String(orderId)]
        : [finalHolderName, t.event_name, String(orderId), ticketWalletUrl];

      if (templateOptions && templateOptions.templateName) {
        payloadOptions.templateName = templateOptions.templateName;
        payloadOptions.templateLanguage = templateOptions.templateLanguage || envTemplateLang;
        payloadOptions.bodyParameters = templateOptions.bodyParameters || defaultBodyParameters;
      } else if (envTemplateName) {
        payloadOptions.templateName = envTemplateName;
        payloadOptions.templateLanguage = envTemplateLang;
        payloadOptions.bodyParameters = defaultBodyParameters;
      }

      const waResult = await sendPDFWhatsApp(payloadOptions);

      sentResults.push({
        ticketId: t.id,
        pdfUrl: pdfPublicUrl,
        whatsappMessageId: waResult?.messages?.[0]?.id
      });
    }

    // Marca la orden como enviada por WhatsApp en la BD para garantizar idempotencia
    await db.query(
      `UPDATE orders SET whatsapp_status = 'SENT', whatsapp_sent_at = NOW() WHERE id = $1`,
      [orderId]
    );

    return { success: true, results: sentResults };

  } catch (error) {
    const errorDetails = error.response?.data ? JSON.stringify(error.response.data, null, 2) : error.message;
    console.error(`❌ Error en sendTicketsWhatsAppForOrder para orden ${orderId}:`, errorDetails);
    throw new Error(errorDetails);
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

/**
 * Envía un mensaje de texto de WhatsApp con el código OTP
 */
async function sendOTPWhatsApp({ toPhone, otpCode }) {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || process.env.ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    console.warn('⚠️ Variables de entorno de WhatsApp no configuradas para envío de OTP.');
    return { success: false, reason: 'WHATSAPP_NOT_CONFIGURED' };
  }

  try {
    const cleanedTo = sanitizePhoneNumber(toPhone);
    if (!cleanedTo) return { success: false, reason: 'INVALID_PHONE' };

    const url = `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanedTo,
      type: 'text',
      text: {
        preview_url: false,
        body: `🔑 *CloudTickets - Código de Verificación*\n\nTu código de acceso es: *${otpCode}*\n\nEste código vence en 10 minutos.`
      }
    };

    let response;
    let retries = 3;
    const httpsAgent = new (require('https').Agent)({ keepAlive: false, family: 4 });

    while (retries > 0) {
      try {
        response = await axios.post(url, payload, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'Connection': 'close'
          },
          httpsAgent
        });
        break; // Éxito
      } catch (err) {
        retries--;
        if (retries > 0 && (!err.response || err.response.status >= 500 || err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT')) {
          console.warn(`⚠️ Error de red enviando OTP por WhatsApp a ${cleanedTo} (${err.message}). Reintentando...`);
          await new Promise(res => setTimeout(res, 2000));
        } else {
          throw err;
        }
      }
    }

    console.log(`✅ Código OTP ${otpCode} enviado por WhatsApp a ${cleanedTo}`);
    return { success: true, data: response.data };
  } catch (err) {
    console.error(`❌ Error enviando OTP por WhatsApp a ${toPhone}:`, err?.response?.data || err.message);
    return { success: false, error: err?.response?.data || err.message };
  }
}

/**
 * Envía un mensaje de plantilla de texto a través de WhatsApp Cloud API
 */
async function sendTemplateWhatsApp({ to, templateName, templateLanguage = 'es', bodyParameters = [], headerImageUrl = null }) {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || process.env.ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    throw new Error('Variables de entorno de WhatsApp (WHATSAPP_ACCESS_TOKEN o WHATSAPP_PHONE_NUMBER_ID) no configuradas.');
  }

  const cleanedTo = sanitizePhoneNumber(to);
  if (!cleanedTo) {
    throw new Error(`El número telefónico "${to}" es inválido.`);
  }

  const components = [];

  if (headerImageUrl) {
    components.push({
      type: 'header',
      parameters: [
        {
          type: 'image',
          image: { link: headerImageUrl }
        }
      ]
    });
  }

  if (bodyParameters && bodyParameters.length > 0) {
    components.push({
      type: 'body',
      parameters: bodyParameters.map(param => ({ type: 'text', text: String(param) }))
    });
  }

  const url = `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`;
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanedTo,
    type: 'template',
    template: {
      name: templateName,
      language: { code: templateLanguage }
    }
  };

  if (components.length > 0) {
    payload.template.components = components;
  }

  const httpsAgent = new (require('https').Agent)({ keepAlive: false, family: 4 });
  let response;
  let retries = 3;

  while (retries > 0) {
    try {
      response = await axios.post(url, payload, {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'Connection': 'close'
        },
        httpsAgent,
        timeout: 15000
      });
      break;
    } catch (err) {
      retries--;
      if (retries > 0 && (!err.response || err.response.status >= 500 || err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT')) {
        console.warn(`⚠️ Error de red enviando plantilla WhatsApp a ${cleanedTo} (${err.message}). Reintentando en 2s...`);
        await new Promise(res => setTimeout(res, 2000));
      } else {
        throw err;
      }
    }
  }

  return response.data;
}

/**
 * Envío masivo de recordatorios/notificaciones por tipo de ticket (ej. Cortesia)
 */
async function sendMassWhatsAppByTicketType({
  eventId = null,
  ticketTypeId = null,
  ticketTypeName = null,
  templateName = 'recordatorio_ingreso_evento',
  templateLanguage = 'es',
  dryRun = false,
  customBodyParameters = null
}) {
  if (!ticketTypeId && !ticketTypeName) {
    throw new Error('Debes proporcionar "ticketTypeId" o "ticketTypeName" para realizar el envío masivo.');
  }

  // Consulta los compradores únicos con órdenes pagadas y tickets vigentes
  let query = `
    SELECT DISTINCT ON (o.buyer_phone)
        o.buyer_phone,
        o.buyer_name,
        o.id AS order_id,
        t.id AS ticket_id,
        tt.id AS ticket_type_id,
        tt.name AS ticket_type_name,
        COALESCE(tt.entry_deadline_time, '11:00 PM') AS entry_deadline_time,
        COALESCE(tt.lateness_surcharge_fee, 30000) AS lateness_surcharge_fee,
        e.id AS event_id,
        e.name AS event_name
    FROM tickets t
    JOIN ticket_types tt ON tt.id = t.ticket_type_id
    JOIN events e ON e.id = tt.event_id
    JOIN orders o ON o.id = t.order_id
    WHERE o.status = 'PAID'
      AND (t.status IS NULL OR t.status != 'CANCELLED')
  `;

  const params = [];
  let paramIdx = 1;

  if (eventId) {
    query += ` AND e.id = $${paramIdx++}`;
    params.push(eventId);
  }

  if (ticketTypeId) {
    query += ` AND tt.id = $${paramIdx++}`;
    params.push(ticketTypeId);
  } else if (ticketTypeName) {
    query += ` AND LOWER(tt.name) LIKE LOWER($${paramIdx++})`;
    params.push(`%${ticketTypeName}%`);
  }

  query += ` ORDER BY o.buyer_phone, t.id ASC`;

  const { rows: recipients } = await db.query(query, params);

  if (!recipients.length) {
    return {
      success: true,
      totalFound: 0,
      sentCount: 0,
      failedCount: 0,
      message: 'No se encontraron compradores con boletas pagadas para el filtro especificado.',
      results: []
    };
  }

  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      totalFound: recipients.length,
      sampleRecipients: recipients.map(r => ({
        buyerName: r.buyer_name,
        buyerPhone: r.buyer_phone,
        ticketType: r.ticket_type_name,
        deadline: r.entry_deadline_time,
        fee: r.lateness_surcharge_fee,
        parametersPreview: [
          r.buyer_name || 'Cliente',
          r.event_name,
          r.ticket_type_name,
          r.entry_deadline_time,
          Number(r.lateness_surcharge_fee).toLocaleString('es-CO')
        ]
      }))
    };
  }

  const results = [];
  let sentCount = 0;
  let failedCount = 0;

  for (const r of recipients) {
    const formattedFee = Number(r.lateness_surcharge_fee || 30000).toLocaleString('es-CO');
    const bodyParameters = Array.isArray(customBodyParameters) && customBodyParameters.length > 0
      ? customBodyParameters
      : [
          r.buyer_name || 'Cliente',
          r.event_name,
          r.ticket_type_name,
          r.entry_deadline_time,
          formattedFee
        ];

    try {
      const waRes = await sendTemplateWhatsApp({
        to: r.buyer_phone,
        templateName,
        templateLanguage,
        bodyParameters
      });

      sentCount++;
      results.push({
        phone: r.buyer_phone,
        buyerName: r.buyer_name,
        orderId: r.order_id,
        status: 'SENT',
        messageId: waRes?.messages?.[0]?.id
      });
    } catch (err) {
      failedCount++;
      const errorMsg = err.response?.data?.error?.message || err.message;
      results.push({
        phone: r.buyer_phone,
        buyerName: r.buyer_name,
        orderId: r.order_id,
        status: 'FAILED',
        error: errorMsg
      });
    }

    // Retardo de 150ms para respetar límites de la API de Meta
    await new Promise(resolve => setTimeout(resolve, 150));
  }

  return {
    success: true,
    totalFound: recipients.length,
    sentCount,
    failedCount,
    results
  };
}

/**
 * Envío masivo de campañas de difusión (Broadcast / Marketing)
 * Soporta:
 *  - Lista directa de números en array: ["3001234567", "573109876543", ...]
 *  - O compradores desde la base de datos (fromDatabase: true, eventId opcional)
 */
async function sendBroadcastWhatsApp({
  phoneNumbers = [],
  fromDatabase = false,
  eventId = null,
  templateName,
  templateLanguage = 'es',
  bodyParameters = [],
  headerImageUrl = null,
  dryRun = false
}) {
  if (!templateName) {
    throw new Error('El parámetro "templateName" es obligatorio.');
  }

  let targets = [];

  // Opción A: Obtener compradores con órdenes pagadas desde la base de datos
  if (fromDatabase) {
    let dbQuery = `
      SELECT DISTINCT o.buyer_phone, o.buyer_name
      FROM orders o
      JOIN tickets t ON t.order_id = o.id
      JOIN ticket_types tt ON tt.id = t.ticket_type_id
      WHERE o.status = 'PAID'
        AND o.buyer_phone IS NOT NULL
    `;
    const params = [];
    if (eventId) {
      dbQuery += ` AND tt.event_id = $1`;
      params.push(eventId);
    }
    const { rows } = await db.query(dbQuery, params);
    targets = rows.map(r => ({
      phone: r.buyer_phone,
      name: r.buyer_name || 'Cliente'
    }));
  }

  // Opción B: Teléfonos enviados directamente en el payload
  if (Array.isArray(phoneNumbers) && phoneNumbers.length > 0) {
    for (const item of phoneNumbers) {
      if (typeof item === 'string') {
        targets.push({ phone: item, name: 'Cliente' });
      } else if (item && typeof item === 'object' && item.phone) {
        targets.push({ phone: item.phone, name: item.name || 'Cliente' });
      }
    }
  }

  // Sanitizar y desduplicar números telefónicos
  const seenPhones = new Set();
  const validTargets = [];
  const invalidTargets = [];

  for (const t of targets) {
    try {
      const sanitized = sanitizePhoneNumber(t.phone);
      if (!seenPhones.has(sanitized)) {
        seenPhones.add(sanitized);
        validTargets.push({ ...t, sanitizedPhone: sanitized });
      }
    } catch (e) {
      invalidTargets.push({ phone: t.phone, reason: e.message });
    }
  }

  if (validTargets.length === 0) {
    return {
      success: false,
      message: 'No se encontraron números telefónicos válidos para el envío.',
      invalidTargets
    };
  }

  // Modo simulación (Dry Run): Retorna el análisis sin enviar
  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      totalValidTargets: validTargets.length,
      totalInvalid: invalidTargets.length,
      sampleTargets: validTargets.slice(0, 10).map(t => ({
        phone: t.sanitizedPhone,
        name: t.name
      })),
      invalidTargets: invalidTargets.slice(0, 10)
    };
  }

  const results = [];
  let sentCount = 0;
  let failedCount = 0;

  for (const t of validTargets) {
    // Si bodyParameters contiene "{{name}}", reemplaza por el nombre del cliente si está disponible
    let perTargetParams = [...bodyParameters];
    if (perTargetParams.length === 1 && perTargetParams[0] === '{{name}}') {
      perTargetParams = [t.name];
    }

    try {
      const res = await sendTemplateWhatsApp({
        to: t.sanitizedPhone,
        templateName,
        templateLanguage,
        bodyParameters: perTargetParams,
        headerImageUrl
      });

      sentCount++;
      results.push({
        phone: t.sanitizedPhone,
        name: t.name,
        status: 'SENT',
        messageId: res?.messages?.[0]?.id
      });
    } catch (err) {
      failedCount++;
      results.push({
        phone: t.sanitizedPhone,
        name: t.name,
        status: 'FAILED',
        error: err.response?.data?.error?.message || err.message
      });
    }

    // Intervalo de 100ms para respetar límites de concurrencia de WhatsApp Cloud API
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  return {
    success: true,
    totalTargets: validTargets.length,
    sentCount,
    failedCount,
    results
  };
}

/**
 * Envía una notificación por WhatsApp informando al cliente que su abono fue aprobado
 * y mostrando su saldo pendiente.
 * Plantilla recomendada en Meta/Facebook: `abono_aprobado_cloudtickets` (UTILITY, es)
 */
async function sendInstallmentApprovedWhatsApp({ to, buyerName, eventName, orderId, amountPaidCents, remainingBalanceCents }) {
  if (!to) return { success: false, skipped: true, reason: 'NO_PHONE' };

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || process.env.ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    throw new Error('Variables de entorno de WhatsApp (WHATSAPP_ACCESS_TOKEN o WHATSAPP_PHONE_NUMBER_ID) no configuradas.');
  }

  const cleanedTo = sanitizePhoneNumber(to);
  const templateName = process.env.WHATSAPP_INSTALLMENT_TEMPLATE_NAME || 'abono_aprobado_cloudtickets';
  const templateLanguage = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es';
  const amountFormatted = Math.round(Number(amountPaidCents || 0) / 100).toLocaleString('es-CO');
  const balanceFormatted = Math.round(Number(remainingBalanceCents || 0) / 100).toLocaleString('es-CO');

  const url = `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`;
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanedTo,
    type: 'template',
    template: {
      name: templateName,
      language: { code: templateLanguage },
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: String(buyerName || 'Cliente') },
            { type: 'text', text: String(eventName || 'Evento') },
            { type: 'text', text: String(orderId) },
            { type: 'text', text: amountFormatted },
            { type: 'text', text: balanceFormatted }
          ]
        }
      ]
    }
  };

  const httpsAgent = new (require('https').Agent)({ keepAlive: false, family: 4 });
  const response = await axios.post(url, payload, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Connection': 'close'
    },
    httpsAgent
  });

  return { success: true, data: response.data };
}

/**
 * Envía un recordatorio de saldo pendiente por WhatsApp usando la plantilla
 * `recordatorio_saldo_cloudtickets` (6 parámetros en body).
 */
async function sendInstallmentReminderWhatsApp({ to, buyerName, eventName, orderId, totalPaidCents, remainingBalanceCents }) {
  if (!to) throw new Error('El cliente no tiene número de teléfono registrado.');

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || process.env.ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    throw new Error('Variables de entorno de WhatsApp (WHATSAPP_ACCESS_TOKEN o WHATSAPP_PHONE_NUMBER_ID) no configuradas.');
  }

  const cleanedTo = sanitizePhoneNumber(to);
  const templateName = process.env.WHATSAPP_INSTALLMENT_REMINDER_TEMPLATE_NAME || 'recordatorio_saldo_cloudtickets';
  const templateLanguage = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es';
  const paidFormatted = Math.round(Number(totalPaidCents || 0) / 100).toLocaleString('es-CO');
  const balanceFormatted = Math.round(Number(remainingBalanceCents || 0) / 100).toLocaleString('es-CO');
  const baseUrl = String(process.env.FRONTEND_URL || 'https://cloud-tickets.com').replace(/\/+$/, '');
  const myTicketsUrl = `${baseUrl}/my-tickets`;

  const url = `https://graph.facebook.com/v20.0/${phoneNumberId}/messages`;
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanedTo,
    type: 'template',
    template: {
      name: templateName,
      language: { code: templateLanguage },
      components: [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: String(buyerName || 'Cliente') },
            { type: 'text', text: String(eventName || 'Evento') },
            { type: 'text', text: String(orderId) },
            { type: 'text', text: paidFormatted },
            { type: 'text', text: balanceFormatted },
            { type: 'text', text: myTicketsUrl }
          ]
        }
      ]
    }
  };

  const httpsAgent = new (require('https').Agent)({ keepAlive: false, family: 4 });
  const response = await axios.post(url, payload, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Connection': 'close'
    },
    httpsAgent
  });

  return { success: true, data: response.data };
}

module.exports = {
  sendPDFWhatsApp,
  sendTicketsWhatsAppForOrder,
  sendOTPWhatsApp,
  sendTemplateWhatsApp,
  sendMassWhatsAppByTicketType,
  sendBroadcastWhatsApp,
  sendInstallmentApprovedWhatsApp,
  sendInstallmentReminderWhatsApp
};

