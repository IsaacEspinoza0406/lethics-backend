import { Global, INestApplication, Logger, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { configureApp } from '../src/configure-app';
import { AccessTokenService } from '../src/infrastructure/security/access-token.service';
import { ModuleProgressPort } from '../src/modules/module-access/application/module-progress';
import { FEEDBACK_CALLS_PER_WINDOW, FEEDBACK_WINDOW_MS, FeedbackAttempts } from '../src/modules/simulators/application/feedback-attempts';
import { FeedbackCase, FeedbackGenerator } from '../src/modules/simulators/application/feedback-generator';
import { FEEDBACK_STALE_MS, Generation } from '../src/modules/simulators/domain/feedback';
import { SimulatorsModule } from '../src/modules/simulators/simulators.module';
import { optionalMongoTestScope } from './integration-isolation';
import { courseFixture, lessonFixture, moduleFixture } from './learning-fixtures';
import { simulatorFixture } from './simulators-fixtures';

describe('Intentos por estudiante', () => {
  it('permite un número fijo por ventana, por estudiante, y se recupera al pasar el tiempo', () => {
    const attempts = new FeedbackAttempts();
    for (let i = 0; i < FEEDBACK_CALLS_PER_WINDOW; i++) expect(attempts.take('a', 1000 + i)).toBe(true);
    expect(attempts.take('a', 2000)).toBe(false);
    expect(attempts.take('b', 2000)).toBe(true);
    expect(attempts.take('a', 1000 + FEEDBACK_WINDOW_MS)).toBe(true);
    expect(attempts.take('a', 1000 + FEEDBACK_WINDOW_MS)).toBe(false);
  });
});

jest.setTimeout(30000);
const scope = optionalMongoTestScope(process.env.LETHICS_IDENTITY_TEST_URI, 'ops');
(scope ? describe : describe.skip)('Retroalimentación con IA: MongoDB propio, HTTP y proveedor simulado', () => {
  let app: INestApplication, connection: Connection, access: string, otherAccess: string, otherRoleAccess: string;
  const user = new Types.ObjectId(), other = new Types.ObjectId(), otherRole = new Types.ObjectId();
  const logs: string[] = [], spies: jest.SpyInstance[] = [];
  const progress = { completedModules: jest.fn(async (): Promise<readonly string[]> => []) };
  const ok = async (input: Readonly<FeedbackCase>): Promise<Generation> => ({ analisis: `Análisis sintético de ${input.decision.length} caracteres.`, modelo: 'modelo-sintetico' });
  const generator = { configured: true, generate: jest.fn(ok) };
  let attempts = new FeedbackAttempts();
  @Global()
  @Module({ providers: [{ provide: getConnectionToken(), useFactory: () => connection }], exports: [getConnectionToken()] })
  class TemporaryConnectionModule {}
  const raw = (name: string) => connection.db!.collection(name);
  const installIndex = () => raw('retroalimentaciones_ia').createIndex({ respuestaSimuladorId: 1 }, { name: 'respuestaSimuladorId_1', unique: true });

  beforeAll(async () => {
    for (const level of ['log', 'error', 'warn', 'debug', 'verbose'] as const) spies.push(jest.spyOn(Logger.prototype, level).mockImplementation((...values: unknown[]) => { logs.push(values.map(String).join(' ')); }));
    const temporary = await scope!.open(); connection = mongoose.createConnection().setClient(temporary.client);
    for (const name of ['usuarios', 'cursos', 'modulos', 'lecciones', 'simuladores', 'respuestas_simulador', 'retroalimentaciones_ia', 'progreso_leccion', 'actividad_diaria']) await temporary.db.createCollection(name);
    await installIndex();
    await raw('progreso_leccion').createIndex({ usuarioId: 1, leccionId: 1 }, { name: 'usuarioId_1_leccionId_1', unique: true });
    await raw('actividad_diaria').createIndex({ usuarioId: 1, fechaLocal: 1 }, { name: 'usuarioId_1_fechaLocal_1', unique: true });
    await raw('usuarios').insertMany([{ _id: user, rol: 'estudiante' }, { _id: other, rol: 'estudiante' }, { _id: otherRole, rol: 'no-aprobado' }].map(({ _id, rol }, i) => ({ _id, nombre: 'Sintético', correo: `feedback-${i}@example.test`, rol, verificadoEn: new Date(), contraseñaHash: 'synthetic-private-password-hash' })));
    const settings = { NODE_ENV: 'test', AUTH_HTTP_ENABLED: false, JWT_ACCESS_SECRET_BASE64: randomBytes(32).toString('base64'), JWT_ACCESS_ISSUER: 'feedback-test', JWT_ACCESS_AUDIENCE: 'feedback-test', JWT_ACCESS_TTL_SECONDS: 900,
      VERIFICATION_CODE_HMAC_KEY_BASE64: randomBytes(32).toString('base64'), RATE_LIMIT_HMAC_KEY_BASE64: randomBytes(32).toString('base64'), VERIFICATION_ACCOUNT_FAILURES_PER_HOUR: 20, VERIFICATION_ACCOUNT_EMISSIONS_PER_HOUR: 5 };
    const module = await Test.createTestingModule({ imports: [TemporaryConnectionModule, ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => settings] }), SimulatorsModule] })
      .overrideProvider(ModuleProgressPort).useValue(progress).overrideProvider(FeedbackGenerator).useValue(generator)
      .overrideProvider(FeedbackAttempts).useValue({ take: (id: string) => attempts.take(id) }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    const tokens = app.get(AccessTokenService);
    access = tokens.sign(user.toString()); otherAccess = tokens.sign(other.toString()); otherRoleAccess = tokens.sign(otherRole.toString());
  }, 60000);
  afterAll(async () => {
    try { if (app) await app.close(); } finally { try { await scope?.close(); } finally { try { if (connection) await connection.close(); } finally { spies.forEach((spy) => spy.mockRestore()); } } }
  });
  beforeEach(() => { attempts = new FeedbackAttempts(); generator.configured = true; generator.generate.mockReset(); generator.generate.mockImplementation(ok); });

  const server = () => request(app.getHttpServer());
  const path = (answer: Types.ObjectId | string) => `/api/v1/respuestas-simulador/${answer}/retroalimentacion`;
  const ask = (answer: Types.ObjectId | string, token = access) => server().post(path(answer)).auth(token, { type: 'bearer' });
  const read = (answer: Types.ObjectId | string, token = access) => server().get(path(answer)).auth(token, { type: 'bearer' });
  const stored = (answer: Types.ObjectId) => raw('retroalimentaciones_ia').find({ respuestaSimuladorId: answer }).toArray();
  const state = async (answer: Types.ObjectId) => (await raw('respuestas_simulador').findOne({ _id: answer }))!.estadoIA;

  /** One open module with a case, and a second case in a locked module. */
  async function scenario() {
    const course = courseFixture({ titulo: `Curso ${new Types.ObjectId()}` });
    const modules = [1, 2].map((orden) => moduleFixture(course._id, orden));
    const simulator = simulatorFixture(modules[0]._id), locked = simulatorFixture(modules[1]._id);
    await raw('cursos').insertOne(course); await raw('modulos').insertMany(modules);
    await raw('lecciones').insertOne(lessonFixture(modules[0]._id, 9, { secciones: [{ tipo: 'recurso', recurso: 'simulador' }] }));
    await raw('simuladores').insertMany([simulator, locked]);
    async function answer(student = user, target = simulator, decision = 'Decisión sintética confidencial.') {
      const _id = new Types.ObjectId();
      await raw('respuestas_simulador').insertOne({ _id, usuarioId: student, simuladorId: target._id, cursoId: course._id, moduloId: target.moduloId, version: 1, decision, fecha: new Date(), estadoIA: 'pendiente_ia' });
      return _id;
    }
    return { course, simulator, locked, answer };
  }

  it('exige autenticación, rol estudiante e identificador válido', async () => {
    const answer = await (await scenario()).answer();
    await server().get(path(answer)).expect(401);
    await server().post(path(answer)).expect(401);
    await read(answer, otherRoleAccess).expect(403);
    await ask(answer, otherRoleAccess).expect(403);
    await ask('no-es-un-id').expect(400);
    expect(generator.generate).not.toHaveBeenCalled();
  });

  it('genera una vez, guarda solo los campos aprobados y no envía datos de identidad al proveedor', async () => {
    const s = await scenario(), answer = await s.answer();
    await read(answer).expect(404);
    const response = await ask(answer).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ respuestaId: answer.toHexString(), estado: 'completada', analisis: expect.stringContaining('Análisis sintético'), modelo: 'modelo-sintetico', generadoEn: expect.any(String) });
    expect(generator.generate.mock.calls).toEqual([[{ contexto: s.simulator.contexto, consigna: s.simulator.consigna, decision: 'Decisión sintética confidencial.' }]]);
    const records = await stored(answer);
    expect(records).toHaveLength(1);
    expect(Object.keys(records[0]).sort()).toEqual(['_id', 'analisis', 'estado', 'generadoEn', 'modelo', 'respuestaSimuladorId']);
    expect(await state(answer)).toBe('evaluada');
    expect((await read(answer).expect(200)).body).toEqual(response.body);
    expect((await ask(answer).expect(200)).body).toEqual(response.body);
    expect(generator.generate).toHaveBeenCalledTimes(1);
  });

  it('una respuesta ajena es 404 y un módulo bloqueado 403, sin llamar al proveedor', async () => {
    const s = await scenario(), mine = await s.answer(), blocked = await s.answer(user, s.locked);
    await ask(mine, otherAccess).expect(404);
    await read(mine, otherAccess).expect(404);
    await ask(new Types.ObjectId()).expect(404);
    await ask(blocked).expect(403);
    await read(blocked).expect(403);
    expect(generator.generate).not.toHaveBeenCalled();
    expect(await stored(mine)).toHaveLength(0);
  });

  it('si el proveedor falla o responde algo inválido, conserva la respuesta y permite reintentar', async () => {
    const answer = await (await scenario()).answer();
    generator.generate.mockRejectedValueOnce(new Error('clave-privada Decisión sintética confidencial.'));
    const failed = await ask(answer).expect(503);
    expect(JSON.stringify(failed.body)).not.toMatch(/clave-privada|confidencial/);
    expect(await state(answer)).toBe('error_ia');
    expect((await read(answer).expect(200)).body).toEqual({ respuestaId: answer.toHexString(), estado: 'error', analisis: null, modelo: null, generadoEn: null });
    generator.generate.mockResolvedValueOnce({ analisis: '   ', modelo: 'modelo-sintetico' });
    await ask(answer).expect(503);
    await ask(answer).expect(200);
    expect(await state(answer)).toBe('evaluada');
    expect(await stored(answer)).toMatchObject([{ estado: 'completada' }]);
  });

  it('admite tres por caso y estudiante; los fallos no cuentan', async () => {
    const s = await scenario();
    const answers = [await s.answer(), await s.answer(), await s.answer(), await s.answer()];
    generator.generate.mockRejectedValueOnce(new Error('fallo'));
    await ask(answers[0]).expect(503);
    for (const answer of answers.slice(0, 3)) await ask(answer).expect(200);
    await ask(answers[3]).expect(403);
    expect(await stored(answers[3])).toHaveLength(0);
    expect(await state(answers[3])).toBe('pendiente_ia');
    // The ones already generated stay readable, and the limit is personal.
    await ask(answers[0]).expect(200);
    await ask(await s.answer(other), otherAccess).expect(200);
    expect(generator.generate).toHaveBeenCalledTimes(5);
  });

  it('peticiones simultáneas no generan dos veces ni superan el límite', async () => {
    const s = await scenario(), answer = await s.answer();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    generator.generate.mockImplementation(async (input) => { await gate; return ok(input); });
    const first = ask(answer).then((r) => r.status);
    for (let i = 0; i < 100 && !generator.generate.mock.calls.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await ask(answer).expect(409);
    expect((await read(answer).expect(200)).body).toMatchObject({ estado: 'procesando', analisis: null });
    release();
    expect(await first).toBe(200);
    expect(generator.generate).toHaveBeenCalledTimes(1);

    generator.generate.mockImplementation(ok);
    const others = await Promise.all(Array.from({ length: 6 }, () => s.answer()));
    const statuses = await Promise.all(others.map((id) => ask(id).then((r) => r.status)));
    expect(statuses.every((status) => status === 200 || status === 403)).toBe(true);
    const completed = await raw('retroalimentaciones_ia').countDocuments({ respuestaSimuladorId: { $in: [answer, ...others] }, estado: 'completada' });
    expect(completed).toBeLessThanOrEqual(3);
    expect(await raw('retroalimentaciones_ia').countDocuments({ respuestaSimuladorId: { $in: others }, estado: 'procesando' })).toBe(0);
  });

  it('limita los intentos fallidos seguidos para proteger la cuota', async () => {
    const s = await scenario(), answer = await s.answer();
    generator.generate.mockRejectedValue(new Error('fallo'));
    for (let i = 0; i < FEEDBACK_CALLS_PER_WINDOW; i++) await ask(answer).expect(503);
    await ask(answer).expect(429);
    expect(await stored(answer)).toMatchObject([{ estado: 'error' }]);
    const fresh = await s.answer();
    await ask(fresh).expect(429);
    expect(await stored(fresh)).toHaveLength(0);
    expect(generator.generate).toHaveBeenCalledTimes(FEEDBACK_CALLS_PER_WINDOW);
  });

  it('retoma una generación abandonada, pero no una reciente', async () => {
    const answer = await (await scenario()).answer();
    await raw('retroalimentaciones_ia').insertOne({ respuestaSimuladorId: answer, estado: 'procesando', generadoEn: new Date() });
    await ask(answer).expect(409);
    await raw('retroalimentaciones_ia').updateOne({ respuestaSimuladorId: answer }, { $set: { generadoEn: new Date(Date.now() - FEEDBACK_STALE_MS - 1000) } });
    await ask(answer).expect(200);
    expect(await stored(answer)).toHaveLength(1);
  });

  it('no genera si el caso cambió, no usa IA, está inactivo o no hay proveedor', async () => {
    const s = await scenario(), answer = await s.answer();
    const change = (set: object) => raw('simuladores').updateOne({ _id: s.simulator._id }, { $set: set });
    await change({ version: 2 }); await ask(answer).expect(409);
    await change({ version: 1, modo: 'guiado' }); await ask(answer).expect(409);
    await change({ modo: 'ia_asistida', activo: false }); await ask(answer).expect(404);
    await change({ activo: true }); generator.configured = false; await ask(answer).expect(503);
    expect(generator.generate).not.toHaveBeenCalled();
    expect(await stored(answer)).toHaveLength(0);
    expect(await state(answer)).toBe('pendiente_ia');
  });

  it('sin la colección o su índice único responde 503 sin llamar al proveedor', async () => {
    const answer = await (await scenario()).answer();
    await raw('retroalimentaciones_ia').dropIndex('respuestaSimuladorId_1');
    try { await ask(answer).expect(503); await read(answer).expect(503); }
    finally { await installIndex(); }
    await raw('retroalimentaciones_ia').rename('retroalimentaciones_ocultas');
    try { await ask(answer).expect(503); }
    finally { await raw('retroalimentaciones_ocultas').rename('retroalimentaciones_ia'); }
    expect(generator.generate).not.toHaveBeenCalled();
  });

  it('no deja respuestas, análisis ni errores del proveedor en los registros', () => {
    expect(logs.join('\n')).not.toMatch(/confidencial|clave-privada|Análisis sintético/);
  });
});
