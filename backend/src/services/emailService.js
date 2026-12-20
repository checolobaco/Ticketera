const { Resend } = require('resend');
const QRCode = require('qrcode');
const puppeteer = require('puppeteer');
const db = require('../db');
const {
  createAdminOrderActionToken,
  getFrontendBaseUrl
} = require('./adminOrderActionService');
const clean = (val) => {
  if (val === null || val === undefined || String(val).toLowerCase() === 'null') return '';
  return String(val).trim();
};
const resend = new Resend(process.env.RESEND_API_KEY);

const QR_CENTER_LOGO_URL =
  process.env.QR_CENTER_LOGO_URL ||
  'https://cdn.cloud-tickets.com/CT_simbolo_G.jpg';

// P3: Opciones de lanzamiento optimizadas para Puppeteer (alto rendimiento, sin crash de single-process)
const PUPPETEER_LAUNCH_OPTIONS = {
  headless: 'new',
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--no-zygote',
    '--disable-gpu',
    '--disable-accelerated-2d-canvas',
    '--no-first-run',
    '--no-default-browser-check'
  ]
};

function formatDateES(dateStr) {
  try {
    return new Date(dateStr).toLocaleString('es-CO', {
      timeZone: 'America/Bogota',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return '';
  }
}
function getMultiEntryText(ticket) {
  const totalEntries = Number(ticket.allowed_entries || ticket.entries_per_ticket || 1);

  if (totalEntries <= 1) return '';

  return `Este ticket permite ${totalEntries} ingresos.`;
}

function normalizeBenefitClaims(ticket) {
  const raw = ticket?.benefit_claims;

  if (!raw) return [];
  if (Array.isArray(raw)) return raw;

  try {
    return typeof raw === 'string' ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function buildBenefitsHtml(ticket) {
  const benefits = normalizeBenefitClaims(ticket);

  if (!benefits.length) return '';

  const items = benefits
    .map((benefit) => {
      const qty = Number(benefit.total_quantity || benefit.totalQuantity || 1);
      const name = benefit.benefit_name || benefit.benefitName || 'Beneficio';
      const description = clean(benefit.benefit_description || benefit.benefitDescription);
      return `<li><b>${name}</b>${qty > 1 ? ` x${qty}` : ''}${description ? `: ${description}` : ''}</li>`;
    })
    .join('');

  return `
    <div style="margin-top:12px;padding:12px 14px;border-radius:12px;background:#ecfdf3;border:1px solid #a6f4c5;color:#166534;font-size:13px;">
      <div style="font-weight:800;margin-bottom:6px;">Beneficios incluidos</div>
      <ul style="margin:0;padding-left:18px;">${items}</ul>
    </div>
  `;
}
// ---------- HTML del correo (bonito) ----------
function buildEmailHtml({ buyerName, eventName, ticketCardsHtml }) {
  return `
<!doctype html>
<html>
<body style="margin:0;background:#F3F4F6;padding:20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:640px;margin:0 auto;">
    <div style="background:#0B1220;padding:22px;border-radius:18px;box-shadow:0 10px 22px rgba(0,0,0,.12);">
      <div style="color:#fff;font-size:20px;font-weight:800;">CloudTickets</div>
      <div style="color:#9CA3AF;margin-top:6px;font-size:13px;">Tus tickets están listos 🎟️</div>
    </div>

    <div style="padding:18px 4px 0 4px;">
      <p style="font-size:16px;color:#111827;margin:0 0 8px 0;">Hola <b>${buyerName}</b>,</p>
      <p style="font-size:14px;color:#374151;margin:0 0 18px 0;">
        Aquí tienes tus pases para <b>${eventName}</b>. Adjuntamos un PDF por cada ticket.
      </p>

      ${ticketCardsHtml}

      <div style="margin-top:16px;text-align:center;">
        <p style="color:#9CA3AF;font-size:12px;margin:0;">© 2026 CloudTickets. Todos los derechos reservados.</p>
      </div>
    </div>
  </div>
</body>
</html>
`;
}

// Tarjeta del correo: OJO -> usa CID en el src del img (no base64)
function buildTicketCardHtml({ order, ticket, qrCid }) {
  const when = formatDateES(ticket.start_datetime);
  const benefitsHtml = buildBenefitsHtml(ticket);

  return `
  <div style="background:#FFFFFF;border-radius:22px;overflow:hidden;margin:16px 0;border:1px solid #E5E7EB;box-shadow:0 6px 14px rgba(0,0,0,.08);">
    <div style="background:linear-gradient(90deg,#2E6BFF 0%,#00D4FF 100%);height:14px;"></div>
    <div style="padding:18px;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td style="vertical-align:top;">
            <div>
              <div style="font-size:20px;font-weight:800;color:#0B1220;margin:0 0 6px 0;">${ticket.event_name}</div>
              <div style="color:#4B5563;font-size:13px;margin:0 0 14px 0;">Presenta este QR en la entrada.</div>

              <div style="color:#111827;font-weight:700;font-size:14px;margin:0;">Titular: ${order.buyer_name}</div>
              <div style="color:#374151;font-size:13px;margin-top:4px;">Tipo: ${ticket.type_name}</div>
              ${when ? `<div style="color:#374151;font-size:13px;margin-top:4px;">Fecha: ${when}</div>` : ''}

              <div style="color:#6B7280;font-size:12px;margin-top:10px;">
                Ticket #${ticket.id} • Código: <b>${ticket.unique_code}</b>
              </div>
              
              ${benefitsHtml}
            </div>
          </td>


        </tr>
      </table>
    </div>

    <div style="background:#F9FAFB;padding:10px 18px;border-top:1px solid #E5E7EB;">
      <span style="color:#6B7280;font-size:12px;font-weight:600;">CloudTickets • FunPass</span>
    </div>
  </div>
  `;
}

// ---------- PDF por ticket (HTML->PDF con Puppeteer) ----------
function buildTicketPdfHtml({ order, ticket, qrDataUri, qrLogoUrl }) {
  const when = formatDateES(ticket.start_datetime);
  const nombreTitular = clean(ticket.holder_name) || clean(order.buyer_name) || 'Invitado';
  const emailTitular = clean(ticket.holder_email) || clean(order.buyer_email) || '---';
  const multiEntryText = getMultiEntryText(ticket);
  const benefitsHtml = buildBenefitsHtml(ticket);
  const deadlineText = ticket.entry_deadline_time ? String(ticket.entry_deadline_time).trim() : '';

      return `
    <!doctype html>
    <html lang="es">
    <head>
      <meta charset="utf-8" />
      <style>
        * { box-sizing: border-box; }

        body {
          margin: 0;
          font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
          background: #F3F4F6;
          padding: 10px;
        }

        .ticket {
          width: 100%;
          max-width: 820px;
          margin: 0 auto;
          background: #fff;
          border: 1px solid #E5E7EB;
          border-radius: 22px;
          overflow: hidden;
          box-shadow: 0 12px 30px rgba(0,0,0,.12);
        }

        .stripe {
          height: 14px;
          background: linear-gradient(90deg, #2E6BFF 0%, #00D4FF 100%);
        }

        .content {
          padding: 16px;
          display: grid;
          grid-template-columns: 1fr 220px;
          gap: 16px;
          align-items: center;
        }

        .left {
          display: flex;
          flex-direction: column;
          justify-content: center;
          min-height: 100%;
        }

        .event-image-wrap {
          width: 100%;
          margin-bottom: 16px;
          display: flex;
          align-items: center;
        }

        .event-image {
          width: auto;
          max-width: 100%;
          height: auto;
          max-height: 250px;
          object-fit: contain;
          border-radius: 14px;
          display: block;
          border: 1px solid #E5E7EB;
        }

        h1 {
          margin: 0;
          color: #0B1220;
          font-size: 24px;
          line-height: 1.1;
        }

        .sub {
          margin: 8px 0 0;
          color: #4B5563;
          font-size: 13px;
        }

        .meta {
          margin-top: 14px;
          display: grid;
          gap: 6px;
          font-size: 14px;
          color: #111827;
        }

        .muted {
          color: #6B7280;
          font-size: 12px;
          margin-top: 10px;
        }

        .info {
          margin-top: 12px;
          padding: 10px 12px;
          border-radius: 12px;
          background: #EFF6FF;
          border: 1px solid #BFDBFE;
          color: #1E3A8A;
          font-size: 13px;
          font-weight: 600;
        }

        .deadline-info {
          margin-top: 12px;
          padding: 10px 12px;
          border-radius: 12px;
          background: #FEF2F2;
          border: 1px solid #FCA5A5;
          color: #991B1B;
          font-size: 13px;
          font-weight: 600;
        }

        .qrcol {
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .qrbox {
          width: 100%;
          background: #F3F4F6;
          border: 1px solid #E5E7EB;
          border-radius: 16px;
          padding: 12px;
          display: grid;
          place-items: center;
        }

        .qrwrap {
          position: relative;
          width: 180px;
          height: 180px;
        }

        .qrbox img {
          width: 180px;
          height: 180px;
          border-radius: 12px;
          display: block;
          object-fit: contain;
          background: #fff;
        }
        .qrlogo-wrap {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: 34px;
          height: 34px;
          background: #fff;
          border-radius: 8px;
          padding: 4px;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 2px 8px rgba(0,0,0,.18);
          overflow: hidden;
        }

        .qrlogo {
          width: 100%;
          height: 100%;
          object-fit: contain;
          display: block;
          max-width: 100%;
          max-height: 100%;
        }      
        .qrtext {
          color: #6B7280;
          font-size: 12px;
          margin-top: 12px;
          text-align: center;
        }

        .foot {
          padding: 12px 16px;
          border-top: 1px solid #E5E7EB;
          background: #F9FAFB;
          color: #6B7280;
          font-size: 12px;
          display: flex;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }
      </style>
    </head>
    <body>
      <div class="ticket">
        <div class="stripe"></div>

        <div class="content">
          <div class="left">
            ${ticket.ticket_image_url ? `
              <div class="event-image-wrap">
                <img
                  src="${ticket.ticket_image_url}"
                  alt="Evento"
                  class="event-image"
                />
              </div>
            ` : ''}

            <h1>${ticket.event_name}</h1>
            <div class="sub">Tu acceso está listo. Presenta el QR en la entrada.</div>

            <div class="meta">
              <div><b>Titular:</b> ${nombreTitular}</div>
              <div><b>Email:</b> ${emailTitular}</div>
              <div><b>Tipo:</b> ${ticket.type_name}</div>
              ${when ? `<div><b>Fecha:</b> ${when}</div>` : ''}
              ${deadlineText ? `<div><b>Hora Límite de Ingreso:</b> ⏰ ${deadlineText}</div>` : ''}
              ${ticket.organizer_name ? `
                <div><b>Emisor:</b> ${ticket.organizer_name}${ticket.organizer_nit ? ` (NIT/CC: ${ticket.organizer_nit})` : ''}${ticket.pulep_code ? ` • <b>PULEP:</b> ${ticket.pulep_code}` : ''}</div>
              ` : `
                <div><b>Emisor:</b> Organizador del Evento</div>
              `}
            </div>

            ${multiEntryText ? `<div class="info">${multiEntryText}</div>` : ''}
            ${deadlineText ? `
              <div class="deadline-info">
                ⏰ <b>Hora límite de ingreso:</b> Ingreso válido hasta las <b>${deadlineText}</b>
              </div>
            ` : ''}
            ${benefitsHtml}

            <div class="muted">
              Ticket #${ticket.id} • Código: <b>${ticket.unique_code}</b>
            </div>
          </div>

          <div class="qrcol">
            <div class="qrbox">
              <div class="qrwrap">
                <img src="${qrDataUri}" alt="QR Ticket" class="qrimg" />
                ${qrLogoUrl ? `
                  <div class="qrlogo-wrap">
                    <img src="${qrLogoUrl}" alt="Logo QR" class="qrlogo" />
                  </div>
                ` : ''}
              </div>
              <div class="qrtext">Escanea en la entrada</div>
            </div>
          </div>
          
        </div>

        <div class="foot">
          <span>CloudTickets (cloud-tickets.com) • Proveedor de Software SaaS</span>
        </div>
      </div>
    </body>
    </html>
    `;
    }
async function sendTicketsEmailForOrder(orderId, overrideEmail) {
  let browser = null;
  try {
    // 1. Obtener la orden de la base de datos
    const { rows: orders } = await db.query(
      `SELECT id, buyer_name, buyer_email, is_guest_checkout FROM orders WHERE id = $1`, [orderId]
    );
    
    if (!orders.length) throw new Error('ORDEN_NO_ENCONTRADA');
    const order = orders[0];

    // 2. INICIO: Marcamos en la BD que el proceso ha comenzado
    await db.query(
      `UPDATE orders SET email_status = 'SENDING', email_last_error = NULL WHERE id = $1`,
      [orderId]
    );

    // 3. Preparar datos de envío y tickets
    const recipient = clean(overrideEmail) || clean(order.buyer_email);
    const buyerName = clean(order.buyer_name) || 'Cliente';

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

    // 4. Iniciar Puppeteer con configuración optimizada
    browser = await puppeteer.launch(PUPPETEER_LAUNCH_OPTIONS);
    
    const attachments = [];

    // 5. Generar cada PDF de forma secuencial
    for (const t of tickets) {
      const page = await browser.newPage();
      
      // Nombre del titular del ticket o, en su defecto, el comprador
      const finalHolderName = clean(t.holder_name) || buyerName;
      const qrDataUri = await QRCode.toDataURL(t.qr_payload || t.unique_code, { margin: 1, width: 600 });
      
      const pdfHtml = buildTicketPdfHtml({ 
        order: { buyer_name: finalHolderName, buyer_email: recipient }, 
        ticket: t, 
        qrDataUri,
        qrLogoUrl: QR_CENTER_LOGO_URL
      });

      // Cargamos el HTML (usamos 'load' y 60s de timeout para evitar el error anterior)
      await page.setContent(pdfHtml, { waitUntil: 'load', timeout: 60000 });
      const pdfBytes = await page.pdf({
        width: '215.9mm',
        height: '170.7mm',
        printBackground: true,
        margin: { top: '4mm', bottom: '4mm', left: '4mm', right: '4mm' },
        preferCSSPageSize: true,
      });
      await page.close();

      attachments.push({
        filename: `Ticket_${t.id}_${t.type_name.replace(/\s+/g, '_')}.pdf`,
        content: Buffer.from(pdfBytes).toString('base64'),
        contentType: 'application/pdf',
      });
    }
    const multiEntryTickets = tickets.filter(t => Number(t.allowed_entries || t.entries_per_ticket || 1) > 1);
    const benefitTickets = tickets.filter(t => normalizeBenefitClaims(t).length > 0);

    const multiEntryNotice = multiEntryTickets.length
      ? `
        <div style="background-color:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;padding:14px 16px;border-radius:12px;margin:18px 0;font-size:14px;line-height:1.5;">
          Algunos de tus tickets permiten multiples ingresos.
          Revisa el PDF de cada ticket para ver cuantos ingresos incluye.
        </div>
      `
      : '';

    const benefitNotice = benefitTickets.length
      ? `
        <div style="background-color:#ecfdf3;border:1px solid #a6f4c5;color:#166534;padding:14px 16px;border-radius:12px;margin:18px 0;font-size:14px;line-height:1.5;">
          Tu compra incluye beneficios canjeables. Revisa cada PDF: alli veras que puedes reclamar en barra o punto de entrega.
        </div>
      `
      : '';

    const isWalletEnabled = process.env.ENABLE_GOOGLE_WALLET === 'true';
    const walletLinksHtml = isWalletEnabled ? tickets.map(t => 
      `<div style="margin-bottom: 8px;">
         <a href="${process.env.BACKEND_URL || 'https://api.cloud-tickets.com'}/api/tickets/${t.id}/wallet" target="_blank" style="display:inline-block;background-color:#111827;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:12px;font-size:13px;font-weight:600;">
           🎫 Añadir Ticket #${t.id} a Google Wallet
         </a>
       </div>`
    ).join('') : '';

    const walletBlockHtml = isWalletEnabled ? `
      <div style="margin: 25px 0; padding-top: 15px; border-top: 1px solid #e2e8f0;">
        <p style="font-weight: 600; font-size: 15px;">Guarda tus tickets en tu celular:</p>
        ${walletLinksHtml}
      </div>` : '';

    // 6. Construir el cuerpo del correo (HTML Seguro)
    const emailHtmlBody = `
      <div style="font-family: Arial, sans-serif; background-color: #f4f7f6; padding: 30px; color: #333;">
        <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 10px; overflow: hidden; border: 1px solid #e2e8f0;">
          <div style="background-color: #0f172a; padding: 25px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px;">CloudTickets</h1>
          </div>
          <div style="padding: 35px;">
            <h2 style="color: #0f172a; margin-top: 0;">¡Hola, ${buyerName}! 👋</h2>
            <p style="font-size: 16px; line-height: 1.6;">Tu compra ha sido confirmada. Adjunto a este correo encontrarás tus entradas para:</p>
            
            <div style="background-color: #f8fafc; border-left: 4px solid #3b82f6; padding: 20px; margin: 25px 0;">
              <p style="margin: 0; font-weight: bold; font-size: 18px; color: #1e293b;">${tickets[0].event_name}</p>
              <p style="margin: 5px 0 0; color: #64748b;">Orden #${orderId} • ${tickets.length} ticket(s)</p>
            </div>
            ${multiEntryNotice}
            ${benefitNotice}
            
            ${walletBlockHtml}

            <p style="font-size: 14px; color: #475569;">
              <b>Instrucciones:</b> Descarga los archivos PDF adjuntos${isWalletEnabled ? ' o añádelos a Google Wallet' : ''}. Puedes presentarlos impresos o mostrar el código QR desde tu celular al llegar al evento.
            </p>
          </div>
          <div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
            © 2026 CloudTickets. Este es un envío automático de confirmación.
          </div>
        </div>
      </div>
    `;

    // 7. Enviar por Resend
    const { data, error: resendError } = await resend.emails.send({
      from: 'CloudTickets <no-reply@cloud-tickets.info>',
      to: [recipient],
      subject: `🎟️ Tus entradas para ${tickets[0].event_name}`,
      html: emailHtmlBody,
      attachments,
    });

    // Si Resend reporta un error, lanzamos excepción para que el catch lo capture
    if (resendError) throw new Error(`Error de Resend: ${resendError.message}`);

    // 8. ÉXITO: Actualizar la base de datos
    await db.query(
      `UPDATE orders 
       SET email_status = 'SENT', 
           email_sent_at = NOW(), 
           email_last_error = NULL 
       WHERE id = $1`,
      [orderId]
    );

    if (order.is_guest_checkout) {
      // Disparamos el correo de invitado sin bloquear (fire-and-forget)
      sendGuestInstructionsEmail(buyerName, recipient, tickets[0].event_name)
        .catch(e => console.error('Error enviando instrucciones de invitado (no critico):', e.message));
    }

    console.log(`✅ Orden ${orderId}: Correo enviado correctamente a ${recipient}`);
    return { success: true, data };

  } catch (err) {
    // 9. ERROR: Registrar el fallo detallado en la base de datos
    console.error(`❌ Fallo en Orden ${orderId}:`, err.message);
    
    await db.query(
      `UPDATE orders 
       SET email_status = 'ERROR', 
           email_last_error = $1, 
           email_sent_at = NULL 
       WHERE id = $2`,
      [err.message.substring(0, 255), orderId]
    );

    throw err; // Lanza el error para que el controlador responda 500
  } finally {
    // Cerrar el navegador siempre, pase lo que pase
    if (browser) await browser.close();
  }
}

async function sendSingleTicketEmail({ ticketId, toEmail }) {
  // 1) Traer ticket + orden (ajusta joins a tu esquema real)
  const { rows } = await db.query(
    `SELECT
        t.*,
        o.buyer_name,
        o.buyer_email,
        tt.name AS type_name,
        tt.entries_per_ticket,
        tt.entry_deadline_time,
        e.name AS event_name,
        e.start_datetime,
        e.ticket_image_url,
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
    JOIN orders o ON o.id = t.order_id
    JOIN ticket_types tt ON tt.id = t.ticket_type_id
    JOIN events e ON e.id = tt.event_id
    WHERE t.id = $1`,
    [ticketId]
  );

  if (!rows.length) return { error: 'Ticket not found' };

  const t = rows[0];
  const order = {
    id: t.order_id,
    buyer_name: t.buyer_name,
    buyer_email: t.buyer_email,
  };

  // 2) Generar PDF media carta (usa tu buildTicketPdfHtml actualizado)
  const qrDataUri = await QRCode.toDataURL(t.qr_payload, { margin: 1, width: 700 });

  const browser = await puppeteer.launch(PUPPETEER_LAUNCH_OPTIONS);

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 2 });

    const pdfHtml = buildTicketPdfHtml({
      order,
      ticket: t,
      qrDataUri,
      qrLogoUrl: QR_CENTER_LOGO_URL
    });
    await page.setContent(pdfHtml, { waitUntil: 'load' });

    const pdfBytes = await page.pdf({
      width: '215.9mm',
      height: '170.7mm',
      printBackground: true,
      margin: { top: '4mm', bottom: '4mm', left: '4mm', right: '4mm' },
      preferCSSPageSize: true,
    });

    await page.close();

    const pdfBuffer = Buffer.from(pdfBytes);
    const multiEntryText = getMultiEntryText(t);
    const benefitsHtml = buildBenefitsHtml(t);
    // 3) HTML bonito del correo (sin QR inline, limpio)
    const isWalletEnabled = process.env.ENABLE_GOOGLE_WALLET === 'true';
    const walletLinkHtml = isWalletEnabled ? `
      <div style="margin-top: 16px;">
        <a href="${process.env.BACKEND_URL || 'https://api.cloud-tickets.com'}/api/tickets/${t.id}/wallet" target="_blank" style="display:inline-block;background-color:#111827;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:12px;font-size:13px;font-weight:600;">
          🎫 Añadir a Google Wallet
        </a>
      </div>` : '';

    const emailHtml = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#F3F4F6;padding:20px">
        <div style="max-width:640px;margin:0 auto">
          <div style="background:#0B1220;padding:22px;border-radius:18px;color:#fff">
            <div style="font-size:20px;font-weight:800">CloudTickets</div>
            <div style="color:#9CA3AF;margin-top:6px;font-size:13px">Ticket enviado 🎟️</div>
          </div>

          <div style="padding:18px 4px 0 4px;color:#111827">
            <p style="margin:0 0 8px 0;font-size:16px">Hola,</p>
            <p style="margin:0 0 16px 0;font-size:14px;color:#374151">
              Te enviamos el ticket para <b>${t.event_name}</b>. 
              Adjuntamos el PDF con el QR para ingresar.
            </p>

            <div style="background:#fff;border:1px solid #E5E7EB;border-radius:16px;padding:14px;box-shadow:0 6px 14px rgba(0,0,0,.08)">
              <div style="font-weight:800;font-size:16px">${t.event_name}</div>
              <div style="color:#6B7280;font-size:12px;margin-top:8px">
                Ticket #${t.id} • Código: <b>${t.unique_code}</b> • Tipo: ${t.type_name}
              </div>
              ${walletLinkHtml}

              ${multiEntryText ? `
                <div style="margin-top:10px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e3a8a;padding:10px 12px;border-radius:10px;font-size:13px;font-weight:600;">
                  ${multiEntryText}
                </div>
              ` : ''}
              ${benefitsHtml}
            </div>

            <p style="margin-top:16px;color:#9CA3AF;font-size:12px;text-align:center">
              © 2026 CloudTickets
            </p>
          </div>
        </div>
      </div>
    `;

    await resend.emails.send({
      from: 'CloudTickets <no-reply@cloud-tickets.info>',
      to: [toEmail],
      subject: `Tu ticket para ${t.event_name}`,
      html: emailHtml,
      attachments: [
        {
          filename: `ticket-${t.id}.pdf`,
          content: pdfBuffer.toString('base64'),
          contentType: 'application/pdf',
        },
      ],
    });

    return { success: true };
  } finally {
    await browser.close();
  }
}

function extractEmails(value) {
  if (!value) return [];

  // Convierte a string, quita saltos de línea
  const raw = String(value).replace(/\r?\n/g, ' ').trim();

  // Si vienen separados por coma o punto y coma, los separa
  const parts = raw.split(/[;,]/g).map(s => s.trim()).filter(Boolean);

  // Regex simple de email (suficiente para filtrar basura)
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  return parts
    .map(p => p.replace(/^<|>$/g, '').trim())
    .filter(p => emailRegex.test(p));
}

async function sendAdminNotification({ adminEmails, orderId, receiptUrl }) {
  // adminEmails puede venir como array de strings (cada una puede tener 1 o varios emails)
  const to = []
    .concat(adminEmails || [])
    .flatMap(extractEmails);

  // quitar duplicados
  const uniqueTo = [...new Set(to)];

  if (!uniqueTo.length) {
    console.log(`ℹ️ Orden ${orderId}: email_adm inválido/vacío, no se envía notificación.`);
    return { skipped: true };
  }

  // 1. Traer datos de la orden
  const { rows: orders } = await db.query(
    `SELECT
        o.id,
        o.buyer_name,
        o.buyer_email,
        o.created_at,
        o.is_installment_payment,
        o.payment_amount_cents,
        o.total_cents,
        o.total_paid_cents,
        o.remaining_balance_cents
     FROM orders o
     WHERE o.id = $1`,
    [orderId]
  );

  if (!orders.length) {
    throw new Error('ORDEN_NO_ENCONTRADA');
  }

  const order = orders[0];
  const approveToken = createAdminOrderActionToken({
    orderId,
    action: 'APPROVE_ORDER'
  });
  const rejectToken = createAdminOrderActionToken({
    orderId,
    action: 'REJECT_ORDER'
  });
  const frontendBaseUrl = getFrontendBaseUrl();
  const approveUrl = frontendBaseUrl
    ? `${frontendBaseUrl}/email-order-approve?orderId=${orderId}&token=${encodeURIComponent(approveToken)}&action=APPROVE_ORDER`
    : null;
  const rejectUrl = frontendBaseUrl
    ? `${frontendBaseUrl}/email-order-approve?orderId=${orderId}&token=${encodeURIComponent(rejectToken)}&action=REJECT_ORDER`
    : null;

  // 2. Obtener evento para contexto y detalles de tickets
  const { rows: eventRows } = await db.query(
    `SELECT 
      e.name AS event_name,
      string_agg(tt.name || ' (x' || oi.quantity || ')', ', ') AS ticket_details
     FROM order_items oi
     JOIN ticket_types tt ON tt.id = oi.ticket_type_id
     JOIN events e ON e.id = tt.event_id
     WHERE oi.order_id = $1
     GROUP BY e.name`,
    [orderId]
  );

  const eventName = eventRows[0]?.event_name || 'Evento';
  const ticketDetails = eventRows[0]?.ticket_details || '—';

  const isInstallment = Boolean(order.is_installment_payment);
  const abonoPesos = Math.round(Number(order.payment_amount_cents || order.total_cents || 0) / 100);
  const totalOrdenPesos = Math.round(Number(order.total_cents || 0) / 100);
  const totalPagadoPesos = Math.round(Number(order.total_paid_cents || 0) / 100);
  const saldoPendientePesos = Math.round(Number(order.remaining_balance_cents ?? order.total_cents ?? 0) / 100);

  // 3. Construir correo con estilo parecido a los demás
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; background-color: #f4f7f6; padding: 30px; color: #333;">
      <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 10px; overflow: hidden; border: 1px solid #e2e8f0;">
        <div style="background-color: #0f172a; padding: 25px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px;">CloudTickets</h1>
        </div>

        <div style="padding: 35px;">
          <h2 style="color: #0f172a; margin-top: 0;">${isInstallment ? '💰 Nuevo abono recibido' : 'Nuevo comprobante recibido'}</h2>

          <p style="font-size: 16px; line-height: 1.6;">
            ${isInstallment
              ? `El cliente registró un <strong>abono</strong> para la orden <strong>#${order.id}</strong>. Al aprobarlo se restará de su deuda.`
              : `Se subió un comprobante para la orden <strong>#${order.id}</strong>.`}
          </p>

          <div style="background-color: #f8fafc; border-left: 4px solid ${isInstallment ? '#f59e0b' : '#3b82f6'}; padding: 20px; margin: 25px 0;">
            <p style="margin: 0; font-weight: bold; font-size: 18px; color: #1e293b;">
              ${eventName}
            </p>
            <p style="margin: 5px 0 0; color: #64748b;">
              Orden #${order.id} ${isInstallment ? '• Pago por Abonos' : ''}
            </p>
          </div>

          <h3 style="color: #0f172a;">Datos de la orden</h3>
          <p style="margin: 6px 0;"><strong>Comprador:</strong> ${order.buyer_name || '—'}</p>
          <p style="margin: 6px 0;"><strong>Email:</strong> ${order.buyer_email || '—'}</p>
          <p style="margin: 6px 0;"><strong>Tickets:</strong> ${ticketDetails}</p>
          ${isInstallment ? `
            <p style="margin: 6px 0;"><strong>Valor del abono a aprobar:</strong> <span style="color:#059669;font-weight:bold;">$${abonoPesos.toLocaleString('es-CO')} COP</span></p>
            <p style="margin: 6px 0;"><strong>Total de la orden:</strong> $${totalOrdenPesos.toLocaleString('es-CO')} COP</p>
            <p style="margin: 6px 0;"><strong>Abonado acumulado:</strong> $${totalPagadoPesos.toLocaleString('es-CO')} COP</p>
            <p style="margin: 6px 0;"><strong>Saldo pendiente actual:</strong> $${saldoPendientePesos.toLocaleString('es-CO')} COP</p>
          ` : ''}
          <p style="margin: 6px 0;"><strong>Fecha de creación:</strong> ${order.created_at ? formatDateES(order.created_at) : '—'}</p>

          <div style="margin-top: 24px;">
            <a
              href="${receiptUrl}"
              style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;"
            >
              Ver comprobante
            </a>
            ${approveUrl ? `
              <a
                href="${approveUrl}"
                style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;margin-left:12px;"
              >
                ${isInstallment ? 'Aprobar abono' : 'Aprobar orden'}
              </a>
            ` : ''}
            ${rejectUrl ? `
              <a
                href="${rejectUrl}"
                style="display:inline-block;background:#dc2626;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;margin-left:12px;"
              >
                ${isInstallment ? 'Rechazar abono' : 'Rechazar orden'}
              </a>
            ` : ''}
          </div>
          ${approveUrl ? `
            <p style="margin-top:16px;font-size:13px;color:#64748b;line-height:1.6;">
              Tambien puedes gestionar la orden desde estos enlaces:
              <br />
              <a href="${approveUrl}" style="color:#2563eb;word-break:break-all;">${approveUrl}</a>
              ${rejectUrl ? `<br /><a href="${rejectUrl}" style="color:#2563eb;word-break:break-all;">${rejectUrl}</a>` : ''}
            </p>
          ` : ''}
        </div>

        <div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
          © 2026 CloudTickets. Este es un envío automático de notificación.
        </div>
      </div>
    </div>
  `;

  const { error } = await resend.emails.send({
    from: 'CloudTickets <no-reply@cloud-tickets.info>',
    to: uniqueTo,
    subject: isInstallment
      ? `💰 Abono recibido - Orden #${orderId} - ${eventName}`
      : `🧾 Comprobante subido - Orden #${orderId} - ${eventName}`,
    html: emailHtml,
  });

  if (error) throw new Error(error.message);
}

