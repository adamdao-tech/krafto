// Odesílání e-mailů přes Cloudflare Email Service (binding EMAIL v wrangler.jsonc).
// Odesílá se vždy z adresy na krafto.cz (MAIL_FROM), jméno odesílatele je řemeslníkovo
// a odpovědi jdou rovnou jemu (Reply-To). Bez bindingu EMAIL odesílání hlásí, že není zapnuté.
import { HttpError } from './util.js';

export const mailReady = (env) => !!env.EMAIL;
export const mailFrom = (env) => env.MAIL_FROM || 'nabidky@krafto.cz';
export const emailOk = (e) => /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(e);

// Jméno v hlavičce From: bez znaků, které by šlo zneužít k podvržení hlavičky.
export const displayName = (s) => String(s || '').replace(/[\r\n"<>\\@]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Krafto';

export const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function sendMail(env, { to, bcc, fromName, replyTo, subject, html, text, attachments }) {
  if (!mailReady(env)) throw new HttpError(503, 'Odesílání e-mailů zatím není zapnuté. Nabídku zatím stáhněte jako PDF.');
  const msg = {
    from: { email: mailFrom(env), name: displayName(fromName) },
    to,
    subject: String(subject).replace(/[\r\n]+/g, ' ').slice(0, 200),
    html,
    text,
  };
  if (bcc) msg.bcc = bcc;
  if (replyTo && emailOk(replyTo)) msg.replyTo = replyTo;
  if (attachments && attachments.length) msg.attachments = attachments;
  try {
    return await env.EMAIL.send(msg);
  } catch (e) {
    const code = e && e.code;
    console.error('email', code, e && e.message);
    if (code === 'E_RECIPIENT_SUPPRESSED') throw new HttpError(400, 'Na tuto adresu se e-maily nedoručují (dřív se vracely). Zkontrolujte ji.');
    if (code === 'E_SENDER_NOT_VERIFIED' || code === 'E_SENDER_DOMAIN_NOT_CONFIGURED' || code === 'E_SENDER_DOMAIN_NOT_AVAILABLE' || code === 'E_EMAIL_SENDING_NOT_READY') {
      throw new HttpError(503, 'Odesílání e-mailů se ještě nastavuje. Nabídku zatím stáhněte jako PDF.');
    }
    if (code === 'E_RATE_LIMIT_EXCEEDED' || code === 'E_DAILY_LIMIT_EXCEEDED') throw new HttpError(429, 'Teď je odesláno příliš mnoho e-mailů. Zkuste to za chvíli.');
    if (code === 'E_VALIDATION_ERROR' || code === 'E_FIELD_MISSING' || code === 'E_RECIPIENT_NOT_ALLOWED' || code === 'E_RECIPIENT_PLAN_RESTRICTED') {
      throw new HttpError(400, 'E-mail se nepodařilo odeslat. Zkontrolujte adresu příjemce.');
    }
    throw new HttpError(502, 'E-mail se nepodařilo odeslat. Zkuste to za chvíli znovu.');
  }
}

// Jednoduchý, dobře čitelný HTML obal e-mailu (tabulky kvůli poštovním klientům).
export function layout(bodyHtml, footer) {
  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#EEF0EC;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF0EC;padding:24px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #D3D8D4;border-radius:8px;">
<tr><td style="height:4px;background:#FF5B14;border-radius:8px 8px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="padding:24px 28px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1C2226;">${bodyHtml}</td></tr>
</table>
<p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#5B656B;margin:14px 0 0;">${footer}</p>
</td></tr></table></body></html>`;
}

// Tlačítko do e-mailu (tabulka kvůli Outlooku).
export const mailButton = (url, label) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;"><tr><td style="background:#1C2226;border-radius:6px;">
<a href="${escHtml(url)}" style="display:inline-block;padding:12px 22px;color:#ffffff;text-decoration:none;font-weight:bold;font-family:Arial,Helvetica,sans-serif;">${escHtml(label)}</a></td></tr></table>`;
