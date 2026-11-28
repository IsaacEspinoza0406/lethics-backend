import { Global, INestApplication, Logger, Module, ServiceUnavailableException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { configureApp } from '../src/configure-app';
import { AccessTokenService } from '../src/infrastructure/security/access-token.service';
import { AssessmentContextPort } from '../src/modules/assessments/application/assessment-context';
import { AssessmentsService } from '../src/modules/assessments/application/assessments.service';
import { LearningModule } from '../src/modules/learning/learning.module';
import { LessonBlock } from '../src/modules/learning/domain/learning';
import { ProgressModule } from '../src/modules/progress/progress.module';
import { SimulatorsModule } from '../src/modules/simulators/simulators.module';
import { assessmentAnswers, assessmentFixture } from './assessment-fixtures';
import { optionalMongoTestScope } from './integration-isolation';
import { courseFixture, lessonFixture, moduleFixture } from './learning-fixtures';
import { simulatorFixture } from './simulators-fixtures';

jest.setTimeout(60000);
const scope = optionalMongoTestScope(process.env.LETHICS_IDENTITY_TEST_URI, 'ops');
(scope ? describe : describe.skip)('Lección 10 y desbloqueo: MongoDB propio y HTTP', () => {
  let app: INestApplication, connection: Connection, access: string, otherAccess: string;
  const user = new Types.ObjectId(), other = new Types.ObjectId();
  const logs: string[] = [], spies: jest.SpyInstance[] = [];
  // Quiz availability is not connected yet: only that port is replaced; results, attempts and progress are real.
  const availability = { isAvailable: jest.fn(async () => true), finalExamEligibility: jest.fn() };
  @Global()
  @Module({ providers: [{ provide: getConnectionToken(), useFactory: () => connection }], exports: [getConnectionToken()] })
  class TemporaryConnectionModule {}
  const raw = (name: string) => connection.db!.collection(name);

  beforeAll(async () => {
    for (const level of ['log', 'error', 'warn', 'debug', 'verbose'] as const) spies.push(jest.spyOn(Logger.prototype, level).mockImplementation((...values: unknown[]) => { logs.push(values.map(String).join(' ')); }));
    const temporary = await scope!.open(); connection = mongoose.createConnection().setClient(temporary.client);
    for (const name of ['usuarios', 'cursos', 'modulos', 'lecciones', 'simuladores', 'respuestas_simulador', 'progreso_leccion', 'evaluaciones', 'intentos_evaluacion']) await temporary.db.createCollection(name);
    await raw('progreso_leccion').createIndex({ usuarioId: 1, leccionId: 1 }, { name: 'usuarioId_1_leccionId_1', unique: true });
    await raw('intentos_evaluacion').createIndex({ usuarioId: 1, solicitudId: 1 }, { name: 'usuarioId_1_solicitudId_1', unique: true });
    await raw('usuarios').insertMany([user, other].map((_id, i) => ({ _id, nombre: 'Sintético', correo: `quiz-progress-${i}@example.test`, rol: 'estudiante', verificadoEn: new Date(), contraseñaHash: 'synthetic-private-password-hash' })));
    const settings = { NODE_ENV: 'test', AUTH_HTTP_ENABLED: false, JWT_ACCESS_SECRET_BASE64: randomBytes(32).toString('base64'), JWT_ACCESS_ISSUER: 'quiz-progress-test', JWT_ACCESS_AUDIENCE: 'quiz-progress-test', JWT_ACCESS_TTL_SECONDS: 900,
      VERIFICATION_CODE_HMAC_KEY_BASE64: randomBytes(32).toString('base64'), RATE_LIMIT_HMAC_KEY_BASE64: randomBytes(32).toString('base64'), VERIFICATION_ACCOUNT_FAILURES_PER_HOUR: 20, VERIFICATION_ACCOUNT_EMISSIONS_PER_HOUR: 5 };
    const module = await Test.createTestingModule({ imports: [TemporaryConnectionModule, ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => settings] }), LearningModule, ProgressModule, SimulatorsModule] })
      .overrideProvider(AssessmentContextPort).useValue(availability).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    const tokens = app.get(AccessTokenService);
    access = tokens.sign(user.toString()); otherAccess = tokens.sign(other.toString());
  }, 90000);
  afterAll(async () => {
    try { if (app) await app.close(); } finally { try { await scope?.close(); } finally { try { if (connection) await connection.close(); } finally { spies.forEach((spy) => spy.mockRestore()); } } }
  });

  const server = () => request(app.getHttpServer());
  const get = (path: string, token = access) => server().get(`/api/v1/${path}`).auth(token, { type: 'bearer' });
  const post = (path: string, body: object = {}, token = access) => server().post(`/api/v1/${path}`).auth(token, { type: 'bearer' }).send(body);
  const block = (recurso: 'simulador' | 'cuestionario'): LessonBlock[] => [{ tipo: 'recurso', recurso }];

  /** Three modules of ten lessons each; the first one has its simulator case and a published quiz. */
  async function scenario() {
    const course = courseFixture({ titulo: `Curso ${new Types.ObjectId()}` });
    const modules = [1, 2, 3].map((orden) => moduleFixture(course._id, orden));
    const lessons = modules.map((m) => Array.from({ length: 10 }, (_, i) => lessonFixture(m._id, i + 1, i === 8 ? { secciones: block('simulador') } : i === 9 ? { secciones: block('cuestionario') } : {})));
    const simulator = simulatorFixture(modules[0]._id), quiz = new Types.ObjectId();
    await raw('cursos').insertOne(course); await raw('modulos').insertMany(modules); await raw('lecciones').insertMany(lessons.flat());
    await raw('simuladores').insertOne(simulator);
    await raw('evaluaciones').insertOne({ _id: quiz, ...assessmentFixture({ cursoId: course._id, moduloId: modules[0]._id }) });
    return { course, modules, lessons, simulator, quiz };
  }
  type Scenario = Awaited<ReturnType<typeof scenario>>;
  const envio = (correct: number) => ({ version: 1, solicitudId: randomUUID(), respuestas: assessmentAnswers(correct) });
  const submit = (s: Scenario, body = envio(2), token = access) => post(`evaluaciones/${s.quiz}/intentos`, body, token);
  async function finishFirstNine(s: Scenario) {
    for (const lesson of s.lessons[0].slice(0, 8)) await post(`lecciones/${lesson._id}/completar`).expect(200);
    await post(`simuladores/${s.simulator._id}/respuestas`, { version: 1, decision: 'Decisión sintética.' }).expect(201);
  }
  const available = async (s: Scenario, token = access) =>
    (await get(`cursos/${s.course._id}/modulos`, token).expect(200)).body.items.map((m: { disponible: boolean }) => m.disponible);
  const quizRecords = (s: Scenario, student = user) => raw('progreso_leccion').find({ usuarioId: student, leccionId: s.lessons[0][9]._id }).toArray();

  it('un cuestionario reprobado completa la lección 10 al enviarlo y, con las otras nueve, abre solo el módulo siguiente', async () => {
    const s = await scenario();
    expect(await available(s)).toEqual([true, false, false]);
    await finishFirstNine(s);
    expect(await available(s)).toEqual([true, false, false]);
    const attempt = await submit(s).expect(201);
    expect(attempt.body).toMatchObject({ aprobado: false });
    // Recorded by the submission itself, before any other read.
    expect(await quizRecords(s)).toMatchObject([{ estado: 'completada', completadaEn: expect.any(Date) }]);
    expect(await available(s)).toEqual([true, true, false]);
    await get(`modulos/${s.modules[1]._id}/lecciones`).expect(200);
    await get(`modulos/${s.modules[2]._id}/lecciones`).expect(403);
  });
  it('el cuestionario solo, sin las lecciones 1 a 9, no abre el módulo siguiente', async () => {
    const s = await scenario();
    await submit(s, envio(10)).expect(201);
    expect(await quizRecords(s)).toHaveLength(1);
    expect(await available(s)).toEqual([true, false, false]);
    await get(`modulos/${s.modules[1]._id}/lecciones`).expect(403);
  });
  it('el avance y el intento de un estudiante no abren módulos a otro', async () => {
    const s = await scenario();
    await finishFirstNine(s); await submit(s).expect(201);
    expect(await available(s, otherAccess)).toEqual([true, false, false]);
    expect(await quizRecords(s, other)).toHaveLength(0);
  });
  it('repetir el mismo envío o enviar otro conserva un solo registro con su primera fecha', async () => {
    const s = await scenario(), body = envio(2);
    await submit(s, body).expect(201);
    const [first] = await quizRecords(s);
    await submit(s, body).expect(201);
    await submit(s, envio(10)).expect(201);
    expect(await quizRecords(s)).toEqual([first]);
  });
  it('un intento que no se registró al enviarse se registra al consultar los módulos', async () => {
    const s = await scenario();
    await finishFirstNine(s);
    // Calling the service directly skips the HTTP hook.
    await app.get(AssessmentsService, { strict: false }).submit(user.toHexString(), s.quiz.toHexString(), envio(2));
    expect(await quizRecords(s)).toHaveLength(0);
    expect(await available(s)).toEqual([true, true, false]);
    expect(await quizRecords(s)).toHaveLength(1);
  });
  it('si los resultados fallan, el envío se acepta, la lista responde 503 y el módulo 1 sigue disponible', async () => {
    const s = await scenario();
    await finishFirstNine(s);
    const results = jest.spyOn(app.get(AssessmentsService, { strict: false }), 'quizResults').mockRejectedValue(new ServiceUnavailableException('Evaluaciones no disponibles.'));
    try {
      await submit(s).expect(201);
      await get(`cursos/${s.course._id}/modulos`).expect(503);
      await get(`modulos/${s.modules[1]._id}/lecciones`).expect(503);
      await get(`modulos/${s.modules[0]._id}/lecciones`).expect(200);
    } finally { results.mockRestore(); }
    expect(await available(s)).toEqual([true, true, false]);
  });
  it('no filtra datos internos en los registros', () => {
    expect(logs.join('\n')).not.toMatch(/Bearer|contraseña|synthetic-private|Decisión sintética/i);
  });
});