// ── S6: Enviar múltiples tickets por ID a un correo específico ─────────────
// Acepta: ticketIds (number[]) + toEmail (string)
// Genera un PDF por ticket y los adjunta en UN solo correo.
async function sendMultipleTicketsEmail({ ticketIds, toEmail }) {
  if (!Array.isArray(ticketIds) || ticketIds.length === 0) {
    throw new Error('TICKET_IDS_REQUERIDOS');
  }
  if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(toEmail).trim())) {
    throw new Error('EMAIL_INVALIDO');
  }

  const recipientEmail = String(toEmail).trim();
  let browser = null;

  // 1) Traer todos los tickets de una sola vez
  const { rows: tickets } = await db.query(
    `SELECT
        t.*,
        o.buyer_name,
        o.buyer_email,
        tt.name AS type_name,
        tt.entries_per_ticket,
        tt.entry_deadline_time,
        e.name AS event_name,
        e.start_datetime,
        e.ticket_image_url,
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
     JOIN orders o ON o.id = t.order_id
     JOIN ticket_types tt ON tt.id = t.ticket_type_id
     JOIN events e ON e.id = tt.event_id
     WHERE t.id = ANY($1::int[])
     ORDER BY t.id ASC`,
    [ticketIds.map(Number)]
  );

  if (!tickets.length) throw new Error('TICKETS_NO_ENCONTRADOS');

  const eventName = tickets[0].event_name || 'el evento';

  try {
    // 2) Lanzar Puppeteer una sola vez para todos los PDFs
    browser = await puppeteer.launch(PUPPETEER_LAUNCH_OPTIONS);

    const attachments = [];

    for (const t of tickets) {
      const holderName = clean(t.holder_name) || clean(t.buyer_name) || 'Invitado';
      const qrDataUri = await QRCode.toDataURL(t.qr_payload || t.unique_code, { margin: 1, width: 600 });

      const pdfHtml = buildTicketPdfHtml({
        order: { buyer_name: holderName, buyer_email: recipientEmail },
        ticket: t,
        qrDataUri,
        qrLogoUrl: QR_CENTER_LOGO_URL
      });

      const page = await browser.newPage();
      await page.setContent(pdfHtml, { waitUntil: 'load', timeout: 60000 });
      const pdfBytes = await page.pdf({
        width: '215.9mm',
        height: '170.7mm',
        printBackground: true,
        margin: { top: '4mm', bottom: '4mm', left: '4mm', right: '4mm' },
        preferCSSPageSize: true
      });
      await page.close();

      const safeName = String(t.type_name || 'ticket').replace(/\s+/g, '_');
      attachments.push({
        filename: `Ticket_${t.id}_${safeName}.pdf`,
        content: Buffer.from(pdfBytes).toString('base64'),
        contentType: 'application/pdf'
      });
    }

    const isWalletEnabled = process.env.ENABLE_GOOGLE_WALLET === 'true';
    const walletLinksHtml = isWalletEnabled ? tickets.map(t => 
      `<div style="margin-bottom: 8px;">
         <a href="${process.env.BACKEND_URL || 'https://api.cloud-tickets.com'}/api/tickets/${t.id}/wallet" target="_blank" style="display:inline-block;background-color:#111827;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:12px;font-size:13px;font-weight:600;">
           🎫 Añadir Ticket #${t.id} a Google Wallet
         </a>
       </div>`
    ).join('') : '';

    const walletBlockHtml = isWalletEnabled ? `
      <div style="margin-top:16px;">
        ${walletLinksHtml}
      </div>` : '';

    // 3) Construir HTML del correo
    const emailHtml = `
      <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#F3F4F6;padding:20px">
        <div style="max-width:640px;margin:0 auto">
          <div style="background:#0B1220;padding:22px;border-radius:18px;color:#fff">
            <div style="font-size:20px;font-weight:800">CloudTickets</div>
            <div style="color:#9CA3AF;margin-top:6px;font-size:13px">Tus tickets 🎟️</div>
          </div>
          <div style="padding:18px 4px 0 4px;color:#111827">
            <p style="margin:0 0 8px 0;font-size:16px">Hola,</p>
            <p style="margin:0 0 16px 0;font-size:14px;color:#374151">
              Adjuntamos <b>${tickets.length} ticket(s)</b> para <b>${eventName}</b>.
              Presenta el QR en la entrada${isWalletEnabled ? ' o añádelos a tu Google Wallet' : ''}.
            </p>
            <div style="background:#fff;border:1px solid #E5E7EB;border-radius:16px;padding:14px;box-shadow:0 6px 14px rgba(0,0,0,.08)">
              <div style="font-weight:800;font-size:16px">${eventName}</div>
              <div style="color:#6B7280;font-size:12px;margin-top:8px">${tickets.length} ticket(s) adjunto(s)</div>
              
              ${walletBlockHtml}
            </div>
            <p style="margin-top:16px;color:#9CA3AF;font-size:12px;text-align:center">
              © 2026 CloudTickets
            </p>
          </div>
        </div>
      </div>
    `;

    // 4) Enviar con Resend
    const { error: resendError } = await resend.emails.send({
      from: 'CloudTickets <no-reply@cloud-tickets.info>',
      to: [recipientEmail],
      subject: `🎟️ Tus tickets para ${eventName}`,
      html: emailHtml,
      attachments
    });

    if (resendError) throw new Error(`Error de Resend: ${resendError.message}`);

    console.log(`✅ sendMultipleTicketsEmail: ${tickets.length} tickets enviados a ${recipientEmail}`);
    return { success: true, count: tickets.length };

  } finally {
    if (browser) await browser.close();
  }
}
// ─────────────────────────────────────────────────────────────────────────────

