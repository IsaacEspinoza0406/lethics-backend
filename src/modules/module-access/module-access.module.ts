import { Module } from '@nestjs/common';
import { LearningContentModule } from '../learning/learning-content.module';
import { ModuleAccessService } from './application/module-access.service';
import { ModuleProgressPort } from './application/module-progress';
import { QuizModuleProgress } from '../progress/application/quiz-module-progress';
import { QuizProgressModule } from '../progress/quiz-progress.module';

/**
 * Sequential-access rule shared by the content modules. Completion comes from stored progress plus quiz results.
 */
@Module({
  imports: [LearningContentModule, QuizProgressModule],
  providers: [ModuleAccessService, { provide: ModuleProgressPort, useExisting: QuizModuleProgress }],
  exports: [ModuleAccessService],
})
export class ModuleAccessModule {}
