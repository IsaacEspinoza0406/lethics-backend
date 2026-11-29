import { createHash } from 'node:crypto';
import { DOCX_MIME, PDF_MIME } from './approved-project-policy';

export function documentMime(bytes: Buffer): typeof PDF_MIME | typeof DOCX_MIME {
  if (/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.subarray(0, 10).toString('latin1'))) return PDF_MIME;
  if (bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50) return DOCX_MIME;
  throw new Error('Firma desconocida');
}

export function projectFileHash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function projectDocumentName(mime: string): string {
  return mime === PDF_MIME ? 'proyecto.pdf' : 'proyecto.docx';
}
