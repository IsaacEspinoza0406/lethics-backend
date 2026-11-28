import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { ModuleAccessService } from '../../module-access/application/module-access.service';
import { hasUniqueIndex } from '../../progress/infrastructure/lesson-progress-indexes';
import { Feedback, FEEDBACK_STALE_MS, Generation, MAX_FEEDBACK_PER_CASE, validFeedback, validGeneration } from '../domain/feedback';
import { Simulator, SimulatorResponse, validSimulator, validSimulatorResponse } from '../domain/simulator';
import { FeedbackAttempts } from './feedback-attempts';
import { FeedbackGenerator } from './feedback-generator';

/** A generation this request owns: its record and the moment it took it. */
interface Claim {
  _id: Types.ObjectId;
  at: Date;
  created: boolean;
}
const busy = 'La retroalimentación de esta respuesta ya se está generando.';

/**
 * AI feedback on the student's own simulator answers. The answer is already stored, so a provider failure never
 * loses it. The record is claimed before calling the provider: the same answer is never generated twice at once.
 */
@Injectable()
export class FeedbackService {
  constructor(@InjectConnection() private readonly connection: Connection,
    @InjectModel('Simulador') private readonly simulators: Model<Simulator>,
    @InjectModel('RespuestaSimulador') private readonly responses: Model<SimulatorResponse>,
    @InjectModel('RetroalimentacionIA') private readonly feedback: Model<Feedback>,
    private readonly access: ModuleAccessService, private readonly generator: FeedbackGenerator,
    private readonly attempts: FeedbackAttempts) {}

  private async controlled<T>(action: () => Promise<T>): Promise<T> {
    try { return await action(); }
    catch (error) { if (error instanceof HttpException) throw error; throw new ServiceUnavailableException('Retroalimentación no disponible.'); }
  }
  private id(value: string): Types.ObjectId {
    if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw new BadRequestException('Identificador inválido.');
    return new Types.ObjectId(value);
  }
  private async storage(): Promise<void> {
    if (this.connection.readyState !== 1 || !this.connection.db) throw new Error('Sin conexión');
    const names = await this.connection.db.listCollections({ name: { $in: ['respuestas_simulador', 'retroalimentaciones_ia'] } }, { nameOnly: true }).toArray();
    if (names.length !== 2 || !(await hasUniqueIndex(this.connection.db, 'retroalimentaciones_ia', ['respuestaSimuladorId']))) throw new Error('Almacenamiento sin preparar');
  }

  /** The student's own answer, to an active case of a module that is open for them. */
  private async open(userId: string, answerId: string) {
    const usuarioId = this.id(userId), _id = this.id(answerId);
    await this.storage();
    const answer = await this.responses.findOne({ _id, usuarioId }).lean();
    if (!answer) throw new NotFoundException('Respuesta no disponible.');
    if (!validSimulatorResponse(answer)) throw new Error('Respuesta incompatible');
    const simulator = await this.simulators.findOne({ _id: answer.simuladorId, activo: true }).lean();
    if (!simulator) throw new NotFoundException('Simulador no disponible.');
    if (!validSimulator(simulator)) throw new Error('Simulador incompatible');
    await this.access.openModule(userId, simulator.moduloId);
    return { usuarioId, answer, simulator };
  }
  private async find(respuestaSimuladorId: Types.ObjectId) {
    const record = await this.feedback.findOne({ respuestaSimuladorId }).lean();
    if (!record) return null;
    if (!validFeedback(record)) throw new Error('Retroalimentación incompatible');
    return record;
  }
  private view(record: Feedback) {
    const done = record.estado === 'completada';
    return { respuestaId: record.respuestaSimuladorId.toHexString(), estado: record.estado,
      analisis: done ? record.analisis! : null, modelo: done ? record.modelo! : null, generadoEn: done ? record.generadoEn.toISOString() : null };
  }

  async get(userId: string, answerId: string) {
    return this.controlled(async () => {
      const { answer } = await this.open(userId, answerId);
      const record = await this.find(answer._id);
      if (!record) throw new NotFoundException('Esta respuesta todavía no tiene retroalimentación.');
      return this.view(record);
    });
  }