async function sendOrderCancelledEmail(orderId, overrideEmail) {
  try {
    // 1. Obtener la orden
    const { rows: orders } = await db.query(
      `SELECT id, buyer_name, buyer_email, buyer_phone, created_at
       FROM orders
       WHERE id = $1`,
      [orderId]
    );

    if (!orders.length) throw new Error('ORDEN_NO_ENCONTRADA');

    const order = orders[0];
    const recipient = clean(overrideEmail) || clean(order.buyer_email);
    const buyerName = clean(order.buyer_name) || 'Cliente';

    if (!recipient) throw new Error('LA_ORDEN_NO_TIENE_EMAIL_DEL_COMPRADOR');

    // 2. Obtener items + evento usando SOLO columnas que ya existen en tu código
    const { rows: items } = await db.query(
      `SELECT
          oi.ticket_type_id,
          oi.quantity,
          tt.name AS ticket_type_name,
          tt.entries_per_ticket,
          e.name AS event_name,
          e.start_datetime,
          e.ticket_image_url
       FROM order_items oi
       JOIN ticket_types tt ON tt.id = oi.ticket_type_id
       JOIN events e ON e.id = tt.event_id
       WHERE oi.order_id = $1
       ORDER BY tt.name ASC`,
      [orderId]
    );

    if (!items.length) throw new Error('ORDEN_SIN_ITEMS');

    const firstItem = items[0];

    // 3. Tabla de tickets solicitados
    const itemsHtml = items.map(item => `
      <tr>
        <td style="padding:10px;border:1px solid #e2e8f0;">${item.ticket_type_name || 'Ticket'}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;text-align:center;">${Number(item.quantity || 0)}</td>
      </tr>
    `).join('');

    // 4. Correo, con estilo parecido al resto de tu servicio
    const emailHtmlBody = `
      <div style="font-family: Arial, sans-serif; background-color: #f4f7f6; padding: 30px; color: #333;">
        <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 10px; overflow: hidden; border: 1px solid #e2e8f0;">
          <div style="background-color: #7f1d1d; padding: 25px; text-align: center;">
            <h1 style="color: #ffffff; margin: 0; font-size: 24px;">CloudTickets</h1>
          </div>

          <div style="padding: 35px;">
            <h2 style="color: #7f1d1d; margin-top: 0;">Hola, ${buyerName}</h2>

            <p style="font-size: 16px; line-height: 1.6;">
              Te informamos que tu orden <strong>#${order.id}</strong> fue <strong>cancelada</strong>.
            </p>

            <div style="background-color: #fff7ed; border-left: 4px solid #f97316; padding: 20px; margin: 25px 0;">
              <p style="margin: 0; font-weight: bold; font-size: 18px; color: #7c2d12;">
                ${firstItem.event_name || 'Evento'}
              </p>
              <p style="margin: 5px 0 0; color: #9a3412;">
                Orden #${order.id}
              </p>
            </div>

            <h3 style="color: #0f172a;">Datos del evento</h3>
            <p style="margin: 6px 0;"><strong>Evento:</strong> ${firstItem.event_name || '—'}</p>
            <p style="margin: 6px 0;"><strong>Fecha:</strong> ${firstItem.start_datetime ? formatDateES(firstItem.start_datetime) : '—'}</p>

            <h3 style="color: #0f172a; margin-top: 28px;">Datos de la orden</h3>
            <p style="margin: 6px 0;"><strong>Comprador:</strong> ${buyerName}</p>
            <p style="margin: 6px 0;"><strong>Email:</strong> ${recipient}</p>
            <p style="margin: 6px 0;"><strong>Teléfono:</strong> ${order.buyer_phone || '—'}</p>
            <p style="margin: 6px 0;"><strong>Fecha de creación:</strong> ${order.created_at ? formatDateES(order.created_at) : '—'}</p>
            <p style="margin: 6px 0;"><strong>Estado:</strong> CANCELADA</p>

            <h3 style="color: #0f172a; margin-top: 28px;">Tickets solicitados</h3>
            <table style="border-collapse: collapse; width: 100%; margin-top: 10px;">
              <thead>
                <tr style="background-color: #f8fafc;">
                  <th style="padding:10px;border:1px solid #e2e8f0;text-align:left;">Tipo</th>
                  <th style="padding:10px;border:1px solid #e2e8f0;text-align:center;">Cantidad</th>
                </tr>
              </thead>
              <tbody>
                ${itemsHtml}
              </tbody>
            </table>

            <p style="font-size: 14px; color: #475569; margin-top: 24px; line-height: 1.6;">
              Si tienes dudas sobre esta cancelación, por favor comunícate con el organizador o con soporte.
            </p>
          </div>

          <div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
            © 2026 CloudTickets. Este es un envío automático de notificación.
          </div>
        </div>
      </div>
    `;

    // 5. Envío con Resend
    const { data, error: resendError } = await resend.emails.send({
      from: 'CloudTickets <no-reply@cloud-tickets.info>',
      to: [recipient],
      subject: `❌ Orden cancelada #${order.id} - ${firstItem.event_name || 'CloudTickets'}`,
      html: emailHtmlBody,
    });
 
    if (resendError) throw new Error(`Error de Resend: ${resendError.message}`);
/*
    console.log(`✅ Orden ${orderId}: correo de cancelación enviado a ${recipient}`);
    return { success: true, data };
*/
  }
  
  catch (err) {
    console.error(`❌ Error enviando correo de cancelación para la orden ${orderId}:`, err.message);
    throw err;
  
  }
    
}


