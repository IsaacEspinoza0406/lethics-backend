import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ProjectFilePort, ProjectOwner, VerifiedProjectFile } from '../application/project-ports';
import { PROJECT_DOCUMENT_LIMIT } from '../domain/approved-project-policy';
import { documentMime, projectDocumentName, projectFileHash } from '../domain/project-document';

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

const contains = (parent: string, child: string) => {
  const part = relative(parent, child);
  return !part || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep));
};

@Injectable()
export class LocalProjectFiles extends ProjectFilePort {
  constructor(private readonly config: ConfigService) { super(); }

  private async root(): Promise<string> {
    const configured = this.config.get<string>('PROJECT_FILES_LOCAL_DIR');
    if (this.config.get('NODE_ENV', process.env.NODE_ENV) === 'production' || !configured || !isAbsolute(configured) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(configured))) {
      throw new ServiceUnavailableException('Almacenamiento privado de proyectos no configurado.');
    }
    const root = resolve(configured), checkout = await realpath(process.cwd());
    const actual = await realpath(root), info = await lstat(root);
    if (relative(root, actual) || contains(checkout, actual) || contains(actual, checkout) ||
      !info.isDirectory() || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))) {
      throw new Error('Directorio privado incompatible');
    }
    return actual;
  }

  private fileName(owner: Readonly<ProjectOwner>, reference: string): string {
    return createHash('sha256').update(JSON.stringify([owner.usuarioId, owner.cursoId, reference])).digest('hex');
  }

  async read(owner: Readonly<ProjectOwner>, referencia: string): Promise<Buffer | null> {
    if (!/^[a-f\d]{64}$/.test(referencia)) return null;
    const path = join(await this.root(), this.fileName(owner, referencia));
    try {
      const info = await lstat(path);
      if (!info.isFile() || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))) {
        throw new Error('Archivo privado incompatible');
      }
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev ||
          stat.size < 1 || stat.size > PROJECT_DOCUMENT_LIMIT) throw new Error('Archivo privado inválido');
        const bytes = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
          if (bytesRead === 0) throw new Error('El archivo cambió durante la lectura');
          offset += bytesRead;
        }
        if ((await file.stat()).size !== stat.size) throw new Error('El archivo cambió durante la lectura');
        return bytes;
      } finally { await file.close(); }
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    }
  }

  async verify(owner: Readonly<ProjectOwner>, referencia: string): Promise<VerifiedProjectFile | null> {
    const bytes = await this.read(owner, referencia);
    if (!bytes) return null;
    const mime = documentMime(bytes);
    return { usuarioId: owner.usuarioId, cursoId: owner.cursoId, referencia, nombre: projectDocumentName(mime), mime, bytes: bytes.length, sha256: projectFileHash(bytes) };
  }

  async store(file: Readonly<VerifiedProjectFile>, bytes: Buffer): Promise<void> {
    if (!/^[a-f\d]{64}$/.test(file.referencia) || bytes.length !== file.bytes ||
      bytes.length > PROJECT_DOCUMENT_LIMIT || projectFileHash(bytes) !== file.sha256 ||
      documentMime(bytes) !== file.mime) throw new Error('Archivo privado incompatible');
    const target = join(await this.root(), this.fileName(file, file.referencia));
    const temporary = join(dirname(target), '.upload-' + randomUUID());
    const pending = await open(temporary, 'wx', 0o600);
    try {
      try {
        await pending.writeFile(bytes);
        await pending.sync();
      } finally { await pending.close(); }
      try { await link(temporary, target); } // Atomic publish without overwriting a replay.
      catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
        const existing = await this.verify(file, file.referencia);
        if (existing?.sha256 !== file.sha256 || existing.bytes !== file.bytes) throw new Error('Conflicto de almacenamiento');
      }
      if (process.platform !== 'win32') {
        const parent = await open(dirname(target), constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
        try { await parent.sync(); } finally { await parent.close(); }
      }
    } finally { await unlink(temporary); }
  }
}
