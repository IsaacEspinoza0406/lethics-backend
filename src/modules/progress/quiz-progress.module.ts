import { Module } from '@nestjs/common';
import { AssessmentsModule } from '../assessments/assessments.module';
import { LearningContentModule } from '../learning/learning-content.module';
import { QuizModuleProgress } from './application/quiz-module-progress';
import { ModuleCompletionModule } from './module-completion.module';
import { ProgressDataModule } from './progress-data.module';

/**
 * Progress that consumes quiz results from the assessment module. AssessmentsModule must not import this module
 * (that would be a cycle): its adapter may only use ModuleCompletionModule.
 */
@Module({
  imports: [AssessmentsModule, LearningContentModule, ProgressDataModule, ModuleCompletionModule],
  providers: [QuizModuleProgress],
  exports: [QuizModuleProgress],
})
export class QuizProgressModule {}
