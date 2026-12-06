import { isWellFormedText } from '../well-formed-text.js';

/** Syntactic same-origin path. Detail routes still pass. Open redirects do not. */
export function isAppRelativePath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (value.includes('#') || value.includes('\\') || value.includes('//')) return false;
  if (/[\u0000-\u001F\u007F]/.test(value)) return false;
  if (!isWellFormedText(value)) return false;
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { return false; }
  if (!decoded.startsWith('/') || decoded.startsWith('//')) return false;
  if (decoded.includes('#') || decoded.includes('\\') || decoded.includes('//')) return false;
  if (/[\u0000-\u001F\u007F]/.test(decoded)) return false;
  const [path = ''] = decoded.split('?');
  if (path.includes(':')) return false;
  return true;
}
