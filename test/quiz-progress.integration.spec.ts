import { Global, INestApplication, Logger, Module, ServiceUnavailableException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { configureApp } from '../src/configure-app';
import { AccessTokenService } from '../src/infrastructure/security/access-token.service';
import { AssessmentProgressPort } from '../src/modules/assessments/application/project-assessment-context';
import { AssessmentsService } from '../src/modules/assessments/application/assessments.service';
import { ProjectsService } from '../src/modules/projects/application/projects.service';
import { LearningModule } from '../src/modules/learning/learning.module';
import { LessonBlock } from '../src/modules/learning/domain/learning';
import { CourseProgressStore } from '../src/modules/progress/infrastructure/course-progress.store';
import { localDate } from '../src/modules/progress/domain/streak';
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
  // No port is replaced: availability, results, attempts and progress are the application's real wiring.
  @Global()
  @Module({ providers: [{ provide: getConnectionToken(), useFactory: () => connection }], exports: [getConnectionToken()] })
  class TemporaryConnectionModule {}
  const raw = (name: string) => connection.db!.collection(name);

  beforeAll(async () => {
    for (const level of ['log', 'error', 'warn', 'debug', 'verbose'] as const) spies.push(jest.spyOn(Logger.prototype, level).mockImplementation((...values: unknown[]) => { logs.push(values.map(String).join(' ')); }));
    const temporary = await scope!.open(); connection = mongoose.createConnection().setClient(temporary.client);
    for (const name of ['usuarios', 'cursos', 'modulos', 'lecciones', 'simuladores', 'respuestas_simulador', 'progreso_leccion', 'evaluaciones', 'intentos_evaluacion', 'entregas_proyecto', 'actividad_diaria', 'progreso_curso']) await temporary.db.createCollection(name);
    await raw('actividad_diaria').createIndex({ usuarioId: 1, fechaLocal: 1 }, { name: 'usuarioId_1_fechaLocal_1', unique: true });
    await raw('progreso_curso').createIndex({ usuarioId: 1, cursoId: 1 }, { name: 'usuarioId_1_cursoId_1', unique: true });
    await raw('progreso_leccion').createIndex({ usuarioId: 1, leccionId: 1 }, { name: 'usuarioId_1_leccionId_1', unique: true });
    await raw('intentos_evaluacion').createIndex({ usuarioId: 1, solicitudId: 1 }, { name: 'usuarioId_1_solicitudId_1', unique: true });
    await raw('usuarios').insertMany([user, other].map((_id, i) => ({ _id, nombre: 'Sintético', correo: `quiz-progress-${i}@example.test`, rol: 'estudiante', verificadoEn: new Date(), contraseñaHash: 'synthetic-private-password-hash' })));
    const settings = { NODE_ENV: 'test', AUTH_HTTP_ENABLED: false, JWT_ACCESS_SECRET_BASE64: randomBytes(32).toString('base64'), JWT_ACCESS_ISSUER: 'quiz-progress-test', JWT_ACCESS_AUDIENCE: 'quiz-progress-test', JWT_ACCESS_TTL_SECONDS: 900,
      VERIFICATION_CODE_HMAC_KEY_BASE64: randomBytes(32).toString('base64'), RATE_LIMIT_HMAC_KEY_BASE64: randomBytes(32).toString('base64'), VERIFICATION_ACCOUNT_FAILURES_PER_HOUR: 20, VERIFICATION_ACCOUNT_EMISSIONS_PER_HOUR: 5 };
    const module = await Test.createTestingModule({ imports: [TemporaryConnectionModule, ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => settings] }), LearningModule, ProgressModule, SimulatorsModule] }).compile();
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

  /** Modules of ten lessons each, every one with its simulator case and a published quiz. */
  async function scenario(count = 3) {
    const course = courseFixture({ titulo: `Curso ${new Types.ObjectId()}` });
    const modules = Array.from({ length: count }, (_, i) => moduleFixture(course._id, i + 1));
    const lessons = modules.map((m) => Array.from({ length: 10 }, (_, i) => lessonFixture(m._id, i + 1, i === 8 ? { secciones: block('simulador') } : i === 9 ? { secciones: block('cuestionario') } : {})));
    const simulators = modules.map((m) => simulatorFixture(m._id)), quizzes = modules.map(() => new Types.ObjectId());
    await raw('cursos').insertOne(course); await raw('modulos').insertMany(modules); await raw('lecciones').insertMany(lessons.flat());
    await raw('simuladores').insertMany(simulators);
    await raw('evaluaciones').insertMany(modules.map((m, i) => ({ _id: quizzes[i], ...assessmentFixture({ cursoId: course._id, moduloId: m._id }) })));
    return { course, modules, lessons, simulators, quizzes, simulator: simulators[0], quiz: quizzes[0] };
  }
  type Scenario = Awaited<ReturnType<typeof scenario>>;
  const envio = (correct: number) => ({ version: 1, solicitudId: randomUUID(), respuestas: assessmentAnswers(correct) });
  const PASS = 7, FAIL = 6; // out of ten: exactly 70 % passes
  const submit = (s: Scenario, body = envio(PASS), token = access) => post(`evaluaciones/${s.quiz}/intentos`, body, token);
  async function finishFirstNine(s: Scenario, index = 0) {
    for (const lesson of s.lessons[index].slice(0, 8)) await post(`lecciones/${lesson._id}/completar`).expect(200);
    await post(`simuladores/${s.simulators[index]._id}/respuestas`, { version: 1, decision: 'Decisión sintética.' }).expect(201);
  }
  const available = async (s: Scenario, token = access) =>
    (await get(`cursos/${s.course._id}/modulos`, token).expect(200)).body.items.map((m: { disponible: boolean }) => m.disponible);
  const quizRecords = (s: Scenario, student = user) => raw('progreso_leccion').find({ usuarioId: student, leccionId: s.lessons[0][9]._id }).toArray();

  it('reprobar completa la lección 10 pero no abre el siguiente; al reintentar y sacar 70 % se abre solo ese', async () => {
    const s = await scenario();
    expect(await available(s)).toEqual([true, false, false]);
    await finishFirstNine(s);
    expect(await available(s)).toEqual([true, false, false]);
    const attempt = await submit(s, envio(FAIL)).expect(201);
    expect(attempt.body).toMatchObject({ aprobado: false });
    // Recorded by the submission itself, before any other read.
    expect(await quizRecords(s)).toMatchObject([{ estado: 'completada', completadaEn: expect.any(Date) }]);
    expect(await available(s)).toEqual([true, false, false]);
    await get(`modulos/${s.modules[1]._id}/lecciones`).expect(403);
    await get(`evaluaciones/${s.quizzes[1]}`).expect(404);
    expect((await submit(s, envio(PASS)).expect(201)).body).toMatchObject({ aprobado: true });
    // The assessment adapter sees the approval without any other read in between.
    await get(`evaluaciones/${s.quizzes[1]}`).expect(200);
    // A later failed attempt does not take the approval away.
    await submit(s, envio(FAIL)).expect(201);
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
    await app.get(AssessmentsService, { strict: false }).submit(user.toHexString(), s.quiz.toHexString(), envio(PASS));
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
  it('el cuestionario del módulo 2 se habilita solo con el módulo 1 completo y aprobado, sin leer el módulo 2', async () => {
    const s = await scenario(), second = `evaluaciones/${s.quizzes[1]}`;
    const listed = async (i: number) => (await get(`evaluaciones?moduloId=${s.modules[i]._id}`).expect(200)).body.items.length;
    expect(await listed(0)).toBe(1); expect(await listed(1)).toBe(0);
    await get(second).expect(404); await post(`${second}/intentos`, envio(10)).expect(404);
    await finishFirstNine(s); await submit(s).expect(201);
    expect(await listed(1)).toBe(1); expect(await listed(2)).toBe(0);
    await post(`${second}/intentos`, envio(10)).expect(201);
    // Passing the quiz is not enough either: the first nine lessons of module 2 are still missing.
    await get(`evaluaciones/${s.quizzes[2]}`).expect(404);
    await get(second, otherAccess).expect(404);
  });
  it('si el envío no registró la lección, el cuestionario siguiente espera a que se consulten los módulos', async () => {
    const s = await scenario();
    await finishFirstNine(s);
    await app.get(AssessmentsService, { strict: false }).submit(user.toHexString(), s.quiz.toHexString(), envio(PASS));
    await get(`evaluaciones/${s.quizzes[1]}`).expect(404);
    expect(await available(s)).toEqual([true, true, false]);
    await get(`evaluaciones/${s.quizzes[1]}`).expect(200);
  });
  it('una configuración inválida o sin almacenamiento de progreso no habilita el cuestionario', async () => {
    const s = await scenario();
    await raw('lecciones').updateOne({ _id: s.lessons[0][9]._id }, { $set: { activo: false } });
    await get(`evaluaciones/${s.quiz}`).expect(503); await submit(s).expect(503);
    expect(await raw('intentos_evaluacion').countDocuments({ evaluacionId: s.quiz })).toBe(0);
    await raw('lecciones').updateOne({ _id: s.lessons[0][9]._id }, { $set: { activo: true } });
    await raw('modulos').updateOne({ _id: s.modules[0]._id }, { $set: { activo: false } });
    await get(`evaluaciones/${s.quiz}`).expect(404);
    await raw('modulos').updateOne({ _id: s.modules[0]._id }, { $set: { activo: true } });
    await raw('progreso_leccion').rename('progreso_oculto');
    try {
      await get(`evaluaciones/${s.quiz}`).expect(200);
      await get(`evaluaciones/${s.quizzes[1]}`).expect(503);
    } finally { await raw('progreso_oculto').rename('progreso_leccion'); }
  });
  it('recorrido de los cinco módulos: el examen final exige además la entrega del proyecto', async () => {
    const s = await scenario(5), exam = new Types.ObjectId();
    await raw('evaluaciones').insertOne({ _id: exam, ...assessmentFixture({ cursoId: s.course._id, moduloId: null, tipo: 'examen_final' }) });
    const path = `evaluaciones/${exam}?cursoId=${s.course._id}`;
    for (let i = 0; i < 5; i++) {
      expect(await available(s)).toEqual(s.modules.map((_, n) => n <= i));
      await get(path).expect(403);
      await finishFirstNine(s, i);
      await post(`evaluaciones/${s.quizzes[i]}/intentos`, envio(i === 4 ? FAIL : PASS)).expect(201);
    }
    const progress = app.get(AssessmentProgressPort, { strict: false });
    const context = { usuarioId: user.toHexString(), evaluacionId: exam.toHexString(), cursoId: s.course._id.toHexString(), moduloId: null, version: 1 };
    expect((await progress.completedModules(context)).modulosCompletados).toEqual(s.modules.slice(0, 4).map((m) => m._id.toHexString()));
    const submission = jest.spyOn(app.get(ProjectsService, { strict: false }), 'hasValidSubmission').mockResolvedValue(true);
    try {
      // Five modules completed and a submission, but the fifth was not passed.
      await get(path).expect(403);
      await post(`evaluaciones/${s.quizzes[4]}/intentos`, envio(PASS)).expect(201);
      expect((await progress.completedModules(context)).modulosCompletados).toEqual(s.modules.map((m) => m._id.toHexString()));
      await get(path).expect(200); await get(path, otherAccess).expect(403);
    } finally { submission.mockRestore(); }
    // Everything passed but no registered submission: still closed.
    await get(path).expect(403);
  });
  const courseProgress = async (s: Scenario, token = access) => (await get(`cursos/${s.course._id}/progreso`, token).expect(200)).body;
  const storedApprovals = async (s: Scenario) => ((await raw('progreso_curso').findOne({ usuarioId: user, cursoId: s.course._id }))?.modulos ?? [])
    .filter((m: { aprobado: boolean }) => m.aprobado).map((m: { moduloId: Types.ObjectId }) => m.moduloId.toHexString());

  it('una consulta de progreso iniciada antes de aprobar y guardada después no borra la aprobación', async () => {
    const s = await scenario(), second = `evaluaciones/${s.quizzes[1]}`;
    await finishFirstNine(s);
    const store = app.get(CourseProgressStore, { strict: false }), save = store.save.bind(store);
    let reached!: () => void, release!: () => void;
    const waiting = new Promise<void>((resolve) => { reached = resolve; }), gate = new Promise<void>((resolve) => { release = resolve; });
    // The older request has already read "not passed"; it is held right before saving its summary.
    const held = jest.spyOn(store, 'save').mockImplementationOnce(async (...args) => { reached(); await gate; return save(...args); });
    try {
      const older = courseProgress(s);
      await waiting;
      await submit(s, envio(PASS)).expect(201);
      await get(second).expect(200);
      release(); await older;
    } finally { release(); held.mockRestore(); }
    // No module list or progress read in between: those would record the approval again and hide the loss.
    await get(second).expect(200);
    expect(await storedApprovals(s)).toEqual([s.modules[0]._id.toHexString()]);
  });
  it('guardar el resumen y registrar la aprobación a la vez nunca la pierde', async () => {
    const store = app.get(CourseProgressStore, { strict: false });
    for (let i = 0; i < 25; i++) {
      const cursoId = new Types.ObjectId(), moduloId = new Types.ObjectId();
      const stale = { modulos: [{ moduloId, estado: 'disponible' as const, aprobado: false, simulador: false }], porcentajeGlobal: 0, racha: { diasActuales: 0, mejorRacha: 0 } };
      await Promise.all([store.save(user, cursoId, stale, false), store.recordApprovals(user, cursoId, [moduloId])]);
      expect([...await store.approvedModules(user, cursoId)]).toEqual([moduloId.toHexString()]);
      await store.save(user, cursoId, stale, false);
      expect([...await store.approvedModules(user, cursoId)]).toEqual([moduloId.toHexString()]);
      expect((await store.find(user, cursoId))!.modulos).toHaveLength(1);
    }
  });
  const today = () => localDate(new Date());
  const resetActivity = () => raw('actividad_diaria').deleteMany({});

  it('porcentaje, módulos y racha reflejan solo el avance del estudiante, y repetir no infla la actividad', async () => {
    const s = await scenario();
    await resetActivity();
    expect(await courseProgress(s)).toMatchObject({ estado: 'en_curso', porcentajeGlobal: 0, leccionesCompletadas: 0, totalLecciones: 50, fechaFinalizacion: null,
      racha: { diasActuales: 0, mejorRacha: 0, zonaHoraria: 'America/Mexico_City' } });
    await finishFirstNine(s); await submit(s, envio(FAIL)).expect(201);
    const view = await courseProgress(s);
    expect(view).toMatchObject({ porcentajeGlobal: 20, leccionesCompletadas: 10, racha: { diasActuales: 1, mejorRacha: 1 } });
    expect(view.modulos).toMatchObject([{ estado: 'completado', aprobado: false, simulador: true, leccionesCompletadas: 10 },
      { estado: 'bloqueado', aprobado: false, simulador: false }, { estado: 'bloqueado' }]);
    await submit(s, envio(10)).expect(201);
    await post(`lecciones/${s.lessons[0][0]._id}/completar`).expect(200);
    await post(`simuladores/${s.simulator._id}/respuestas`, { version: 1, decision: 'Otra decisión.' }).expect(201);
    expect((await courseProgress(s)).modulos).toMatchObject([{ aprobado: true, estado: 'completado' }, { estado: 'disponible' }, { estado: 'bloqueado' }]);
    expect(await raw('actividad_diaria').find({ usuarioId: user }).toArray()).toMatchObject([{ fechaLocal: today(), zonaHoraria: 'America/Mexico_City', leccionesCompletadas: 10 }]);
    const stored = await raw('progreso_curso').find({ cursoId: s.course._id }).toArray();
    expect(stored).toMatchObject([{ usuarioId: user, porcentajeGlobal: 20, estado: 'en_curso', fechaFinalizacion: null, racha: { diasActuales: 1, mejorRacha: 1 } }]);
    expect(await courseProgress(s, otherAccess)).toMatchObject({ porcentajeGlobal: 0, racha: { diasActuales: 0 } });
  });
  it('lecciones completadas a la vez cuentan una sola vez cada una', async () => {
    const s = await scenario();
    await resetActivity();
    const paths = s.lessons[0].slice(0, 6).map((lesson) => `lecciones/${lesson._id}/completar`);
    const responses = await Promise.all([...paths, ...paths].map((path) => post(path)));
    expect(responses.map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(await raw('actividad_diaria').find({ usuarioId: user }).toArray()).toMatchObject([{ leccionesCompletadas: 6 }]);
  });
  it('la racha suma los días consecutivos anteriores', async () => {
    const s = await scenario();
    await resetActivity();
    const daysAgo = (n: number) => localDate(new Date(Date.now() - n * 86_400_000));
    await raw('actividad_diaria').insertMany([1, 2, 10, 11, 12, 13].map((n) => ({ usuarioId: user, fechaLocal: daysAgo(n), zonaHoraria: 'America/Mexico_City', leccionesCompletadas: 1, ultimaActividad: new Date() })));
    expect((await courseProgress(s)).racha).toMatchObject({ diasActuales: 2, mejorRacha: 4 });
    await post(`lecciones/${s.lessons[0][0]._id}/completar`).expect(200);
    expect((await courseProgress(s)).racha).toMatchObject({ diasActuales: 3, mejorRacha: 4 });
  });
  it('el curso se completa con los cinco módulos y el examen aprobado, y conserva su fecha', async () => {
    const s = await scenario(5), exam = new Types.ObjectId();
    await raw('evaluaciones').insertOne({ _id: exam, ...assessmentFixture({ cursoId: s.course._id, moduloId: null, tipo: 'examen_final' }) });
    for (let i = 0; i < 5; i++) { await finishFirstNine(s, i); await post(`evaluaciones/${s.quizzes[i]}/intentos`, envio(PASS)).expect(201); }
    expect(await courseProgress(s)).toMatchObject({ estado: 'en_curso', porcentajeGlobal: 100, fechaFinalizacion: null });
    const submission = jest.spyOn(app.get(ProjectsService, { strict: false }), 'hasValidSubmission').mockResolvedValue(true);
    try {
      await post(`evaluaciones/${exam}/intentos?cursoId=${s.course._id}`, envio(2)).expect(201);
      expect(await courseProgress(s)).toMatchObject({ estado: 'en_curso' });
      await post(`evaluaciones/${exam}/intentos?cursoId=${s.course._id}`, envio(10)).expect(201);
    } finally { submission.mockRestore(); }
    const finished = await courseProgress(s);
    expect(finished).toMatchObject({ estado: 'completado', fechaFinalizacion: expect.any(String) });
    await raw('modulos').updateOne({ _id: s.modules[4]._id }, { $set: { activo: false } });
    expect(await courseProgress(s)).toMatchObject({ estado: 'completado', fechaFinalizacion: finished.fechaFinalizacion });
  });
  it('curso no publicado es 404, sin sesión 401 y sin almacenamiento 503', async () => {
    const s = await scenario(), path = `cursos/${s.course._id}/progreso`;
    await server().get(`/api/v1/${path}`).expect(401);
    await get('cursos/123/progreso').expect(400);
    await get(`cursos/${new Types.ObjectId()}/progreso`).expect(404);
    for (const name of ['progreso_curso', 'actividad_diaria']) {
      await raw(name).rename(`${name}_oculta`);
      try { await get(path).expect(503); }
      finally { await raw(`${name}_oculta`).rename(name); }
    }
    await raw('actividad_diaria').rename('actividad_oculta');
    try {
      await post(`lecciones/${s.lessons[0][0]._id}/completar`).expect(503);
      expect(await raw('progreso_leccion').countDocuments({ leccionId: s.lessons[0][0]._id })).toBe(0);
    } finally { await raw('actividad_oculta').rename('actividad_diaria'); }
  });
  it('no filtra datos internos en los registros', () => {
    expect(logs.join('\n')).not.toMatch(/Bearer|contraseña|synthetic-private|Decisión sintética/i);
  });
});
