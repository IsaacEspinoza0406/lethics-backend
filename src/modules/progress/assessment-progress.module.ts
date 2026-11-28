import { Module } from '@nestjs/common';
import { LearningContentModule } from '../learning/learning-content.module';
import { StoredAssessmentProgress } from './application/stored-assessment-progress';
import { ModuleCompletionModule } from './module-completion.module';

/** Progress adapter used by AssessmentsModule. It must never import AssessmentsModule or module access. */
@Module({
  imports: [LearningContentModule, ModuleCompletionModule],
  providers: [StoredAssessmentProgress],
  exports: [StoredAssessmentProgress],
})
export class AssessmentProgressModule {}
