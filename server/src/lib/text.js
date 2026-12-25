/**
 * Job description text: readable plain text from HTML, escaped HTML (&lt;p&gt;) or plain text.
 *
 * Job boards and APIs (Greenhouse, Lever, Ashby, SmartRecruiters, Jooble, USAJOBS, feeds) send descriptions in every
 * form. The collector cleans them when it saves them (collector/processing/normalize.py, html_to_text); this does the
 * same when a description is shown, so listings saved before that cleaning also read cleanly. The stored record is
 * not changed. The result is plain text: pages put it on screen as text (escaped), never as HTML, so nothing in a
 * description can run as a script.
 */

// A real tag (<p>, </div>, <br/>, <li class="x">), not "pay < $20".
const TAG = /<\/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^<>]*)?\/?>/;
// The same written escaped, as some feeds send it: &lt;p&gt; or &amp;lt;p&amp;gt;.
const ESCAPED_TAG = /&(?:amp;)*lt;\s*\/?[a-zA-Z][a-zA-Z0-9]*(?:\s[\s\S]*?)?\/?\s*&(?:amp;)*gt;/;
const ENTITY = /&(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/;

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„',
  bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', deg: '°', cent: '¢', pound: '£', euro: '€', yen: '¥',
  sect: '§', para: '¶', times: '×', divide: '÷', plusmn: '±', frac12: '½', frac14: '¼', frac34: '¾', laquo: '«', raquo: '»',
  iexcl: '¡', iquest: '¿', aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü', ccedil: 'ç', agrave: 'à',
  egrave: 'è', ecirc: 'ê', ocirc: 'ô', ouml: 'ö', auml: 'ä', szlig: 'ß', zwj: '', zwnj: '', shy: '',
};

/** Decode HTML entities once (named, decimal and hex). Unknown names are left as they are. */
export function decodeEntities(s) {
  return String(s).replace(/&(#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    }
    return Object.hasOwn(NAMED, e) ? NAMED[e] : m;
  });
}

const BLOCK = 'p|div|ul|ol|h[1-6]|tr|table|section|article|header|footer|blockquote|pre|dl|dt|dd';

function stripTags(s) {
  return s
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|noscript|iframe|object|template|head|svg)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(new RegExp(`</?(?:${BLOCK})\\b[^>]*>`, 'gi'), '\n\n')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^<>]*)?\/?>/g, '');
}

/** Readable plain text: keeps paragraphs and "• " bullets, decodes entities, drops tags, scripts and styles. */
export function htmlToText(value) {
  if (value == null || value === '') return '';
  let text = String(value).replace(/<\/?[a-zA-Z][^<>]*$/, ''); // a tag cut off by a length limit
  let decoded = false;
  for (let pass = 0; pass < 4; pass++) {
    if (TAG.test(text)) { text = decodeEntities(stripTags(text)); decoded = true; } // may reveal escaped tags: loop
    else if (ESCAPED_TAG.test(text)) text = decodeEntities(text); // &lt;p&gt; -> <p>, parsed on the next pass
    else break;
  }
  if (!decoded && ENTITY.test(text)) text = decodeEntities(text);
  text = text.replace(/\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim())
    .map(l => (/^[•●▪◦]\S/.test(l) ? '• ' + l.slice(1).trim() : l));
  text = lines.join('\n').replace(/\n{3,}/g, '\n\n');
  for (let i = 0; i < 2; i++) text = text.replace(/^(• [^\n]*)\n\n(?=• )/gm, '$1\n'); // one list, no blank lines
  return text.trim();
}
