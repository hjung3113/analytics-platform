import { XlsxRefusal } from './preview-xlsx-zip.js';

const PREVIEW_XLSX_MAX_TOKEN_CHARS = 1024 * 1024;
const CDATA_START = '<![CDATA[';
const DOCTYPE_START = '<!DOCTYPE';
const TEXT_BOUNDARY = /<!--|<!\[CDATA\[|<!DOCTYPE|<\?|</gu;
const TAG_BOUNDARY = /[>"']/gu;

/** Bound the text and markup SAX may buffer. A quoted or literal `>` is part of its construct. */
export function xmlTokenGuard() {
  // Withhold the suffix until the scanner can classify any split delimiter.
  const lookahead = Math.max(CDATA_START.length, DOCTYPE_START.length) - 1;
  let tail = '';
  let chars = 0;
  let mode: 'text' | 'tag' | 'literal' = 'text';
  let terminator = '';
  let afterLiteral: 'text' | 'tag' = 'text';

  function count(n: number) {
    chars += n;
    if (chars > PREVIEW_XLSX_MAX_TOKEN_CHARS) throw new XlsxRefusal('preview.too_large');
  }

  return (chunk: string, endOfInput = false) => {
    const text = tail + chunk;
    const end = endOfInput ? text.length : Math.max(0, text.length - lookahead);
    let offset = 0;
    while (offset < end) {
      if (mode === 'literal') {
        const close = text.indexOf(terminator, offset);
        const next = close < 0 || close >= end ? end : close + terminator.length;
        count(next - offset);
        offset = next;
        if (close < 0 || close >= end) break;
        mode = afterLiteral;
        if (mode === 'text') chars = 0;
        continue;
      }
      const boundary = mode === 'text' ? TEXT_BOUNDARY : TAG_BOUNDARY;
      boundary.lastIndex = offset;
      const match = boundary.exec(text);
      if (!match || match.index >= end) {
        count(end - offset);
        offset = end;
        break;
      }
      const marker = match[0];
      count(match.index - offset);
      offset = boundary.lastIndex;
      if (mode === 'text') {
        if (marker === DOCTYPE_START) throw new XlsxRefusal('preview.unsupported');
        chars = marker.length;
        mode = 'tag';
        if (marker === '<') continue;
        terminator = marker === '<!--' ? '-->' : marker === CDATA_START ? ']]>' : '?>';
        afterLiteral = 'text';
      } else {
        count(marker.length);
        if (marker === '>') {
          mode = 'text';
          chars = 0;
          continue;
        }
        terminator = marker;
        afterLiteral = 'tag';
      }
      mode = 'literal';
    }
    tail = text.slice(offset);
    return text.slice(0, offset);
  };
}
