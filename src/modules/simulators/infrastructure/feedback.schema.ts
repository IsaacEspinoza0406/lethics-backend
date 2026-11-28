import { Schema } from 'mongoose';
import { FEEDBACK_STATES, Feedback, MAX_ANALYSIS_LENGTH } from '../domain/feedback';

export const FeedbackSchema = new Schema<Feedback>({
  respuestaSimuladorId: { type: Schema.Types.ObjectId, ref: 'RespuestaSimulador', required: true },
  analisis: { type: String, maxlength: MAX_ANALYSIS_LENGTH },
  estado: { type: String, required: true, enum: [...FEEDBACK_STATES] },
  modelo: { type: String, maxlength: 100 },
  generadoEn: { type: Date, required: true },
}, { collection: 'retroalimentaciones_ia', autoCreate: false, autoIndex: false, versionKey: false, strict: 'throw' });
// Approved index. autoIndex stays disabled: it is installed explicitly, and nothing is generated without it.
FeedbackSchema.index({ respuestaSimuladorId: 1 }, { name: 'respuestaSimuladorId_1', unique: true });