// ── FL2: Enviar correo de confirmación de comprobante recibido al comprador ──
async function sendReceiptReceivedEmail({ orderId, buyerEmail, buyerName }) {
  if (!buyerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(buyerEmail).trim())) {
    return { skipped: true };
  }

  const recipient = String(buyerEmail).trim();
  const name = clean(buyerName) || 'Cliente';

  const emailHtml = `
    <div style="font-family: Arial, sans-serif; background-color: #f4f7f6; padding: 30px; color: #333;">
      <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 10px; overflow: hidden; border: 1px solid #e2e8f0;">
        <div style="background-color: #0f172a; padding: 25px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px;">CloudTickets</h1>
        </div>
        <div style="padding: 35px;">
          <h2 style="color: #0f172a; margin-top: 0;">¡Comprobante Recibido! 🧾</h2>
          <p style="font-size: 16px; line-height: 1.6;">Hola <strong>${name}</strong>,</p>
          <p style="font-size: 16px; line-height: 1.6;">
            Hemos recibido el comprobante de pago para tu orden <strong>#${orderId}</strong>.
          </p>
          <div style="background-color: #eff6ff; border-left: 4px solid #3b82f6; padding: 18px; margin: 20px 0; border-radius: 8px;">
            <p style="margin: 0; font-size: 14px; color: #1e3a8a;">
              Tu orden está ahora en estado <strong>PENDIENTE DE APROBACIÓN</strong>. Nuestro equipo verificará el pago a la brevedad y te enviaremos tus entradas por este mismo medio una vez confirmado.
            </p>
          </div>
          <p style="font-size: 14px; color: #64748b;">
            Gracias por confiar en CloudTickets.
          </p>
        </div>
        <div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
          © 2026 CloudTickets. Este es un envío automático de confirmación.
        </div>
      </div>
    </div>
  `;

  const { error } = await resend.emails.send({
    from: 'CloudTickets <no-reply@cloud-tickets.info>',
    to: [recipient],
    subject: `🧾 Comprobante recibido - Orden #${orderId}`,
    html: emailHtml,
  });

  if (error) {
    console.error(`❌ Error al enviar confirmación de comprobante para la orden ${orderId}:`, error.message);
  } else {
    console.log(`✅ FL2: Correo de confirmación de comprobante enviado a ${recipient} para la orden ${orderId}`);
  }
}

