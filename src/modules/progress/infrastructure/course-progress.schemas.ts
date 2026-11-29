import { Schema, SchemaDefinitionProperty, Types } from 'mongoose';
import { COURSE_PROGRESS_STATES, CourseProgress, MODULE_PROGRESS_STATES } from '../domain/course-progress';

export interface DailyActivity {
  usuarioId: Types.ObjectId;
  fechaLocal: string;
  zonaHoraria: string;
  leccionesCompletadas: number;
  ultimaActividad: Date;
}

// Same boundary assertion as the other schemas: Mongoose 8 declarations omit Int32/Double although they work.
const typed = (type: unknown, options: object) => ({ type, ...options }) as unknown as SchemaDefinitionProperty<number>;
const count = () => typed(Schema.Types.Int32, { required: true, min: 0 });
const options = (collection: string) => ({ collection, autoCreate: false as const, autoIndex: false as const, versionKey: false as const, strict: 'throw' as const });

export const DailyActivitySchema = new Schema<DailyActivity>({
  usuarioId: { type: Schema.Types.ObjectId, ref: 'Usuario', required: true },
  fechaLocal: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  zonaHoraria: { type: String, required: true },
  leccionesCompletadas: count(),
  ultimaActividad: { type: Date, required: true },
}, options('actividad_diaria'));
// Approved indexes. autoIndex stays disabled: they are installed explicitly, and writes are refused without them.
DailyActivitySchema.index({ usuarioId: 1, fechaLocal: 1 }, { name: 'usuarioId_1_fechaLocal_1', unique: true });

const moduleSummary = new Schema({
  moduloId: { type: Schema.Types.ObjectId, ref: 'Modulo', required: true },
  estado: { type: String, required: true, enum: [...MODULE_PROGRESS_STATES] },
  aprobado: { type: Boolean, required: true },
  simulador: { type: Boolean, required: true },
}, { _id: false, strict: 'throw' });

export const CourseProgressSchema = new Schema<CourseProgress>({
  usuarioId: { type: Schema.Types.ObjectId, ref: 'Usuario', required: true },
  cursoId: { type: Schema.Types.ObjectId, ref: 'Curso', required: true },
  modulos: [moduleSummary],
  porcentajeGlobal: typed(Schema.Types.Double, { required: true, min: 0, max: 100 }),
  racha: { diasActuales: count(), mejorRacha: count() },
  estado: { type: String, required: true, enum: [...COURSE_PROGRESS_STATES] },
  fechaFinalizacion: { type: Date },
}, options('progreso_curso'));
CourseProgressSchema.index({ usuarioId: 1, cursoId: 1 }, { name: 'usuarioId_1_cursoId_1', unique: true });
