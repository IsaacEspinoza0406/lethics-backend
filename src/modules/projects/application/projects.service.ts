import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { CourseProject, ProjectCoursePort, ProjectFilePort, ProjectOwner, ProjectSubmissionPort, VerifiedProjectFile } from './project-ports';
import { canonicalEvidence, Evidence, EvidenceInput, evidenceInput, ProjectPolicy, ProjectSubmission, submissionSlot, validFile, validPolicy, validSubmission, validText } from '../domain/project';

import { createHash } from 'node:crypto';
import { documentMime, projectDocumentName, projectFileHash } from '../domain/project-document';
import { validateProjectDocument } from './project-document';

type Stored = ProjectSubmission & { _id: Types.ObjectId };
@Injectable()
export class ProjectsService implements ProjectSubmissionPort {
  constructor(@InjectConnection() private readonly connection: Connection,
    @InjectModel('EntregaProyecto') private readonly submissions: Model<ProjectSubmission>,
    private readonly courses: ProjectCoursePort, private readonly files: ProjectFilePort) {}

  private async controlled<T>(action: () => Promise<T>): Promise<T> {
    try { return await action(); }
    catch (error) { if (error instanceof HttpException) throw error; throw new ServiceUnavailableException('Proyectos no disponibles.'); }
  }
  private id(value: string): Types.ObjectId {
    if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw new BadRequestException('Identificador inválido.');
    return new Types.ObjectId(value);
  }
  private inputs(values: EvidenceInput[]): EvidenceInput[] {
    try { return canonicalEvidence(values); } catch { throw new BadRequestException('Evidencias inválidas.'); }
  }
  private async storage(write = false): Promise<void> {
    if (this.connection.readyState !== 1 || !this.connection.db || !(await this.connection.db.listCollections({ name: 'entregas_proyecto' }, { nameOnly: true }).toArray()).length) throw new Error('Almacenamiento sin preparar');
    if (write) {
      const indexes = await this.connection.db.collection('entregas_proyecto').listIndexes().toArray();
      if (!indexes.some((i) => i.name === 'usuarioId_1_solicitudId_1' && i.unique === true && !i.hidden && !i.sparse && !i.partialFilterExpression &&
        Object.keys(i.key).join(',') === 'usuarioId,solicitudId' && i.key.usuarioId === 1 && i.key.solicitudId === 1 && (!i.collation || i.collation.locale === 'simple'))) throw new Error('Índice no disponible');
    }
  }
  private async course(user: string, course: string): Promise<CourseProject> {
    const value = await this.courses.describe(Object.freeze({ usuarioId: user, cursoId: course }));
    if (!value) throw new NotFoundException('Proyecto no disponible.');
    if (value.cursoId !== course || !validText(value.instrucciones, 20000) || !validPolicy(value.politica)) throw new Error('Contrato de curso incompatible');
    const p = value.politica;
    return { cursoId: value.cursoId, instrucciones: value.instrucciones, politica: {
      maxEntregas: p.maxEntregas, maxEnlaces: p.maxEnlaces, hostsEnlace: [...p.hostsEnlace], maxArchivos: p.maxArchivos,
      formatosArchivo: [...p.formatosArchivo], maxArchivoBytes: p.maxArchivoBytes,
      ...(p.archivoObligatorio !== undefined && { archivoObligatorio: p.archivoObligatorio }),
    } };
  }
  private view(value: Stored) {
    if (!validSubmission(value)) throw new Error('Entrega incompatible');
    return { id: value._id.toHexString(), cursoId: value.cursoId.toHexString(), solicitudId: value.solicitudId, estado: value.estado, fechaEntrega: value.fechaEntrega.toISOString(),
      evidencias: value.evidencias.map((e) => e.tipo === 'enlace' ? { tipo: e.tipo, url: e.url } : { tipo: e.tipo, nombre: e.nombre, mime: e.mime, bytes: e.bytes }) };
  }
  private replay(value: Stored, cursoId: Types.ObjectId, inputs: EvidenceInput[]) {
    if (!value.cursoId.equals(cursoId) || JSON.stringify(evidenceInput(value.evidencias)) !== JSON.stringify(inputs)) throw new ConflictException('solicitudId ya utilizado para otra entrega.');
    return this.view(value);
  }
  async instructions(user: string, course: string) {
    return this.controlled(async () => { const usuarioId = this.id(user), cursoId = this.id(course); return this.course(usuarioId.toHexString(), cursoId.toHexString()); });
  }
  private fileReference(owner: Readonly<ProjectOwner>, request: string, hash: string): string {
    return createHash('sha256').update(JSON.stringify([owner.usuarioId, owner.cursoId, request, hash])).digest('hex');
  }

