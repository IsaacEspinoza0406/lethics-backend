import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CourseProgressStore } from './infrastructure/course-progress.store';
import { CourseProgressSchema, DailyActivitySchema } from './infrastructure/course-progress.schemas';
import { DailyActivityStore } from './infrastructure/daily-activity.store';
import { LessonProgressSchema } from './infrastructure/lesson-progress.schema';
import { LessonProgressStore } from './infrastructure/lesson-progress.store';

/** Persistence-only layer of progress, shared by the progress routes and the activities that complete lessons. */
@Module({
  imports: [MongooseModule.forFeature([{ name: 'ProgresoLeccion', schema: LessonProgressSchema }, { name: 'ActividadDiaria', schema: DailyActivitySchema }, { name: 'ProgresoCurso', schema: CourseProgressSchema }])],
  providers: [LessonProgressStore, DailyActivityStore, CourseProgressStore],
  exports: [LessonProgressStore, DailyActivityStore, CourseProgressStore],
})
export class ProgressDataModule {}
