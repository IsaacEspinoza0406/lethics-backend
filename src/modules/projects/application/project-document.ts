import { BadRequestException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import { Worker } from 'node:worker_threads';
import { TextDecoder } from 'node:util';
import crc32 from 'buffer-crc32';
import { SaxesParser, SaxesTagNS } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import { DOCX_MIME, PDF_MIME, PROJECT_DOCUMENT_LIMIT } from '../domain/approved-project-policy';
import { documentMime } from '../domain/project-document';

const CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_REL = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument',
];
const WORD_NS = [
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
];
const WORD_MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const MAX_EXPANDED = 64 * 1024 * 1024;
const MAX_XML = 8 * 1024 * 1024;
const MAX_ACTIVE_VALIDATIONS = 4;
let activeValidations = 0;

function validatePdf(bytes: Buffer): Promise<void> {
  const end = /startxref[\r\n \t]+(\d+)[\r\n \t]+%%EOF[\r\n \t]*$/.exec(bytes.subarray(-2048).toString('latin1'));
  const xref = Number(end?.[1]);
  if (!Number.isSafeInteger(xref) || xref < 9 || xref >= bytes.length ||
    !/^(?:xref\s|\d+\s+\d+\s+obj\b)/.test(bytes.subarray(xref, xref + 64).toString('latin1'))) {
    throw new Error('Referencia PDF inválida');
  }
  // Parsing untrusted PDF object streams must not block the HTTP event loop.
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { PDFDocument } = require(workerData.parser);
    PDFDocument.load(workerData.bytes, { throwOnInvalidObject: true, updateMetadata: false })
      .then((pdf) => parentPort.postMessage(!pdf.isEncrypted && pdf.getPageCount() > 0))
      .catch(() => parentPort.postMessage(false));
  `, { eval: true, stdout: true, stderr: true, workerData: { bytes, parser: require.resolve('pdf-lib') },
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 2 } });

  worker.stdout.resume();
  worker.stderr.resume();
  let timeout: ReturnType<typeof setTimeout>;
  return new Promise<void>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('Validación PDF excedió el tiempo máximo')), 5000);
    worker.once('message', (valid: unknown) => valid === true ? resolve() : reject(new Error('Estructura PDF inválida')));
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('Validación PDF interrumpida')));
  }).finally(async () => {
    clearTimeout(timeout);
    await worker.terminate();
  });
}

interface ParsedPart {
  root: SaxesTagNS;
  hasWordBody: boolean;
  contentTypes: Map<string, string>;
  mainTargets: string[];
}
function parsePart(bytes: Buffer): ParsedPart {
  const xml = new SaxesParser({ xmlns: true });
  let root: SaxesTagNS | undefined, depth = 0, hasWordBody = false;
  const contentTypes = new Map<string, string>(), mainTargets: string[] = [];
  xml.on('doctype', () => { throw new Error('DTD no permitido'); });
  xml.on('opentag', (tag) => {
    depth++;
    if (depth > 256) throw new Error('XML demasiado profundo');
    root ??= tag;
    if (depth !== 2) return;
    const attr = (key: string) => tag.attributes[key]?.value;
    if (tag.local === 'Override' && tag.uri === CONTENT_TYPES) {
      const part = attr('PartName'), mime = attr('ContentType');
      if (!part || !mime || /vbaproject|macroenabled/i.test(mime) || contentTypes.has(part)) throw new Error('Tipo de parte inválido');
      contentTypes.set(part, mime);
    }
    if (tag.local === 'Relationship' && tag.uri === PACKAGE_REL && OFFICE_REL.includes(attr('Type') ?? '')) {
      const target = attr('Target'), mode = attr('TargetMode');
      if (!target || (mode && mode !== 'Internal') || !/^\/?[a-z\d_.-]+(?:\/[a-z\d_.-]+)*\.xml$/i.test(target) ||
        target.split('/').some((part) => part === '.' || part === '..')) throw new Error('Parte principal inválida');
      mainTargets.push(target.replace(/^\//, ''));
    }
    if (root.local === 'document' && tag.local === 'body' && tag.uri === root.uri) {
      if (hasWordBody) throw new Error('Cuerpo repetido');
      hasWordBody = true;
    }
  });
  xml.on('closetag', () => { depth--; });
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  xml.write(new TextDecoder(encoding, { fatal: true }).decode(bytes)).close();
  if (!root) throw new Error('XML sin raíz');
  return { root, hasWordBody, contentTypes, mainTargets };
}

async function validateDocx(bytes: Buffer): Promise<void> {
  const zip = await fromBufferPromise(bytes, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true });
  try {
    if (zip.entryCount < 3 || zip.entryCount > 1024) throw new Error('Cantidad de partes inválida');
    let expanded = 0;
    const names = new Set<string>(), offsets = new Set<number>(), parts = new Map<string, ParsedPart>();
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName, key = name.toLowerCase();
      expanded += entry.uncompressedSize;
      if (expanded > MAX_EXPANDED || names.has(key) || offsets.has(entry.relativeOffsetOfLocalHeader) || !entry.canDecodeFileData() || entry.isEncrypted() ||
        /[%?#]/.test(name) || [...name].some((char) => char.charCodeAt(0) < 32)) throw new Error('Parte ZIP no permitida');
      names.add(key);
      offsets.add(entry.relativeOffsetOfLocalHeader);
      const header = await zip.readLocalFileHeaderPromise(entry);
      if (!entry.fileNameRaw.equals(header.fileName) || header.compressionMethod !== entry.compressionMethod ||
        header.generalPurposeBitFlag !== entry.generalPurposeBitFlag ||
        (!(header.generalPurposeBitFlag & 8) && header.crc32 !== entry.crc32)) throw new Error('Cabecera ZIP incompatible');
      if (name.endsWith('/') && entry.uncompressedSize === 0 && entry.crc32 === 0) continue;
      const xml = /\.(?:xml|rels)$/i.test(name);
      if (xml && entry.uncompressedSize > MAX_XML) throw new Error('Parte XML demasiado grande');
      const chunks: Buffer[] = [];
      let checksum = 0;
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        const data = Buffer.from(chunk as Uint8Array);
        checksum = crc32.unsigned(data, checksum);
        if (xml) chunks.push(data);
      }
      if (checksum !== entry.crc32) throw new Error('CRC inválido');
      if (xml) {
        const part = parsePart(Buffer.concat(chunks));
        // Store only structural results, never the XML or its tree.
        if (name === '[Content_Types].xml' || name === '_rels/.rels' || WORD_NS.includes(part.root.uri)) {
          parts.set(name, part);
        }
      }
    }
    const types = parts.get('[Content_Types].xml'), rels = parts.get('_rels/.rels');
    const target = rels?.mainTargets[0], main = target ? parts.get(target) : undefined;
    if (types?.root.local !== 'Types' || types.root.uri !== CONTENT_TYPES || rels?.root.local !== 'Relationships' ||
      rels.root.uri !== PACKAGE_REL || rels.mainTargets.length !== 1 || types.contentTypes.get('/' + target) !== WORD_MAIN ||
      main?.root.local !== 'document' || !WORD_NS.includes(main.root.uri) || !main.hasWordBody) {
      throw new Error('No es un documento Word Open XML');
    }
  } finally {
    zip.close();
  }
}

export async function validateProjectDocument(bytes: Buffer): Promise<typeof PDF_MIME | typeof DOCX_MIME> {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new BadRequestException('Documento vacío.');
  if (bytes.length > PROJECT_DOCUMENT_LIMIT) throw new PayloadTooLargeException('El documento supera los 10000000 bytes.');
  if (activeValidations >= MAX_ACTIVE_VALIDATIONS) throw new ServiceUnavailableException('Validación de documentos ocupada.');
  activeValidations++;
  try {
    const mime = documentMime(bytes);
    if (mime === PDF_MIME) await validatePdf(bytes);
    else await validateDocx(bytes);
    return mime;
  } catch {
    throw new BadRequestException('El archivo debe ser un PDF o DOCX válido.');
  } finally {
    activeValidations--;
  }
}
