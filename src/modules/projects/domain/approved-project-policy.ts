import { PROJECT_EVIDENCE_HOSTS } from '../../../config/project-evidence-hosts';
import { ProjectPolicy } from './project';

export const PDF_MIME = 'application/pdf';
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const PROJECT_DOCUMENT_LIMIT = 10_000_000;

export const APPROVED_PROJECT_POLICY = Object.freeze({
  archivoObligatorio: true,
  maxArchivos: 1,
  formatosArchivo: Object.freeze([PDF_MIME, DOCX_MIME]),
  maxArchivoBytes: PROJECT_DOCUMENT_LIMIT,
  maxEnlaces: 3,
  hostsEnlace: PROJECT_EVIDENCE_HOSTS,
  maxEntregas: 3,
} satisfies ProjectPolicy);
