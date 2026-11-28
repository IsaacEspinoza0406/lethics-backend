import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { AssessmentResultsPort, QuizResult } from '../../assessments/application/assessment-context';
import { LearningContentService } from '../../learning/application/learning-content.service';
import { Lesson, Stored } from '../../learning/domain/learning';
import { ModuleProgressPort } from '../../module-access/application/module-progress';
import { activityLesson } from '../domain/lesson-progress';
import { CourseProgressStore } from '../infrastructure/course-progress.store';
import { LessonProgressStore } from '../infrastructure/lesson-progress.store';
import { ModuleCompletionService } from './module-completion.service';

const validResult = (value: unknown): value is QuizResult => {
  const result = value as QuizResult;
  return !!result && typeof result.moduloId === 'string' && /^[a-f\d]{24}$/.test(result.moduloId) && typeof result.aprobado === 'boolean';
};

/**
 * Progress seen by module access. The quiz lesson is completed by any valid attempt, passed or not; advancing also
 * requires the module to be passed. Attempts belong to the assessment module and are only read through its results
 * port. Any failure propagates: it is never turned into "no attempts".
 */
@Injectable()
export class QuizModuleProgress extends ModuleProgressPort {
  constructor(private readonly results: AssessmentResultsPort, private readonly content: LearningContentService,
    private readonly store: LessonProgressStore, private readonly completion: ModuleCompletionService,
    private readonly summaries: CourseProgressStore) { super(); }

  /** Stores, for every module with a valid attempt, its quiz lesson and whether it was passed. Safe to repeat. */
  async recordQuizLessons(usuarioId: string, cursoId: string): Promise<QuizResult[]> {
    const reported = await this.results.quizResults(usuarioId, cursoId);
    if (!Array.isArray(reported) || !reported.every(validResult)) throw new Error('Contrato de resultados incompatible');
    if (!reported.length) return reported;
    const attempted = new Set(reported.map((r) => r.moduloId));
    const modules = (await this.content.courseModules(new Types.ObjectId(cursoId))).filter((m) => m.activo && attempted.has(m._id.toHexString()));
    await this.recordApprovals(new Types.ObjectId(usuarioId), new Types.ObjectId(cursoId), modules.filter((m) => reported.some((r) => r.aprobado && r.moduloId === m._id.toHexString())).map((m) => m._id));
    const lessons: Stored<Lesson>[] = [];
    for (const module of modules) {
      const lesson = activityLesson(await this.content.activeLessons(module._id), 'cuestionario');
      if (lesson) lessons.push(lesson);
    }
    const student = new Types.ObjectId(usuarioId);
    await this.store.assertStorage(false);
    const found = await this.store.find(student, lessons.map((l) => l._id));
    const done = new Set(found.filter((r) => r.estado === 'completada').map((r) => r.leccionId.toHexString()));
    const pending = lessons.filter((l) => !done.has(l._id.toHexString()));
    if (!pending.length) return reported;
    await this.store.assertCompletionStorage();
    for (const lesson of pending) await this.store.markCompleted({ usuarioId: student, leccionId: lesson._id }, lesson.secciones.length - 1);
    return reported;
  }

  private async recordApprovals(usuarioId: Types.ObjectId, cursoId: Types.ObjectId, passed: Types.ObjectId[]): Promise<void> {
    if (!passed.length) return;
    await this.summaries.assertStorage();
    const known = await this.summaries.approvedModules(usuarioId, cursoId);
    const pending = passed.filter((id) => !known.has(id.toHexString()));
    if (pending.length) await this.summaries.recordApprovals(usuarioId, cursoId, pending);
  }

  /**
   * The modules that open the next one: completed and passed. Pending quiz data is recorded first, so unlocking
   * does not depend on the submission hook having run.
   */
  async completedModules(usuarioId: string, cursoId: string): Promise<readonly string[]> {
    await this.recordQuizLessons(usuarioId, cursoId);
    return this.completion.passedModules(usuarioId, cursoId);
  }
}
