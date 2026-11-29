import { mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { validateProjectDocument } from '../src/modules/projects/application/project-document';
import { APPROVED_PROJECT_POLICY, DOCX_MIME, PDF_MIME, PROJECT_DOCUMENT_LIMIT } from '../src/modules/projects/domain/approved-project-policy';
import { canonicalLink } from '../src/modules/projects/domain/project';
import { projectFileHash } from '../src/modules/projects/domain/project-document';
import { LocalProjectFiles } from '../src/modules/projects/infrastructure/local-project-files';
import { projectDocx, projectPdf, projectPdfWithSize } from './project-file-fixtures';

describe('Documentos del proyecto', () => {
  it('reconoce PDF y Word Open XML por su contenido y admite el límite decimal exacto', async () => {
    const pdf = await projectPdf();
    const edge = projectPdfWithSize(pdf, PROJECT_DOCUMENT_LIMIT);
    await expect(validateProjectDocument(edge)).resolves.toBe(PDF_MIME);
    await expect(validateProjectDocument(projectDocx)).resolves.toBe(DOCX_MIME);
  });

  it('rechaza archivos truncados, firmas sueltas, ZIP sin documento Word y exceso de tamaño', async () => {
    const pdf = await projectPdf();
    const corruptDocx = Buffer.from(projectDocx);
    corruptDocx[60] ^= 0xff;
    const emptyZip = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');
    for (const payload of [
      Buffer.alloc(0), Buffer.from('%PDF-1.7\n%%EOF'), pdf.subarray(0, -10), corruptDocx,
      projectDocx.subarray(0, -10), emptyZip,
    ]) {
      await expect(validateProjectDocument(payload)).rejects.toMatchObject({ status: 400 });
    }
    await expect(validateProjectDocument(Buffer.alloc(PROJECT_DOCUMENT_LIMIT + 1))).rejects.toMatchObject({ status: 413 });
  });

  it('centraliza hosts exactos y rechaza autoridades ambiguas', () => {
    expect(APPROVED_PROJECT_POLICY.hostsEnlace).toEqual([
      'github.com', 'drive.google.com', 'docs.google.com', 'youtube.com', 'www.youtube.com', 'youtu.be',
    ]);
    for (const candidate of ['https:///github.com/a', 'https://@github.com/a', 'https://%67ithub.com/a',
      'https://github.com./a', 'https://github.com:0443/a', 'https://github.com:8443/a']) {
      expect(() => canonicalLink(candidate)).toThrow();
    }
  });

  it('el almacenamiento valida propiedad, publica sin sobrescribir y rechaza rutas inseguras', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lethics-project-files-unit-'));
    const adapter = new LocalProjectFiles(new ConfigService({ PROJECT_FILES_LOCAL_DIR: root, NODE_ENV: 'test' }));
    const bytes = await projectPdf(), referencia = 'a'.repeat(64);
    const file = { usuarioId: 'owner', cursoId: 'course', referencia, nombre: 'proyecto.pdf',
      mime: PDF_MIME, sha256: projectFileHash(bytes), bytes: bytes.length };
    try {
      await Promise.all([adapter.store(file, bytes), adapter.store(file, bytes)]);
      const keys = await readdir(root);
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^[a-f\d]{64}$/);
      await expect(adapter.verify(file, referencia)).resolves.toEqual(file);
      await expect(adapter.read({ ...file, usuarioId: 'other' }, referencia)).resolves.toBeNull();
      await expect(adapter.read({ ...file, cursoId: 'other' }, referencia)).resolves.toBeNull();
      await expect(adapter.read(file, '../key')).resolves.toBeNull();
      if (process.platform !== 'win32') {
        const alias = join(root, 'alias');
        await symlink(root, alias);
        const unsafe = new LocalProjectFiles(new ConfigService({ PROJECT_FILES_LOCAL_DIR: alias, NODE_ENV: 'test' }));
        await expect(unsafe.read(file, referencia)).rejects.toThrow();
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