  private allowedEvidence(inputs: EvidenceInput[], policy: ProjectPolicy): boolean {
    const files = inputs.filter((entry) => entry.tipo === 'archivo').length;
    return files <= policy.maxArchivos && (!policy.archivoObligatorio || files === 1) &&
      inputs.length - files <= policy.maxEnlaces &&
      inputs.every((entry) => entry.tipo === 'archivo' || policy.hostsEnlace.includes(new URL(entry.url).hostname));
  }

  async submit(user: string, course: string, input: { solicitudId: string; evidencias: EvidenceInput[] }, document?: Buffer) {
    return this.controlled(async () => {
      const usuarioId = this.id(user), cursoId = this.id(course);
      if (!validText(input.solicitudId, 128)) throw new BadRequestException('solicitudId inválido.');
      const owner = Object.freeze({ usuarioId: usuarioId.toHexString(), cursoId: cursoId.toHexString() });
      if (document && (!Array.isArray(input.evidencias) || input.evidencias.some((item) => item?.tipo === 'archivo'))) {
        throw new BadRequestException('Envía un solo documento.');
      }
      const hash = document ? projectFileHash(document) : undefined;
      const referencia = hash ? this.fileReference(owner, input.solicitudId, hash) : undefined;
      const inputs = this.inputs(referencia ? [...input.evidencias, { tipo: 'archivo', referencia }] : input.evidencias);
      await this.storage(true);
      const filter = { usuarioId, solicitudId: input.solicitudId }, previous = await this.submissions.findOne(filter).lean();
      if (previous) return this.replay(previous, cursoId, inputs);
      const { politica: policy } = await this.course(owner.usuarioId, owner.cursoId);
      if (!this.allowedEvidence(inputs, policy)) throw new BadRequestException('Documento o enlaces fuera de la política del proyecto.');
      let upload: VerifiedProjectFile | undefined;
      if (document && hash && referencia) {
        if (!this.files.store) throw new Error('El almacenamiento no recibe documentos.');
        const mime = await validateProjectDocument(document);
        upload = { ...owner, referencia, nombre: projectDocumentName(mime), mime, bytes: document.length, sha256: hash };
      }
      const evidencias: Evidence[] = [];
      for (const evidence of inputs) {
        if (evidence.tipo === 'enlace') {
          evidencias.push(evidence);
        } else {
          const file = upload ?? await this.files.verify(owner, evidence.referencia);
          if (!file || file.usuarioId !== owner.usuarioId || file.cursoId !== owner.cursoId || file.referencia !== evidence.referencia ||
            (policy.archivoObligatorio && file.referencia !== this.fileReference(owner, input.solicitudId, file.sha256))) {
            throw new BadRequestException('Archivo no disponible para esta entrega.');
          }
          if (!validFile(file)) throw new Error('Prueba de archivo incompatible');
          if (!policy.formatosArchivo.includes(file.mime) || file.bytes > policy.maxArchivoBytes) throw new BadRequestException('Formato o tamaño del archivo no permitido.');
          evidencias.push({ tipo: 'archivo', referencia: file.referencia, nombre: file.nombre, mime: file.mime, bytes: file.bytes, sha256: file.sha256 });
        }
      }
      const session = await this.connection.startSession();
      try {
        // Bounded retries: remaining transient contention may return 503; never exceed policy.
        for (let retry = 0; retry < 4; retry++) {
          try {
            return await session.withTransaction(async () => {
              const previous = await this.submissions.findOne(filter).session(session).lean();
              if (previous) return this.replay(previous, cursoId, inputs);
              const count = await this.submissions.countDocuments({ usuarioId, cursoId }).session(session);
              if (count >= policy.maxEntregas) throw new ForbiddenException('Límite de entregas del proyecto agotado.');
              const [record] = await this.submissions.create([{ _id: submissionSlot(usuarioId, cursoId, count + 1), usuarioId, cursoId,
                solicitudId: input.solicitudId, fechaEntrega: new Date(), estado: 'registrada', evidencias }], { session });
              const response = this.view(record.toObject() as Stored);
              // A storage failure aborts the database write. An ambiguous commit can
              // leave a private blob, so storage is immutable and replays use the same key.
              if (upload && document) await this.files.store!(upload, document);
              return response;
            }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
          } catch (error) {
            if ((error as { code?: number }).code !== 11000) throw error;
            const winner = await this.submissions.findOne(filter).lean();
            if (winner) return this.replay(winner, cursoId, inputs);
            if (retry === 3) throw error;
          }
        }
        throw new Error('Contención no resuelta');
      } finally { await session.endSession(); }
    });
  }
  async history(user: string, course: string, page: { pagina: number; limite: number }) {
    return this.controlled(async () => {
      await this.storage();
      const records = await this.submissions.find({ usuarioId: this.id(user), cursoId: this.id(course) }).sort({ fechaEntrega: -1, _id: -1 }).skip((page.pagina - 1) * page.limite).limit(page.limite + 1).lean();
      return { items: records.slice(0, page.limite).map((r) => this.view(r)), ...page, hayMas: records.length > page.limite };
    });
  }
  async get(user: string, submission: string) {
    return this.controlled(async () => {
      await this.storage();
      const record = await this.submissions.findOne({ _id: this.id(submission), usuarioId: this.id(user) }).lean();
      if (!record) throw new NotFoundException('Entrega no disponible.');
      return this.view(record);
    });
  }
  async download(user: string, submission: string) {
    return this.controlled(async () => {
      await this.storage();
      const record = await this.submissions.findOne({ _id: this.id(submission), usuarioId: this.id(user) }).lean();
      if (!record) throw new NotFoundException('Documento no disponible.');
      if (!validSubmission(record)) throw new Error('Entrega incompatible');
      const files = record.evidencias.filter((item) => item.tipo === 'archivo');
      if (files.length !== 1) throw new NotFoundException('Documento no disponible.');
      const [file] = files;
      const bytes = await this.files.read?.(
        { usuarioId: record.usuarioId.toHexString(), cursoId: record.cursoId.toHexString() }, file.referencia,
      );
      if (!bytes || bytes.length !== file.bytes || projectFileHash(bytes) !== file.sha256 || documentMime(bytes) !== file.mime) throw new Error('Documento no disponible o incompatible');
      return { bytes, nombre: projectDocumentName(file.mime), mime: file.mime };
    });
  }

  async hasValidSubmission(user: string, course: string): Promise<boolean> {
    return this.controlled(async () => {
      await this.storage();
      const usuarioId = this.id(user), cursoId = this.id(course);
      const filter = { usuarioId, cursoId, estado: 'registrada' };
      const latest = await this.submissions.findOne(filter).sort({ fechaEntrega: -1, _id: -1 }).lean();
      if (!latest) return false;
      if (!validSubmission(latest)) throw new Error('Entrega incompatible');
      const owner = { usuarioId: usuarioId.toHexString(), cursoId: cursoId.toHexString() };
      const definition = await this.courses.describe(owner);
      if (!definition) return false;
      if (definition.cursoId !== owner.cursoId || !validPolicy(definition.politica)) throw new Error('Contrato de curso incompatible');
      const policy = definition.politica;
      if (!policy.archivoObligatorio) return true;

      const records = this.submissions.find({ ...filter, 'evidencias.tipo': 'archivo' })
        .sort({ fechaEntrega: -1, _id: -1 }).lean().cursor();
      try {
        for await (const record of records) {
          if (!validSubmission(record)) throw new Error('Entrega incompatible');
          if (!this.allowedEvidence(evidenceInput(record.evidencias), policy)) continue;
          const file = record.evidencias.find((item) => item.tipo === 'archivo');
          if (!file || !policy.formatosArchivo.includes(file.mime) || file.bytes > policy.maxArchivoBytes) continue;
          const stored = await this.files.verify(owner, file.referencia);
          if (!stored || stored.sha256 !== file.sha256 || stored.bytes !== file.bytes || stored.mime !== file.mime) {
            throw new Error('Documento de la entrega no disponible o incompatible');
          }
          return true;
        }
        return false;
      } finally { await records.close(); }
    });
  }
}
