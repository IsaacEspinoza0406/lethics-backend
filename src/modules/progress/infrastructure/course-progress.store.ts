import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { COURSE_PROGRESS_STATES, CourseProgress } from '../domain/course-progress';
import { hasUniqueIndex } from './lesson-progress-indexes';

type Summary = Pick<CourseProgress, 'modulos' | 'porcentajeGlobal' | 'racha'>;

/** Persistence of `progreso_curso`. The summary is rewritten from the detailed records; completion never reverts. */
@Injectable()
export class CourseProgressStore {
  constructor(@InjectConnection() private readonly connection: Connection,
    @InjectModel('ProgresoCurso') private readonly records: Model<CourseProgress>) {}

  async assertStorage(): Promise<void> {
    if (this.connection.readyState !== 1 || !this.connection.db) throw new Error('Sin conexión');
    const names = await this.connection.db.listCollections({ name: 'progreso_curso' }, { nameOnly: true }).toArray();
    if (names.length !== 1 || !(await hasUniqueIndex(this.connection.db, 'progreso_curso', ['usuarioId', 'cursoId']))) throw new Error('Almacenamiento sin preparar');
  }
  async find(usuarioId: Types.ObjectId, cursoId: Types.ObjectId) {
    const record = await this.records.findOne({ usuarioId, cursoId }).lean();
    if (!record) return null;
    if (!COURSE_PROGRESS_STATES.includes(record.estado) || (record.estado === 'completado') !== (record.fechaFinalizacion instanceof Date)) throw new Error('Progreso de curso incompatible');
    return record;
  }
  /** Modules the student already passed. Approval never reverts, so a stored one stays valid. */
  async approvedModules(usuarioId: Types.ObjectId, cursoId: Types.ObjectId): Promise<Set<string>> {
    const record = await this.find(usuarioId, cursoId);
    return new Set((record?.modulos ?? []).filter((m) => m.aprobado === true).map((m) => m.moduloId.toHexString()));
  }
  /** Marks modules as passed. The assessment adapter reads this, because it cannot ask for quiz results itself. */
  async recordApprovals(usuarioId: Types.ObjectId, cursoId: Types.ObjectId, moduloIds: readonly Types.ObjectId[]): Promise<void> {
    const key = { usuarioId, cursoId };
    await this.ensureRecord(key);
    for (const moduloId of moduloIds) {
      await this.addModule(key, { moduloId, estado: 'disponible', aprobado: true, simulador: false });
      await this.records.updateOne({ ...key, 'modulos.moduloId': moduloId }, { $set: { 'modulos.$.aprobado': true } }, { runValidators: true });
    }
  }
  /**
   * Saves the summary and, when `completed`, closes the course once, keeping the first completion date. The summary
   * may have been computed before a concurrent approval, so modules are updated one by one and never replaced.
   */
  async save(usuarioId: Types.ObjectId, cursoId: Types.ObjectId, summary: Summary, completed: boolean) {
    const key = { usuarioId, cursoId };
    await this.ensureRecord(key);
    await this.records.updateOne(key, { $set: { porcentajeGlobal: summary.porcentajeGlobal, racha: summary.racha } }, { runValidators: true });
    for (const module of summary.modulos) {
      await this.addModule(key, module);
      // `$max` only raises `false` to `true`.
      await this.records.updateOne({ ...key, 'modulos.moduloId': module.moduloId },
        { $set: { 'modulos.$.estado': module.estado, 'modulos.$.simulador': module.simulador }, $max: { 'modulos.$.aprobado': module.aprobado } }, { runValidators: true });
    }
    if (completed) await this.records.updateOne({ ...key, estado: 'en_curso' }, { $set: { estado: 'completado', fechaFinalizacion: new Date() } }, { runValidators: true });
    const stored = await this.find(usuarioId, cursoId);
    if (!stored) throw new Error('Progreso de curso no guardado');
    return stored;
  }
  private async ensureRecord(key: { usuarioId: Types.ObjectId; cursoId: Types.ObjectId }): Promise<void> {
    const create = () => this.records.updateOne(key, { $setOnInsert: { modulos: [], porcentajeGlobal: 0, racha: { diasActuales: 0, mejorRacha: 0 }, estado: 'en_curso', fechaFinalizacion: null } }, { upsert: true, runValidators: true });
    try { await create(); }
    catch (error) { if ((error as { code?: unknown }).code !== 11000) throw error; await create(); }
  }
  /** Adds the module entry only if it is missing; the condition and the push are a single atomic write. */
  private async addModule(key: { usuarioId: Types.ObjectId; cursoId: Types.ObjectId }, module: CourseProgress['modulos'][number]): Promise<void> {
    await this.records.updateOne({ ...key, 'modulos.moduloId': { $ne: module.moduloId } }, { $push: { modulos: module } }, { runValidators: true });
  }
}
