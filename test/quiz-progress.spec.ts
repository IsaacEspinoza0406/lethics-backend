import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Types } from 'mongoose';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AssessmentsController } from '../src/modules/assessments/presentation/assessments.controller';
import { AUTHENTICATED_USER } from '../src/modules/auth/access-control';
import { LessonBlock } from '../src/modules/learning/domain/learning';
import { ModuleCompletionService } from '../src/modules/progress/application/module-completion.service';
import { QuizModuleProgress } from '../src/modules/progress/application/quiz-module-progress';
import { StoredAssessmentProgress } from '../src/modules/progress/application/stored-assessment-progress';
import { coursePercentage } from '../src/modules/progress/domain/course-progress';
import { moduleCompleted } from '../src/modules/progress/domain/lesson-progress';
import { localDate, streak } from '../src/modules/progress/domain/streak';
import { QuizSubmissionInterceptor } from '../src/modules/progress/presentation/quiz-submission.interceptor';
import { courseFixture, lessonFixture, moduleFixture } from './learning-fixtures';

const activity = (recurso: 'simulador' | 'cuestionario'): LessonBlock[] => [{ tipo: 'recurso', recurso }];
const tenLessons = (moduloId: Types.ObjectId) => Array.from({ length: 10 }, (_, i) =>
  lessonFixture(moduloId, i + 1, i === 8 ? { secciones: activity('simulador') } : i === 9 ? { secciones: activity('cuestionario') } : {}));

describe('Regla de módulo completado', () => {
  const lessons = tenLessons(new Types.ObjectId());
  const all = new Set(lessons.map((l) => l._id.toHexString()));
  it('exige las diez lecciones completadas', () => {
    expect(moduleCompleted(lessons, all)).toBe(true);
    for (const missing of lessons) expect(moduleCompleted(lessons, new Set([...all].filter((id) => id !== missing._id.toHexString())))).toBe(false);
  });
  it.each([
    ['nueve lecciones', lessons.slice(0, 9)],
    ['ninguna lección', []],
    ['sin cuestionario', lessons.map((l, i) => (i === 9 ? { ...l, secciones: lessons[0].secciones } : l))],
    ['sin simulador', lessons.map((l, i) => (i === 8 ? { ...l, secciones: lessons[0].secciones } : l))],
    ['dos cuestionarios', lessons.map((l, i) => (i === 0 ? { ...l, secciones: activity('cuestionario') } : l))],
  ])('un módulo con %s nunca cuenta como completado', (_name, list) => expect(moduleCompleted(list, all)).toBe(false));
});

