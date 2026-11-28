import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { AssessmentContext, FinalExamContext } from '../../assessments/application/assessment-context';
import { AssessmentProgressPort } from '../../assessments/application/project-assessment-context';
import { LearningContentService } from '../../learning/application/learning-content.service';
import { unlockedModules } from '../../learning/domain/learning';
import { activityLesson } from '../domain/lesson-progress';
import { ModuleCompletionService } from './module-completion.service';

const objectId = (value: string): Types.ObjectId => {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw new Error('Contexto incompatible');
  return new Types.ObjectId(value);
};

/**
 * Answers the assessment module's questions about progress. Strictly read-only: it runs inside the assessment
 * transaction. It cannot ask the assessment module for results (that would be a cycle), so it relies on stored
 * progress. `false` means "not available for this student"; a dependency or content failure throws.
 */
@Injectable()
export class StoredAssessmentProgress extends AssessmentProgressPort {
  constructor(private readonly content: LearningContentService, private readonly completion: ModuleCompletionService) { super(); }

  /** A quiz is available as soon as its module is open for the student; retries are not limited. */
  async isQuizAvailable(context: Readonly<AssessmentContext>): Promise<boolean> {
    const cursoId = objectId(context.cursoId);
    const module = await this.content.module(objectId(context.moduloId));
    if (!module?.activo || !module.cursoId.equals(cursoId) || !(await this.content.publishedCourse(cursoId))) return false;
    // Reading every module first also rejects an ambiguous sequence (repeated `orden`).
    const modules = await this.content.courseModules(cursoId);
    // As for the module content, the first module needs no progress.
    if (module.orden !== 1) {
      const passed = new Set(await this.completion.passedModules(context.usuarioId, context.cursoId));
      if (!unlockedModules(modules, passed).has(module._id.toHexString())) return false;
    }
    // Without exactly one quiz lesson an attempt could not complete it correctly.
    if (!activityLesson(await this.content.activeLessons(module._id), 'cuestionario')) throw new Error('Lección del cuestionario mal configurada');
    return true;
  }

  /** Distinct modules both completed and passed, for the final exam. A partial list means requirements are missing. */
  async completedModules(context: Readonly<FinalExamContext>): Promise<{ cursoId: string; modulosCompletados: readonly string[] }> {
    const published = await this.content.publishedCourse(objectId(context.cursoId));
    return { cursoId: context.cursoId, modulosCompletados: published ? await this.completion.passedModules(context.usuarioId, context.cursoId) : [] };
  }
}