  /** Generates the feedback once. Asking again for a completed one returns it without calling the provider. */
  async request(userId: string, answerId: string) {
    return this.controlled(async () => {
      const { usuarioId, answer, simulator } = await this.open(userId, answerId);
      const existing = await this.find(answer._id);
      if (existing?.estado === 'completada') return this.view(existing);
      if (simulator.modo !== 'ia_asistida') throw new ConflictException('Este caso no ofrece retroalimentación con IA.');
      // The provider receives the current case text, which must be the one the student answered.
      if (answer.version !== simulator.version) throw new ConflictException('El caso cambió desde esta respuesta. Envía una respuesta nueva.');
      if (!this.generator.configured) throw new ServiceUnavailableException('La retroalimentación con IA todavía no está disponible.');
      const claim = await this.claim(answer._id, existing?._id);
      await this.enforceLimit(usuarioId, simulator._id, claim);
      if (!this.attempts.take(usuarioId.toHexString())) {
        await this.release(claim);
        throw new HttpException('Demasiados intentos de retroalimentación. Espera unos minutos.', HttpStatus.TOO_MANY_REQUESTS);
      }
      let generation: Generation;
      try {
        generation = await this.generator.generate({ contexto: simulator.contexto, consigna: simulator.consigna, decision: answer.decision });
        if (!validGeneration(generation)) throw new Error('Generación incompatible');
      } catch {
        // The provider's error is not logged or returned: it can quote the answer or the credentials.
        await this.fail(claim, answer._id);
        throw new ServiceUnavailableException('No se pudo generar la retroalimentación. Tu respuesta quedó guardada; inténtalo más tarde.');
      }
      return this.view(await this.complete(claim, answer._id, generation));
    });
  }

  private async claim(respuestaSimuladorId: Types.ObjectId, existingId?: Types.ObjectId): Promise<Claim> {
    const at = new Date();
    if (!existingId) {
      try {
        const [created] = await this.feedback.create([{ respuestaSimuladorId, estado: 'procesando', generadoEn: at }]);
        return { _id: created._id, at, created: true };
      } catch (error) {
        if ((error as { code?: unknown }).code !== 11000) throw error;
        throw new ConflictException(busy);
      }
    }
    // Only a failed or abandoned generation can be taken again.
    const taken = await this.feedback.updateOne({ _id: existingId, $or: [{ estado: 'error' }, { estado: 'procesando', generadoEn: { $lt: new Date(at.getTime() - FEEDBACK_STALE_MS) } }] },
      { $set: { estado: 'procesando', generadoEn: at } }, { runValidators: true });
    if (!taken.modifiedCount) throw new ConflictException(busy);
    return { _id: existingId, at, created: false };
  }
  private owned(claim: Claim) {
    return { _id: claim._id, estado: 'procesando' as const, generadoEn: claim.at };
  }
  /**
   * Counted after claiming, so simultaneous requests see each other and can never exceed the limit (at worst, both
   * are refused and one has to retry).
   */
  private async enforceLimit(usuarioId: Types.ObjectId, simuladorId: Types.ObjectId, claim: Claim): Promise<void> {
    const answers = await this.responses.find({ usuarioId, simuladorId }).select({ _id: 1 }).lean();
    const used = await this.feedback.countDocuments({ respuestaSimuladorId: { $in: answers.map((a) => a._id) },
      $or: [{ estado: 'completada' }, { estado: 'procesando', generadoEn: { $gte: new Date(Date.now() - FEEDBACK_STALE_MS) } }] });
    if (used <= MAX_FEEDBACK_PER_CASE) return;
    await this.release(claim);
    throw new ForbiddenException('Límite de tres retroalimentaciones para este caso agotado.');
  }
  /** Gives back a claim that will not be used, leaving the record as it was. */
  private async release(claim: Claim): Promise<void> {
    if (claim.created) await this.feedback.deleteOne(this.owned(claim));
    else await this.feedback.updateOne(this.owned(claim), { $set: { estado: 'error' } }, { runValidators: true });
  }

  private async transaction<T>(action: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try { return await session.withTransaction(() => action(session)); }
    finally { await session.endSession(); }
  }
  private async fail(claim: Claim, answerId: Types.ObjectId): Promise<void> {
    await this.transaction(async (session) => {
      const marked = await this.feedback.updateOne(this.owned(claim), { $set: { estado: 'error' } }, { session, runValidators: true });
      if (marked.modifiedCount) await this.responses.updateOne({ _id: answerId }, { $set: { estadoIA: 'error_ia' } }, { session, runValidators: true });
    });
  }
  /** The analysis and the answer's state are stored together or not at all. */
  private async complete(claim: Claim, answerId: Types.ObjectId, generation: Generation): Promise<Feedback> {
    const result = { estado: 'completada' as const, analisis: generation.analisis, modelo: generation.modelo, generadoEn: new Date() };
    await this.transaction(async (session) => {
      const saved = await this.feedback.updateOne(this.owned(claim), { $set: result }, { session, runValidators: true });
      // Another request took over an abandoned claim: this late result is discarded.
      if (!saved.modifiedCount) throw new ConflictException(busy);
      await this.responses.updateOne({ _id: answerId }, { $set: { estadoIA: 'evaluada' } }, { session, runValidators: true });
    });
    return { respuestaSimuladorId: answerId, ...result };
  }
}