describe('Racha y porcentaje', () => {
  it('el día se cuenta en hora del centro de México', () => {
    expect(localDate(new Date('2026-12-01T05:59:00Z'))).toBe('2026-11-30');
    expect(localDate(new Date('2026-12-01T06:00:00Z'))).toBe('2026-12-01');
  });
  it.each([
    ['sin actividad', [], 0, 0],
    ['solo hoy', ['2026-12-01'], 1, 1],
    ['hasta ayer sigue viva', ['2026-11-29', '2026-11-30'], 2, 2],
    ['hasta anteayer se perdió', ['2026-11-28', '2026-11-29'], 0, 2],
    ['un hueco reinicia y conserva la mejor', ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-30', '2026-12-01'], 2, 3],
    ['cruza el cambio de año y no repite días', ['2025-12-31', '2026-01-01', '2026-01-01'], 0, 2],
  ])('%s', (_name, days, diasActuales, mejorRacha) => expect(streak(days, '2026-12-01')).toEqual({ diasActuales, mejorRacha }));
  it('el porcentaje es sobre 50 lecciones y nunca pasa de 100', () => {
    expect([0, 1, 10, 50, 60].map(coursePercentage)).toEqual([0, 2, 20, 100, 100]);
  });
});

describe('QuizModuleProgress', () => {
  const course = courseFixture(), modules = [1, 2].map((orden) => moduleFixture(course._id, orden)), user = new Types.ObjectId().toHexString();
  const lessons = tenLessons(modules[0]._id);
  const results = { quizResults: jest.fn() }, content = { courseModules: jest.fn(), activeLessons: jest.fn() };
  const store = { assertStorage: jest.fn(), assertCompletionStorage: jest.fn(), find: jest.fn(), markCompleted: jest.fn() }, completion = { passedModules: jest.fn() };
  const summaries = { assertStorage: jest.fn(), approvedModules: jest.fn(), recordApprovals: jest.fn() };
  const service = () => new QuizModuleProgress(results as never, content as never, store as never, completion as never, summaries as never);

  beforeEach(() => {
    jest.resetAllMocks();
    content.courseModules.mockResolvedValue(modules); content.activeLessons.mockResolvedValue(lessons);
    store.find.mockResolvedValue([]); completion.passedModules.mockResolvedValue([]); summaries.approvedModules.mockResolvedValue(new Set());
    results.quizResults.mockResolvedValue([{ moduloId: modules[0]._id.toHexString(), aprobado: false }]);
  });

  it('un intento reprobado completa la lección del cuestionario, y solo esa', async () => {
    await service().completedModules(user, course._id.toHexString());
    expect(store.markCompleted.mock.calls).toEqual([[{ usuarioId: new Types.ObjectId(user), leccionId: lessons[9]._id }, 0]]);
  });
  it('registra la aprobación una sola vez, aunque la lección ya estuviera completada', async () => {
    store.find.mockResolvedValue([{ leccionId: lessons[9]._id, estado: 'completada' }]);
    results.quizResults.mockResolvedValue([{ moduloId: modules[0]._id.toHexString(), aprobado: true }]);
    await service().recordQuizLessons(user, course._id.toHexString());
    expect(summaries.recordApprovals.mock.calls).toEqual([[new Types.ObjectId(user), course._id, [modules[0]._id]]]);
    summaries.approvedModules.mockResolvedValue(new Set([modules[0]._id.toHexString()]));
    await service().recordQuizLessons(user, course._id.toHexString());
    expect(summaries.recordApprovals).toHaveBeenCalledTimes(1); expect(store.markCompleted).not.toHaveBeenCalled();
  });
  it('reprobar no registra aprobación', async () => {
    await service().recordQuizLessons(user, course._id.toHexString());
    expect(summaries.recordApprovals).not.toHaveBeenCalled();
  });
  it('no reescribe una lección ya completada ni escribe sin intentos', async () => {
    store.find.mockResolvedValue([{ leccionId: lessons[9]._id, estado: 'completada' }]);
    await service().recordQuizLessons(user, course._id.toHexString());
    results.quizResults.mockResolvedValue([]);
    await service().recordQuizLessons(user, course._id.toHexString());
    expect(store.markCompleted).not.toHaveBeenCalled(); expect(store.assertCompletionStorage).not.toHaveBeenCalled();
  });
  it('ignora módulos ajenos al curso o inactivos', async () => {
    content.courseModules.mockResolvedValue([{ ...modules[0], activo: false }]);
    results.quizResults.mockResolvedValue([{ moduloId: modules[0]._id.toHexString(), aprobado: true }, { moduloId: new Types.ObjectId().toHexString(), aprobado: true }]);
    await service().recordQuizLessons(user, course._id.toHexString());
    expect(store.markCompleted).not.toHaveBeenCalled();
  });
  it.each([
    ['la consulta de resultados falla', () => results.quizResults.mockRejectedValue(new Error('sin base'))],
    ['el contrato llega incompatible', () => results.quizResults.mockResolvedValue([{ moduloId: 'x' }])],
    ['no hay almacenamiento', () => store.assertStorage.mockRejectedValue(new Error('sin índice'))],
  ])('si %s, falla sin informar progreso', async (_name, arrange) => {
    arrange();
    await expect(service().completedModules(user, course._id.toHexString())).rejects.toThrow();
    expect(completion.passedModules).not.toHaveBeenCalled();
  });
});

describe('Módulos aprobados', () => {
  it('solo cuentan los completados que además están aprobados', async () => {
    const [one, two, three] = ['a', 'b', 'c'].map((letter) => letter.repeat(24));
    const summaries = { assertStorage: jest.fn(), approvedModules: jest.fn(async () => new Set([two, three])) };
    const rule = new ModuleCompletionService({} as never, {} as never, summaries as never);
    jest.spyOn(rule, 'completedModules').mockResolvedValue([one, two]);
    await expect(rule.passedModules(one, two)).resolves.toEqual([two]);
  });
});

describe('StoredAssessmentProgress', () => {
  const course = courseFixture(), modules = [1, 2].map((orden) => moduleFixture(course._id, orden)), usuarioId = new Types.ObjectId().toHexString();
  const content = { module: jest.fn(), publishedCourse: jest.fn(), courseModules: jest.fn(), activeLessons: jest.fn() };
  const completion = { passedModules: jest.fn() };
  const adapter = new StoredAssessmentProgress(content as never, completion as never);
  const context = (index = 0) => ({ usuarioId, evaluacionId: new Types.ObjectId().toHexString(), cursoId: course._id.toHexString(), moduloId: modules[index]._id.toHexString(), version: 1 });
  beforeEach(() => {
    jest.resetAllMocks();
    content.module.mockImplementation(async (id: Types.ObjectId) => modules.find((m) => m._id.equals(id)) ?? null);
    content.publishedCourse.mockResolvedValue(course); content.courseModules.mockResolvedValue(modules);
    content.activeLessons.mockImplementation(async (id: Types.ObjectId) => tenLessons(id));
    completion.passedModules.mockResolvedValue([]);
  });

  it('abre el primer cuestionario sin consultar progreso y el segundo solo con el módulo 1 completado', async () => {
    await expect(adapter.isQuizAvailable(context(0))).resolves.toBe(true);
    expect(completion.passedModules).not.toHaveBeenCalled();
    await expect(adapter.isQuizAvailable(context(1))).resolves.toBe(false);
    completion.passedModules.mockResolvedValue([modules[0]._id.toHexString()]);
    await expect(adapter.isQuizAvailable(context(1))).resolves.toBe(true);
  });
  it.each([
    ['módulo inexistente', () => content.module.mockResolvedValue(null)],
    ['módulo inactivo', () => content.module.mockResolvedValue({ ...modules[0], activo: false })],
    ['módulo de otro curso', () => content.module.mockResolvedValue({ ...modules[0], cursoId: new Types.ObjectId() })],
    ['curso sin publicar', () => content.publishedCourse.mockResolvedValue(null)],
  ])('%s: no disponible', async (_name, arrange) => {
    arrange();
    await expect(adapter.isQuizAvailable(context())).resolves.toBe(false);
  });
  it('un fallo de lectura o una configuración inválida lanza error, nunca un resultado', async () => {
    content.activeLessons.mockResolvedValue([]);
    await expect(adapter.isQuizAvailable(context())).rejects.toThrow();
    completion.passedModules.mockRejectedValue(new Error('sin base'));
    await expect(adapter.isQuizAvailable(context(1))).rejects.toThrow();
    await expect(adapter.completedModules({ ...context(), moduloId: null })).rejects.toThrow();
    await expect(adapter.isQuizAvailable({ ...context(), moduloId: 'x' })).rejects.toThrow();
  });
  it('un curso sin publicar no acredita módulos', async () => {
    content.publishedCourse.mockResolvedValue(null);
    await expect(adapter.completedModules({ ...context(), moduloId: null })).resolves.toEqual({ cursoId: course._id.toHexString(), modulosCompletados: [] });
    expect(completion.passedModules).not.toHaveBeenCalled();
  });
});

describe('QuizSubmissionInterceptor', () => {
  const progress = { recordQuizLessons: jest.fn() };
  const interceptor = new QuizSubmissionInterceptor(progress as unknown as QuizModuleProgress);
  const user = { id: new Types.ObjectId().toHexString(), rol: 'estudiante' };
  const attempt = { cursoId: 'c', moduloId: 'm', porcentaje: 10 };
  const context = (handler: unknown = AssessmentsController.prototype.submit, type: unknown = AssessmentsController) => ({
    getClass: () => type, getHandler: () => handler, switchToHttp: () => ({ getRequest: () => ({ [AUTHENTICATED_USER]: user }) }),
  }) as unknown as ExecutionContext;
  const run = (ctx: ExecutionContext, value: unknown = attempt) => lastValueFrom(interceptor.intercept(ctx, { handle: () => of(value) } as CallHandler));
  beforeEach(() => jest.resetAllMocks());

  it('registra tras un envío de cuestionario y devuelve la misma respuesta', async () => {
    await expect(run(context())).resolves.toBe(attempt);
    expect(progress.recordQuizLessons).toHaveBeenCalledWith(user.id, 'c');
  });
  it('un fallo al registrar no convierte el envío en error', async () => {
    progress.recordQuizLessons.mockRejectedValue(new Error('sin base'));
    await expect(run(context())).resolves.toBe(attempt);
  });
  it('no actúa en otras rutas, en el examen final ni en envíos fallidos', async () => {
    await run(context(AssessmentsController.prototype.get));
    await run(context(AssessmentsController.prototype.submit, class Otra {}));
    await run(context(), { cursoId: 'c', moduloId: null });
    await expect(lastValueFrom(interceptor.intercept(context(), { handle: () => throwError(() => new Error('rechazado')) } as CallHandler))).rejects.toThrow('rechazado');
    expect(progress.recordQuizLessons).not.toHaveBeenCalled();
  });
});