// ── Módulo de Recuperación de Contraseña: Enviar correo de restablecimiento ────
async function sendForgotPasswordEmail({ toEmail, userName, resetLink }) {
  if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(toEmail).trim())) {
    throw new Error('EMAIL_INVALIDO');
  }

  const recipient = String(toEmail).trim();
  const name = clean(userName) || 'Usuario';

  const emailHtml = `
    <div style="font-family: Arial, sans-serif; background-color: #f4f7f6; padding: 30px; color: #333;">
      <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
        <div style="background-color: #0f172a; padding: 25px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px;">CloudTickets</h1>
        </div>
        <div style="padding: 35px;">
          <h2 style="color: #0f172a; margin-top: 0;">Restablecimiento de Contraseña 🔐</h2>
          <p style="font-size: 16px; line-height: 1.6;">Hola <strong>${name}</strong>,</p>
          <p style="font-size: 16px; line-height: 1.6;">
            Hemos recibido una solicitud para restablecer la contraseña de tu cuenta asociada al correo <strong>${recipient}</strong>.
          </p>
          <p style="font-size: 16px; line-height: 1.6;">
            Para crear una nueva contraseña, haz clic en el siguiente botón:
          </p>

          <div style="text-align: center; margin: 30px 0;">
            <a href="${resetLink}" 
               target="_blank" 
               style="background-color: #2563eb; color: #ffffff; padding: 14px 28px; font-size: 16px; font-weight: bold; text-decoration: none; border-radius: 8px; display: inline-block; box-shadow: 0 2px 4px rgba(37, 99, 235, 0.3);">
              Restablecer mi Contraseña
            </a>
          </div>

          <div style="background-color: #f8fafc; border-left: 4px solid #f59e0b; padding: 16px; margin: 25px 0; border-radius: 6px;">
            <p style="margin: 0; font-size: 13px; color: #92400e;">
              <strong>Nota de seguridad:</strong> Este enlace caducará en <strong>1 hora</strong>. Si no solicitaste este cambio, puedes ignorar este correo de forma segura; tu contraseña actual no cambiará.
            </p>
          </div>

          <p style="font-size: 12px; color: #94a3b8; word-break: break-all;">
            Si el botón no funciona, copia y pega el siguiente enlace en tu navegador:<br/>
            <a href="${resetLink}" style="color: #2563eb;">${resetLink}</a>
          </p>
        </div>
        <div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
          © 2026 CloudTickets. Todos los derechos reservados.
        </div>
      </div>
    </div>
  `;

  const { data, error } = await resend.emails.send({
    from: 'CloudTickets <no-reply@cloud-tickets.info>',
    to: [recipient],
    subject: '🔑 Restablece tu contraseña - CloudTickets',
    html: emailHtml,
  });

  if (error) {
    console.error(`❌ Error enviando email de recuperación a ${recipient}:`, error.message);
    throw new Error(`Error enviando correo: ${error.message}`);
  }

  console.log(`✅ Correo de recuperación enviado a ${recipient}`);
  return { success: true, data };
}

