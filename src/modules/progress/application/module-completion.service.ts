import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { LearningContentService } from '../../learning/application/learning-content.service';
import { moduleCompleted } from '../domain/lesson-progress';
import { CourseProgressStore } from '../infrastructure/course-progress.store';
import { LessonProgressStore } from '../infrastructure/lesson-progress.store';

/**
 * Which modules of a course a student completed, and which of those also passed, computed from stored progress
 * only. It never writes and does not depend on module access or assessments, so both can use it without a cycle.
 */
@Injectable()
export class ModuleCompletionService {
  constructor(private readonly content: LearningContentService, private readonly store: LessonProgressStore,
    private readonly summaries: CourseProgressStore) {}

  /** Completed and passed (70 % in any quiz attempt): what a student needs to advance. */
  async passedModules(usuarioId: string, cursoId: string): Promise<string[]> {
    const completed = await this.completedModules(usuarioId, cursoId);
    await this.summaries.assertStorage();
    const approved = await this.summaries.approvedModules(new Types.ObjectId(usuarioId), new Types.ObjectId(cursoId));
    return completed.filter((id) => approved.has(id));
  }

  async completedModules(usuarioId: string, cursoId: string): Promise<string[]> {
    const modules = (await this.content.courseModules(new Types.ObjectId(cursoId))).filter((m) => m.activo);
    await this.store.assertStorage(false);
    const lessons = await Promise.all(modules.map((m) => this.content.activeLessons(m._id)));
    const records = await this.store.find(new Types.ObjectId(usuarioId), lessons.flat().map((l) => l._id));
    const completed = new Set(records.filter((r) => r.estado === 'completada').map((r) => r.leccionId.toHexString()));
    return modules.filter((_, index) => moduleCompleted(lessons[index], completed)).map((m) => m._id.toHexString());
  }
}
