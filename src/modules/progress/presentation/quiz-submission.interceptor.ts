import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { concatMap, Observable } from 'rxjs';
import { AssessmentsController } from '../../assessments/presentation/assessments.controller';
import { AUTHENTICATED_USER, AuthenticatedRequest } from '../../auth/access-control';
import { QuizModuleProgress } from '../application/quiz-module-progress';

/**
 * Completes the quiz lesson as soon as an attempt is accepted, without touching the assessment code. It acts only
 * on quiz submissions, never changes their response and never fails them: if recording fails here, the next read
 * of the module list records it.
 */
@Injectable()
export class QuizSubmissionInterceptor implements NestInterceptor {
  private readonly logger = new Logger(QuizSubmissionInterceptor.name);
  constructor(private readonly progress: QuizModuleProgress) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getClass() !== AssessmentsController || context.getHandler() !== AssessmentsController.prototype.submit) return next.handle();
    const user = context.switchToHttp().getRequest<AuthenticatedRequest>()[AUTHENTICATED_USER];
    return next.handle().pipe(concatMap(async (attempt: { cursoId?: unknown; moduloId?: unknown }) => {
      // The final exam has no module and completes no lesson.
      if (user && typeof attempt?.moduloId === 'string' && typeof attempt.cursoId === 'string') {
        try { await this.progress.recordQuizLessons(user.id, attempt.cursoId); }
        catch { this.logger.warn('Lección del cuestionario pendiente de registrar.'); }
      }
      return attempt;
    }));
  }
}
