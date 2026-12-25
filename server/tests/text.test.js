// Job description cleaning: HTML, escaped HTML and plain text all become readable plain text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToText, decodeEntities } from '../src/lib/text.js';

test('HTML becomes paragraphs and bullets; entities are decoded; scripts and styles are dropped', () => {
  const html = '<div><p>Hello &amp; welcome to <strong>Rosa&#39;s</strong></p><ul><li>Wash dishes</li><li>Mop&nbsp;floors</li></ul>'
    + '<p>Pay &quot;$18&quot;&nbsp;&ndash; weekly</p><script>alert(1)</script><style>p{color:red}</style><img src=x onerror=alert(1)></div>';
  assert.equal(htmlToText(html), 'Hello & welcome to Rosa\'s\n\n• Wash dishes\n• Mop floors\n\nPay "$18" – weekly');
});

test('escaped and double-escaped HTML is cleaned too', () => {
  assert.equal(htmlToText('&lt;p&gt;Escaped &lt;strong&gt;bold&lt;/strong&gt;&lt;/p&gt;&lt;br&gt;Line two'), 'Escaped bold\n\nLine two');
  assert.equal(htmlToText('&amp;lt;p&amp;gt;Double&amp;lt;/p&amp;gt;'), 'Double');
  assert.equal(htmlToText('<p>&lt;script&gt;alert(1)&lt;/script&gt;Text</p>'), 'Text', 'an escaped script inside HTML is dropped');
});

test('plain text is kept as it is, apart from entities and spacing', () => {
  assert.equal(htmlToText('Plain text, pay < $20 & tips.\n\nSecond   paragraph.'), 'Plain text, pay < $20 & tips.\n\nSecond paragraph.');
  assert.equal(htmlToText('Food &amp; Beverage'), 'Food & Beverage');
  assert.equal(htmlToText('Line one<br>Line two<br/>Line three'), 'Line one\nLine two\nLine three');
  assert.equal(htmlToText('<p>Intro</p><ul><li>A</li>\n\n<li>B</li></ul><p>End</p>'), 'Intro\n\n• A\n• B\n\nEnd');
  assert.equal(htmlToText('<p>Cut off here <div cla'), 'Cut off here');
  assert.equal(htmlToText(null), '');
  assert.equal(decodeEntities('&#x2022; &#8226; &unknown;'), '• • &unknown;');
});
