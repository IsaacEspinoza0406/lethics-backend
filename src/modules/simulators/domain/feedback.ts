import { Types } from 'mongoose';
import { Stored } from '../../learning/domain/learning';

/** Contract of `retroalimentaciones_ia`: one qualitative analysis per student answer, never a grade. */
export const FEEDBACK_STATES = ['procesando', 'completada', 'error'] as const;
/** Analyses a student can obtain for one case. Failed generations do not count. */
export const MAX_FEEDBACK_PER_CASE = 3;
export const MAX_ANALYSIS_LENGTH = 8000;
/** A generation older than this was abandoned (crash, restart) and can be requested again. */
export const FEEDBACK_STALE_MS = 2 * 60 * 1000;

export interface Feedback {
  respuestaSimuladorId: Types.ObjectId;
  analisis?: string;
  estado: (typeof FEEDBACK_STATES)[number];
  modelo?: string;
  /** Start of the generation while `procesando`; its end once `completada`. */
  generadoEn: Date;
}
export interface Generation {
  analisis: string;
  modelo: string;
}

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && /\S/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function validGeneration(value: unknown): value is Generation {
  return isRecord(value) && isText(value.analisis, MAX_ANALYSIS_LENGTH) && isText(value.modelo, 100);
}
export function validFeedback(value: unknown): value is Stored<Feedback> {
  return isRecord(value) && value._id instanceof Types.ObjectId && value.respuestaSimuladorId instanceof Types.ObjectId &&
    FEEDBACK_STATES.includes(value.estado as never) && value.generadoEn instanceof Date && Number.isFinite(value.generadoEn.getTime()) &&
    (value.estado !== 'completada' || validGeneration(value));
}
