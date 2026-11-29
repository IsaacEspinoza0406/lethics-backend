import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AccessControlModule } from '../auth/access-control.module';
import { LearningContentModule } from '../learning/learning-content.module';
import { ModuleAccessModule } from '../module-access/module-access.module';
import { ProgressDataModule } from '../progress/progress-data.module';
import { FeedbackAttempts } from './application/feedback-attempts';
import { FeedbackGenerator } from './application/feedback-generator';
import { FeedbackService } from './application/feedback.service';
import { SimulatorsService } from './application/simulators.service';
import { FeedbackSchema } from './infrastructure/feedback.schema';
import { GeminiFeedbackGenerator } from './infrastructure/gemini-feedback.generator';
import { SimulatorResponseSchema, SimulatorSchema } from './infrastructure/simulator.schemas';
import { FeedbackController } from './presentation/feedback.controller';
import { SimulatorsController } from './presentation/simulators.controller';

/** Ethics simulators, the students' answers and their AI feedback (Gemini, disabled unless configured). */
@Module({
  imports: [AccessControlModule, LearningContentModule, ModuleAccessModule, ProgressDataModule,
    MongooseModule.forFeature([{ name: 'Simulador', schema: SimulatorSchema }, { name: 'RespuestaSimulador', schema: SimulatorResponseSchema },
      { name: 'RetroalimentacionIA', schema: FeedbackSchema }])],
  controllers: [SimulatorsController, FeedbackController],
  providers: [SimulatorsService, FeedbackService, FeedbackAttempts,
    { provide: FeedbackGenerator, useClass: GeminiFeedbackGenerator }],
})
export class SimulatorsModule {}