// ── Módulo de Soporte / Chat: Enviar mensaje de usuario al correo del administrador ──
async function sendSupportContactEmail({ category = 'VENTAS', name, email, phone, message, ipAddress, userAgent, acceptLanguage, referer, clientMetadata }) {
  const { supportEmail } = require('../config');
  const destinationEmail = process.env.SUPPORT_EMAIL || supportEmail || 'ronny.gar.gallego@gmail.com';

  const senderName = clean(name) || 'Usuario Anónimo';
  const senderEmail = String(email || '').trim();
  const senderPhone = String(phone || '').trim();
  const userMessage = String(message || '').trim();

  const categoryLabel = category === 'VENTAS' ? '💼 VENTAS Y EVENTOS' : category === 'SOPORTE' ? '🎟️ SOPORTE TÉCNICO' : '💬 CONSULTA GENERAL';
  const categorySubjectTag = category === 'VENTAS' ? '💼 [VENTAS/EVENTO]' : category === 'SOPORTE' ? '🎟️ [SOPORTE]' : '💬 [CONTACTO]';

  const geo = clientMetadata?.geo || {};
  const city = geo.city || 'Desconocida';
  const country = geo.country || 'Desconocido';
  const isp = geo.isp || 'Desconocido';
  const connType = geo.connectionType || 'Desconocido';

  const screenRes = clientMetadata?.screenResolution || 'No detectada';
  const timeZone = clientMetadata?.timeZone || 'No detectada';
  const platform = clientMetadata?.platform || 'No detectada';
  const lang = acceptLanguage || clientMetadata?.language || 'No detectada';

  const emailHtml = `
    <div style="font-family: Arial, sans-serif; background-color: #f4f7f6; padding: 30px; color: #333;">
      <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
        <div style="background-color: #0f172a; padding: 25px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px;">CloudTickets Contacto & Ventas</h1>
        </div>
        <div style="padding: 35px;">
          <div style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 6px 14px; border-radius: 20px; font-weight: bold; font-size: 13px; margin-bottom: 16px;">
            ${categoryLabel}
          </div>

          <h2 style="color: #0f172a; margin-top: 0;">💬 Nuevo Mensaje de Contacto</h2>
          <p style="font-size: 15px; color: #475569; line-height: 1.6;">
            Has recibido una nueva consulta enviada desde la plataforma web:
          </p>

          <div style="background-color: #f8fafc; border-left: 4px solid #2563eb; padding: 20px; margin: 20px 0; border-radius: 6px;">
            <p style="margin: 0 0 8px 0; font-size: 15px; color: #1e293b;">
              <strong>Tipo de Consulta:</strong> ${categoryLabel}
            </p>
            <p style="margin: 0 0 8px 0; font-size: 15px; color: #1e293b;">
              <strong>Nombre:</strong> ${senderName}
            </p>
            <p style="margin: 0 0 8px 0; font-size: 15px; color: #1e293b;">
              <strong>Correo:</strong> <a href="mailto:${senderEmail}" style="color: #2563eb;">${senderEmail || '⚠️ No proporcionado por el usuario'}</a>
            </p>
            <p style="margin: 0; font-size: 15px; color: #1e293b;">
              <strong>Teléfono / WhatsApp:</strong> ${senderPhone || '⚠️ No proporcionado por el usuario'}
            </p>
          </div>

          <div style="background-color: #ffffff; border: 1px solid #cbd5e1; padding: 20px; border-radius: 8px; margin-bottom: 25px;">
            <h3 style="margin-top: 0; font-size: 14px; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px;">Mensaje enviado:</h3>
            <p style="margin: 0; font-size: 16px; line-height: 1.6; color: #0f172a; white-space: pre-wrap;">${userMessage}</p>
          </div>

          <!-- 🛡️ SECCIÓN DE AUDITORÍA Y TRAZABILIDAD TÉCNICA (HACKING ÉTICO) -->
          <div style="background-color: #0F172A; color: #F8FAFC; padding: 20px; border-radius: 10px; margin-top: 30px; font-size: 13px; border-left: 4px solid #38BDF8;">
            <h3 style="margin: 0 0 12px 0; font-size: 14px; color: #38BDF8; display: flex; align-items: center; gap: 6px;">
              🛡️ Rastreo Técnico y Auditoría de Seguridad (Trazabilidad)
            </h3>
            <div style="display: grid; grid-template-columns: 1fr; gap: 6px; font-family: monospace; line-height: 1.5;">
              <div>🌐 <strong>Dirección IP del cliente:</strong> <span style="color: #FACC15;">${ipAddress || 'Desconocida'}</span></div>
              <div>📍 <strong>Ubicación Geográfica:</strong> <span style="color: #38BDF8;">${city}, ${country}</span></div>
              <div>📡 <strong>Operador de Internet / ISP:</strong> ${isp} (${connType})</div>
              <div>🖥️ <strong>Navegador / User-Agent:</strong> ${userAgent || 'Desconocido'}</div>
              <div>🌍 <strong>Zona Horaria:</strong> ${timeZone}</div>
              <div>📐 <strong>Resolución Pantalla:</strong> ${screenRes}</div>
              <div>🗣️ <strong>Idioma / Config regional:</strong> ${lang}</div>
              <div>💻 <strong>Plataforma SO:</strong> ${platform}</div>
              <div>🔗 <strong>Página de origen (Referer):</strong> ${referer || 'Directo / Desconocido'}</div>
              <div>⏰ <strong>Fecha y Hora Exacta:</strong> ${new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' })} (Hora Colombia)</div>
            </div>
          </div>

          ${senderEmail ? `
            <div style="text-align: center; margin-top: 30px;">
              <a href="mailto:${senderEmail}?subject=Re:%20Contacto%20CloudTickets" 
                 style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; font-size: 15px; font-weight: bold; text-decoration: none; border-radius: 8px; display: inline-block;">
                Responder al Usuario
              </a>
            </div>
          ` : ''}
        </div>
        <div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
          © 2026 CloudTickets • Sistema de Atención Comercial y Soporte.
        </div>
      </div>
    </div>
  `;

  const { data, error } = await resend.emails.send({
    from: 'CloudTickets Contacto <no-reply@cloud-tickets.info>',
    to: [destinationEmail],
    subject: `${categorySubjectTag} Mensaje de ${senderName} (IP ${ipAddress || 'Anon'})`,
    html: emailHtml,
    reply_to: senderEmail || undefined
  });

  if (error) {
    console.error(`❌ Error enviando email de soporte a ${destinationEmail}:`, error.message);
    throw new Error(`Error enviando correo de soporte: ${error.message}`);
  }

  console.log(`✅ Mensaje de soporte/ventas (${category}) de ${senderName} enviado a ${destinationEmail} (IP: ${ipAddress})`);
  return { success: true, data };
}

