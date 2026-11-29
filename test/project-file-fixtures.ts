import { PDFDocument } from 'pdf-lib';

export async function projectPdf(pages = 1): Promise<Buffer> {
  const document = await PDFDocument.create();
  for (let page = 0; page < pages; page++) document.addPage();
  return Buffer.from(await document.save());
}

export function projectPdfWithSize(pdf: Buffer, size: number): Buffer {
  // Keep the header, cross-reference offset and EOF in their valid positions.
  const startxref = pdf.lastIndexOf('startxref');
  return Buffer.concat([pdf.subarray(0, startxref), Buffer.alloc(size - pdf.length, 0x20), pdf.subarray(startxref)]);
}

// Minimal synthetic OPC package with a content-types part, root relationship and Word document.
export const projectDocx = Buffer.from([
  'UEsDBBQAAAAIAMJrfF10JJxTuwAAAD4BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQuQ7CMAyGX6XKiqgRAwNquwArMPACVuq2',
  'EbkUuxxvT8o1sDHa//FZrk73SFzcnPVcq0EkrgFYD+SQyxDJZ6ULyaHkMfUQUZ+xJ1guFivQwQt5mcvUoZpqSx2OVordLa/ZBF+r',
  'RJZVsXkZJ1atMEZrNErW4eLbH8r8TShz8unhwUSeZYOCpjpcKCXTUnHEJHt0uQ6uIbXQBj26jCgn41+80HVG0zc/tcUUNDEb3ztb',
  'fhWHxn/ugOfbmgdQSwMEFAAAAAgAwmt8XWF7L0OJAAAA8gAAAAsAAABfcmVscy8ucmVsc43POw4CIRAG4KsQDrCzWlgYoLLZ1ngB',
  'AsMjLo8MGPX2UlisxsJy5p98f0accdU9ltxCrI090pqb5KH3egRoJmDSbSoV80hcoaT7GMlD1eaqPcJ+ng9AW4MrsTXZYiWnxe44',
  'uzwr/mMX56LBUzG3hLn/qPi6GLImj13yeyEL9r2eBstBCfh4Ub0AUEsDBBQAAAAIAMJrfF05qW7iYAAAAHcAAAARAAAAd29yZC9k',
  'b2N1bWVudC54bWxFjTEOgCAMAL9ifIA1Dg4E+QsCooltCcWgv1cH43S53HC6Ks/uwEClOXEnUXVq11KSAhC3BrTScQr0tIUz2vJo',
  'jlA5+5TZBZGNIu4w9P0IaDdqja5qZn+9TGA0fAr/ytxQSwECFAMUAAAACADCa3xddCScU7sAAAA+AQAAEwAAAAAAAAAAAAAAgAEA',
  'AAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIAMJrfF1hey9DiQAAAPIAAAALAAAAAAAAAAAAAACAAewAAABfcmVscy8u',
  'cmVsc1BLAQIUAxQAAAAIAMJrfF05qW7iYAAAAHcAAAARAAAAAAAAAAAAAACAAZ4BAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAA',
  'AwADALkAAAAtAgAAAAA=',
].join(''), 'base64');
