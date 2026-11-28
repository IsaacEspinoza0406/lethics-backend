import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { ACTIVITY_TIME_ZONE, localDate } from '../domain/streak';
import { DailyActivity } from './course-progress.schemas';
import { hasUniqueIndex } from './lesson-progress-indexes';

/** Persistence of `actividad_diaria`: one record per student and local day. */
@Injectable()
export class DailyActivityStore {
  constructor(@InjectConnection() private readonly connection: Connection,
    @InjectModel('ActividadDiaria') private readonly records: Model<DailyActivity>) {}

  async assertStorage(write: boolean): Promise<void> {
    if (this.connection.readyState !== 1 || !this.connection.db) throw new Error('Sin conexión');
    const names = await this.connection.db.listCollections({ name: 'actividad_diaria' }, { nameOnly: true }).toArray();
    if (names.length !== 1 || (write && !(await hasUniqueIndex(this.connection.db, 'actividad_diaria', ['usuarioId', 'fechaLocal'])))) throw new Error('Almacenamiento sin preparar');
  }
  /** Counts one completed lesson in the day of `instant`. It belongs to the transaction that completed it. */
  async record(usuarioId: Types.ObjectId, instant: Date, session: ClientSession): Promise<void> {
    await this.records.updateOne({ usuarioId, fechaLocal: localDate(instant) },
      { $inc: { leccionesCompletadas: 1 }, $set: { ultimaActividad: instant }, $setOnInsert: { zonaHoraria: ACTIVITY_TIME_ZONE } },
      { upsert: true, runValidators: true, session });
  }
  /** Local dates on which the student completed at least one lesson. */
  async days(usuarioId: Types.ObjectId): Promise<string[]> {
    const found = await this.records.find({ usuarioId, leccionesCompletadas: { $gt: 0 } }, { fechaLocal: 1, _id: 0 }).lean();
    return found.map((record) => {
      if (typeof record.fechaLocal !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.fechaLocal)) throw new Error('Actividad incompatible');
      return record.fechaLocal;
    });
  }
}
