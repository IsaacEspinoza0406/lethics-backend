import { Types } from 'mongoose';

/** Contract of `progreso_curso`: a summary derived from the detailed records, never their replacement. */
export const COURSE_PROGRESS_STATES = ['en_curso', 'completado'] as const;
export type CourseProgressState = (typeof COURSE_PROGRESS_STATES)[number];
export const MODULE_PROGRESS_STATES = ['bloqueado', 'disponible', 'completado'] as const;
export type ModuleProgressState = (typeof MODULE_PROGRESS_STATES)[number];

/** Fixed by the course design: the global percentage is completed lessons out of these fifty. */
export const COURSE_MODULES = 5;
export const COURSE_LESSONS = 50;

export interface ModuleSummary { moduloId: Types.ObjectId; estado: ModuleProgressState; aprobado: boolean; simulador: boolean }
export interface CourseProgress {
  usuarioId: Types.ObjectId;
  cursoId: Types.ObjectId;
  modulos: ModuleSummary[];
  porcentajeGlobal: number;
  racha: { diasActuales: number; mejorRacha: number };
  estado: CourseProgressState;
  fechaFinalizacion: Date | null;
}

export function coursePercentage(completedLessons: number): number {
  return (Math.min(completedLessons, COURSE_LESSONS) * 100) / COURSE_LESSONS;
}
