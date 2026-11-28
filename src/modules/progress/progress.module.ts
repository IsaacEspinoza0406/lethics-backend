import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AccessControlModule } from '../auth/access-control.module';
import { LearningContentModule } from '../learning/learning-content.module';
import { ModuleAccessModule } from '../module-access/module-access.module';
import { LessonProgressService } from './application/lesson-progress.service';
import { ProgressController } from './presentation/progress.controller';
import { ProgressDataModule } from './progress-data.module';
import { QuizSubmissionInterceptor } from './presentation/quiz-submission.interceptor';
import { QuizProgressModule } from './quiz-progress.module';

/** Student progress routes. Module gating comes from ModuleAccessModule, like the content modules. */
@Module({
  imports: [AccessControlModule, LearningContentModule, ModuleAccessModule, ProgressDataModule, QuizProgressModule],
  controllers: [ProgressController],
  providers: [LessonProgressService, { provide: APP_INTERCEPTOR, useClass: QuizSubmissionInterceptor }],
})
export class ProgressModule {}
