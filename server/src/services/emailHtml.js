// The HTML version of every email, sent together with the plain-text version (mail clients and spam filters
// trust a message that has both). Built from the same text admins edit in Admin → Templates:
//  - a paragraph that is only the code (e.g. "482913") becomes the large code box,
//  - a paragraph that is only a link becomes a button,
//  - every other paragraph is plain text. Everything is escaped; inline styles only (mail clients drop <style>).

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export const QR_CID = 'skiledjob-code-qr';

function paragraph(p, code, qrSrc) {
  const t = p.trim();
  // A QR-code email: the code is only in the image (see templates.js renderQr).
  if (qrSrc && t === String(code)) {
    return `<tr><td style="padding:8px 0 20px;text-align:center"><img src="${esc(qrSrc)}" width="200" height="200" alt="QR code with your 6-digit code. Scan it with your phone's camera." style="display:inline-block;width:200px;height:200px;border:1px solid #e5e7eb;border-radius:12px;background:#ffffff">
<div style="padding:10px 0 0;font:400 13px/1.5 ${FONT};color:#6b7280">Reading this on your phone? Press and hold the image and choose to scan it, or open it with Google Lens.</div></td></tr>`;
  }
  if (qrSrc && code) p = t.replaceAll(code, 'the code in the QR code');
  if (code && t === String(code)) {
    return `<tr><td style="padding:8px 0 24px"><div style="background:#f1f3f6;border-radius:12px;padding:26px 12px;text-align:center;font:700 36px/1 ${FONT};letter-spacing:8px;color:#111827">${esc(t)}</div></td></tr>`;
  }
  if (/^https:\/\/\S+$/.test(t)) {
    return `<tr><td style="padding:4px 0 24px;text-align:center"><a href="${esc(t)}" style="display:inline-block;background:#2453D6;color:#ffffff;text-decoration:none;font:600 16px/1 ${FONT};padding:14px 28px;border-radius:10px">Open SkiledJob</a></td></tr>`;
  }
  let html = esc(qrSrc ? p.trim() : t).replace(/\n/g, '<br>');
  if (code && !qrSrc) html = html.replaceAll(esc(code), `<strong style="color:#111827;letter-spacing:2px">${esc(code)}</strong>`);
  return `<tr><td style="padding:0 0 16px;font:400 15px/1.6 ${FONT};color:#374151;text-align:center">${html}</td></tr>`;
}

/** heading: the title in the card. text: the plain-text body (paragraphs split by blank lines). code: the code, if any. */
export function emailHtml({ heading, text, code, qrSrc = null }) {
  const rows = String(text || '').split(/\n{2,}/).filter(p => p.trim()).map(p => paragraph(p, code, qrSrc)).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title></head>
<body style="margin:0;padding:0;background:#f5f6f8">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f8"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:0 0 18px;text-align:center;font:800 22px/1 ${FONT};color:#111827">Skiled<span style="color:#F06A1D">Job</span></td></tr>
<tr><td style="background:#ffffff;border:1px solid #e5e7eb;border-radius:16px;padding:36px 32px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="padding:0 0 18px;text-align:center;font:700 24px/1.3 ${FONT};color:#111827">${esc(heading)}</td></tr>
${rows}
</table></td></tr>
<tr><td style="padding:20px 8px 0;text-align:center;font:400 12px/1.6 ${FONT};color:#9ca3af">SkiledJob · Local jobs across the United States<br>skiledjob.com</td></tr>
</table></td></tr></table></body></html>`;
}
