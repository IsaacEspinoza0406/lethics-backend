import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { LearningContentService } from '../../learning/application/learning-content.service';
import { moduleCompleted } from '../domain/lesson-progress';
import { LessonProgressStore } from '../infrastructure/lesson-progress.store';

/**
 * Which modules of a course a student completed, computed from stored lesson progress only. It never writes and
 * does not depend on module access or assessments, so both can use it without creating a module cycle.
 */
@Injectable()
export class ModuleCompletionService {
  constructor(private readonly content: LearningContentService, private readonly store: LessonProgressStore) {}

  async completedModules(usuarioId: string, cursoId: string): Promise<string[]> {
    const modules = (await this.content.courseModules(new Types.ObjectId(cursoId))).filter((m) => m.activo);
    await this.store.assertStorage(false);
    const lessons = await Promise.all(modules.map((m) => this.content.activeLessons(m._id)));
    const records = await this.store.find(new Types.ObjectId(usuarioId), lessons.flat().map((l) => l._id));
    const completed = new Set(records.filter((r) => r.estado === 'completada').map((r) => r.leccionId.toHexString()));
    return modules.filter((_, index) => moduleCompleted(lessons[index], completed)).map((m) => m._id.toHexString());
  }
}
