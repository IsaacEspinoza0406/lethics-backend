import { Module } from '@nestjs/common';
import { LearningContentModule } from '../learning/learning-content.module';
import { ModuleCompletionService } from './application/module-completion.service';
import { ProgressDataModule } from './progress-data.module';

/** Read-only completion rule over stored progress. It must never import module access or assessments. */
@Module({
  imports: [LearningContentModule, ProgressDataModule],
  providers: [ModuleCompletionService],
  exports: [ModuleCompletionService],
})
export class ModuleCompletionModule {}
