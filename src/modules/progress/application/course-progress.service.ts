import { BadRequestException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import { AssessmentResultsPort } from '../../assessments/application/assessment-context';
import { LearningContentService } from '../../learning/application/learning-content.service';
import { unlockedModules } from '../../learning/domain/learning';
import { COURSE_LESSONS, COURSE_MODULES, coursePercentage, ModuleProgressState } from '../domain/course-progress';
import { activityLesson, moduleCompleted } from '../domain/lesson-progress';
import { ACTIVITY_TIME_ZONE, localDate, streak } from '../domain/streak';
import { CourseProgressStore } from '../infrastructure/course-progress.store';
import { DailyActivityStore } from '../infrastructure/daily-activity.store';
import { LessonProgressStore } from '../infrastructure/lesson-progress.store';
import { QuizModuleProgress } from './quiz-module-progress';

/**
 * Course progress of the authenticated student, always computed from the detailed records (lessons, quiz results,
 * final exam and daily activity) and stored as the summary. Completing, approving and unlocking stay distinct.
 */
@Injectable()
export class CourseProgressService {
  constructor(private readonly content: LearningContentService, private readonly lessonStore: LessonProgressStore,
    private readonly activity: DailyActivityStore, private readonly summaries: CourseProgressStore,
    private readonly quizzes: QuizModuleProgress, private readonly results: AssessmentResultsPort) {}

  private async controlled<T>(action: () => Promise<T>): Promise<T> {
    try { return await action(); }
    catch (error) { if (error instanceof HttpException) throw error; throw new ServiceUnavailableException('Progreso no disponible.'); }
  }
  private id(value: string): Types.ObjectId {
    if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw new BadRequestException('Identificador inválido.');
    return new Types.ObjectId(value);
  }

  async course(userId: string, courseId: string) {
    return this.controlled(async () => {
      const usuarioId = this.id(userId), cursoId = this.id(courseId), curso = cursoId.toHexString();
      if (!(await this.content.publishedCourse(cursoId))) throw new NotFoundException('Curso no disponible.');
      const quizResults = await this.quizzes.recordQuizLessons(userId, curso);
      await this.lessonStore.assertStorage(false);
      await this.activity.assertStorage(false);
      await this.summaries.assertStorage();

      const modules = await this.content.courseModules(cursoId);
      const active = modules.filter((m) => m.activo);
      const lessons = await Promise.all(active.map((m) => this.content.activeLessons(m._id)));
      const records = await this.lessonStore.find(usuarioId, lessons.flat().map((l) => l._id));
      const completed = new Set(records.filter((r) => r.estado === 'completada').map((r) => r.leccionId.toHexString()));
      const done = new Set(active.filter((_, i) => moduleCompleted(lessons[i], completed)).map((m) => m._id.toHexString()));
      // Advancing needs the module completed and passed; "completado" alone still describes the lessons.
      const approved = new Set([...quizResults.filter((r) => r.aprobado).map((r) => r.moduloId), ...await this.summaries.approvedModules(usuarioId, cursoId)]);
      const passed = new Set([...done].filter((id) => approved.has(id)));
      const open = unlockedModules(modules, passed);

      const items = active.map((m, i) => {
        const id = m._id.toHexString(), simulator = activityLesson(lessons[i], 'simulador');
        const estado: ModuleProgressState = done.has(id) ? 'completado' : open.has(id) ? 'disponible' : 'bloqueado';
        return { moduloId: m._id, orden: m.orden, estado, aprobado: approved.has(id),
          simulador: !!simulator && completed.has(simulator._id.toHexString()), leccionesCompletadas: lessons[i].filter((l) => completed.has(l._id.toHexString())).length };
      });
      const leccionesCompletadas = items.reduce((total, item) => total + item.leccionesCompletadas, 0);
      const racha = streak(await this.activity.days(usuarioId), localDate(new Date()));

      // The course is completed with its five modules completed and passed, and the final exam passed; it never reverts.
      const previous = await this.summaries.find(usuarioId, cursoId);
      const finished = previous?.estado !== 'completado' && passed.size === COURSE_MODULES && await this.results.hasPassedFinalExam(userId, curso);
      const stored = await this.summaries.save(usuarioId, cursoId, {
        modulos: items.map(({ moduloId, estado, aprobado, simulador }) => ({ moduloId, estado, aprobado, simulador })),
        porcentajeGlobal: coursePercentage(leccionesCompletadas), racha,
      }, finished);

      return { cursoId: curso, estado: stored.estado, fechaFinalizacion: stored.fechaFinalizacion?.toISOString() ?? null,
        porcentajeGlobal: coursePercentage(leccionesCompletadas), leccionesCompletadas, totalLecciones: COURSE_LESSONS,
        modulos: items.map((item) => ({ ...item, moduloId: item.moduloId.toHexString() })),
        racha: { ...racha, zonaHoraria: ACTIVITY_TIME_ZONE } };
    });
  }
}