async function sendOTPEmail({ toEmail, otpCode, name = 'Cliente' }) {
  const fromEmail = 'CloudTickets <no-reply@cloud-tickets.info>';
  
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; background-color: #f4f6f9; padding: 40px 20px;">
      <div style="max-width: 500px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.08);">
        <div style="background: linear-gradient(135deg, #1e293b, #0f172a); padding: 30px 20px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0; font-size: 22px; letter-spacing: 0.5px;">🔐 Código de Verificación CloudTickets</h2>
        </div>
        <div style="padding: 30px 25px; text-align: center;">
          <p style="font-size: 16px; color: #334155; margin-bottom: 20px;">Hola <strong>${name}</strong>,</p>
          <p style="font-size: 14px; color: #64748b; line-height: 1.5;">Ingresa el siguiente código de seguridad de 4 dígitos para acceder a tus boletas:</p>
          
          <div style="background-color: #f1f5f9; padding: 18px; border-radius: 12px; font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #2563eb; margin: 25px 0; display: inline-block;">
            ${otpCode}
          </div>

          <p style="font-size: 12px; color: #94a3b8; margin-top: 20px;">Este código vence en 10 minutos y es de un solo uso. Si no lo solicitaste, ignora este mensaje.</p>
        </div>
        <div style="background-color: #f8fafc; padding: 15px; text-align: center; font-size: 12px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
          © 2026 CloudTickets • Acceso Seguro
        </div>
      </div>
    </div>
  `;

  try {
    const { data, error } = await resend.emails.send({
      from: fromEmail,
      to: [toEmail],
      subject: `🔑 ${otpCode} es tu código de acceso CloudTickets`,
      html: emailHtml
    });

    if (error) {
      console.error(`❌ Error enviando OTP por correo a ${toEmail}:`, error.message);
    }
    return { success: !error, data, error };
  } catch (err) {
    console.error(`❌ Error al enviar OTP por correo a ${toEmail}:`, err.message);
    return { success: false, error: err.message };
  }
}

async function sendGuestInstructionsEmail(name, email, eventName) {
  try {
    console.log(`[Email] Enviando instrucciones de invitado a ${email}`);
    
    const html = `
    <!doctype html>
    <html>
    <body style="margin:0;background:#F3F4F6;padding:20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;padding:30px;border-radius:12px;box-shadow:0 4px 6px rgba(0,0,0,.05);">
        <h2 style="color:#111827;margin-top:0;">¡Bienvenido a CloudTickets, ${clean(name)}! 👋</h2>
        
        <p style="color:#374151;font-size:16px;line-height:1.5;">
          Has realizado una compra para el evento <strong>${clean(eventName)}</strong>.
        </p>
        <p style="color:#374151;font-size:16px;line-height:1.5;">
          ¡Ya tienes una cuenta asociada a tu correo! 
          Para acceder a la plataforma y encontrar o descargar tus tickets en cualquier momento, sigue estos sencillos pasos:
        </p>
        
        <div style="background:#F9FAFB;padding:20px;border-radius:8px;border:1px solid #E5E7EB;margin:24px 0;">
          <ol style="color:#374151;font-size:15px;line-height:1.6;margin:0;padding-left:20px;">
            <li style="margin-bottom:8px;">Ingresa a nuestra plataforma: <a href="https://cloud-tickets.com" style="color:#2563EB;font-weight:600;text-decoration:none;">cloud-tickets.com</a></li>
            <li style="margin-bottom:8px;">Haz clic en <strong>"¿Olvidaste tu contraseña?"</strong> </li>
            <li style="margin-bottom:8px;">Escribe tu correo: <strong>${clean(email)}</strong></li>
            <li style="margin-bottom:8px;">Haz clic en el botón <strong>"Enviar Enlace"</strong></li>
            <li style="margin-bottom:0;">Revisa tu correo y ¡listo!</li>
          </ol>
        </div>
			<div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
				© 2026 CloudTickets. Este es un envío automático de confirmación.
			</div>
      </div>
    </body>
    </html>
    `;

    const { data, error: resendError } = await resend.emails.send({
      from: 'CloudTickets <no-reply@cloud-tickets.info>',
      to: [email],
      subject: '🎟️ Cómo acceder a tus tickets en CloudTickets',
      html,
    });
    
    if (resendError) throw new Error(`Error de Resend: ${resendError.message}`);

    console.log(`[Email] Instrucciones de invitado enviadas a ${email} exitosamente.`);
    return { success: true, data };
  } catch (err) {
    console.error(`[Email Error] Falló al enviar instrucciones a ${email}:`, err.message);
    return { success: false, error: err.message };
  }
}

async function sendInstallmentReceiptEmail(email, name, eventName, amountPaidCents, remainingBalanceCents, paymentMethod, orderId) {
  try {
    const html = `
    <!doctype html>
    <html>
    <body style="margin:0;background:#F3F4F6;padding:20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;padding:30px;border-radius:12px;box-shadow:0 4px 6px rgba(0,0,0,.05);">
        <h2 style="color:#111827;margin-top:0;">¡Tu abono ha sido aprobado! ✅</h2>
        <p style="color:#374151;font-size:16px;line-height:1.5;">
          Hola, <strong>${clean(name)}</strong> 👋. Confirmamos la aprobación de tu abono para el evento <strong>${clean(eventName)}</strong>, el cual ya fue descontado de tu deuda.
        </p>
        
        <div style="background:#F9FAFB;padding:20px;border-radius:8px;border:1px solid #E5E7EB;margin:24px 0;">
          <ul style="color:#374151;font-size:15px;line-height:1.6;margin:0;padding-left:20px;">
            <li style="margin-bottom:8px;"><strong>ID de Orden:</strong> #${orderId}</li>
            <li style="margin-bottom:8px;"><strong>Monto del Abono:</strong> $${(amountPaidCents / 100).toLocaleString('es-CO')} COP</li>
            <li style="margin-bottom:8px;"><strong>Método de Pago:</strong> ${paymentMethod}</li>
            <li style="margin-bottom:0;"><strong>Saldo Pendiente:</strong> $${(remainingBalanceCents / 100).toLocaleString('es-CO')} COP</li>
          </ul>
        </div>

        <p style="color:#374151;font-size:14px;line-height:1.5;">
          Una vez completes el pago total, enviaremos los tickets QR al correo electrónico o podrás visualizarlos en tu cuenta.
        </p>
        
        <div style="background-color: #f1f5f9; padding: 20px; text-align: center; font-size: 12px; color: #94a3b8; margin-top: 30px;">
          © 2026 CloudTickets. Este es un recibo automático.
        </div>
      </div>
    </body>
    </html>
    `;

    const { data, error: resendError } = await resend.emails.send({
      from: 'CloudTickets <no-reply@cloud-tickets.info>',
      to: [email],
      subject: `✅ Recibo de Abono: ${clean(eventName)}`,
      html,
    });
    
    if (resendError) throw new Error(`Error de Resend: ${resendError.message}`);
    return { success: true, data };
  } catch (err) {
    console.error(`[Email Error] Falló al enviar recibo de abono a ${email}:`, err.message);
    return { success: false, error: err.message };
  }
}

module.exports = {
  sendTicketsEmailForOrder,
  sendGuestInstructionsEmail,
  sendSingleTicketEmail,
  sendAdminNotification,
  sendOrderCancelledEmail,
  sendMultipleTicketsEmail,
  sendReceiptReceivedEmail,
  sendForgotPasswordEmail,
  sendSupportContactEmail,
  sendOTPEmail,
  sendInstallmentReceiptEmail,
  buildTicketPdfHtml,
  PUPPETEER_LAUNCH_OPTIONS,
  QR_CENTER_LOGO_URL
};



