import { Global, INestApplication, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose, { Connection, Types } from 'mongoose';
import request from 'supertest';
import { configureApp } from '../src/configure-app';
import { AccessTokenService } from '../src/infrastructure/security/access-token.service';
import { AssessmentProgressPort } from '../src/modules/assessments/application/project-assessment-context';
import { AssessmentsModule } from '../src/modules/assessments/assessments.module';
import { Evaluation } from '../src/modules/assessments/domain/assessment';
import { ProjectSubmissionPort } from '../src/modules/projects/application/project-ports';
import { APPROVED_PROJECT_POLICY, PDF_MIME, PROJECT_DOCUMENT_LIMIT } from '../src/modules/projects/domain/approved-project-policy';
import { assessmentFixture } from './assessment-fixtures';
import { optionalMongoTestScope } from './integration-isolation';
import { projectDocx, projectPdf, projectPdfWithSize } from './project-file-fixtures';

const scope = optionalMongoTestScope(process.env.LETHICS_IDENTITY_TEST_URI, 'ops');
(scope ? describe : describe.skip)('Entregas con adaptadores reales de curso y archivos', () => {
  let app: INestApplication, connection: Connection, root: string, access: string, otherAccess: string;
  let pdf: Buffer;
  const user = new Types.ObjectId(), other = new Types.ObjectId(), course = new Types.ObjectId();
  const draft = new Types.ObjectId(), invalid = new Types.ObjectId();
  const progress = {
    completedModules: () => Promise.resolve({
      cursoId: course.toHexString(),
      modulosCompletados: Array.from({ length: 5 }, () => new Types.ObjectId().toHexString()),
    }),
  };

  @Global()
  @Module({ providers: [{ provide: getConnectionToken(), useFactory: () => connection }], exports: [getConnectionToken()] })
  class TemporaryConnectionModule {}

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lethics-project-files-http-'));
    const { db, client } = await scope!.open();
    connection = mongoose.createConnection().setClient(client);
    for (const name of ['cursos', 'usuarios', 'evaluaciones', 'intentos_evaluacion', 'entregas_proyecto']) await db.createCollection(name);
    const project = { instrucciones: 'Instrucciones sintéticas.', formatosPermitidos: ['PDF', 'DOCX'] };
    await db.collection('cursos').insertMany([
      { _id: course, estado: 'publicado', proyectoFinal: project },
      { _id: draft, estado: 'borrador', proyectoFinal: project },
      { _id: invalid, estado: 'publicado', proyectoFinal: { ...project, formatosPermitidos: ['ZIP'] } },
    ]);
    await db.collection('usuarios').insertMany([user, other].map((_id, i) => ({
      _id, nombre: 'Prueba', correo: `private-project-${i}@example.test`, rol: 'estudiante', verificadoEn: new Date(),
    })));
    const settings = {
      NODE_ENV: 'test', AUTH_HTTP_ENABLED: false, PROJECT_FILES_LOCAL_DIR: root,
      JWT_ACCESS_SECRET_BASE64: randomBytes(32).toString('base64'), JWT_ACCESS_ISSUER: 'project-files-test',
      JWT_ACCESS_AUDIENCE: 'project-files-test', JWT_ACCESS_TTL_SECONDS: 900,
      VERIFICATION_CODE_HMAC_KEY_BASE64: randomBytes(32).toString('base64'),
      RATE_LIMIT_HMAC_KEY_BASE64: randomBytes(32).toString('base64'),
      VERIFICATION_ACCOUNT_FAILURES_PER_HOUR: 20, VERIFICATION_ACCOUNT_EMISSIONS_PER_HOUR: 5,
    };
    const testing = await Test.createTestingModule({ imports: [
      TemporaryConnectionModule, ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => settings] }), AssessmentsModule,
    ] }).overrideProvider(AssessmentProgressPort).useValue(progress).compile();
    app = testing.createNestApplication();
    configureApp(app);
    await app.init();
    await connection.model('EntregaProyecto').createIndexes();
    await connection.model('IntentoEvaluacion').createIndexes();
    const tokens = app.get(AccessTokenService);
    access = tokens.sign(user.toHexString());
    otherAccess = tokens.sign(other.toHexString());
    pdf = await projectPdf();
  }, 20_000);

  afterAll(async () => {
    try { await app?.close(); }
    finally {
      try { await scope?.close(); }
      finally {
        try { await connection?.close(); }
        finally { if (root) await rm(root, { recursive: true, force: true }); }
      }
    }
  });

  const get = (path: string, token = access) => request(app.getHttpServer()).get('/api/v1/' + path).auth(token, { type: 'bearer' });
  const post = (courseId = course) => request(app.getHttpServer()).post(`/api/v1/cursos/${courseId}/entregas-proyecto`).auth(access, { type: 'bearer' });
  const send = (solicitudId: string, bytes: Buffer, links: string[] = []) => post().field('solicitudId', solicitudId)
    .field('evidencias', JSON.stringify(links.map((url) => ({ tipo: 'enlace', url }))))
    .attach('documento', bytes, { filename: 'nombre-del-cliente.exe', contentType: 'application/octet-stream' });

  it('publica la política, rechaza datos inválidos y conserva propiedad, idempotencia y cupos', async () => {
    expect((await get(`cursos/${course}/proyecto`).expect(200)).body.politica).toEqual(APPROVED_PROJECT_POLICY);
    await get(`cursos/${draft}/proyecto`).expect(404);
    await get(`cursos/${invalid}/proyecto`).expect(503);
    const exam = await connection.model<Evaluation>('Evaluacion').create(
      assessmentFixture({ cursoId: course, moduloId: null, tipo: 'examen_final' }),
    );
    const examPath = `evaluaciones/${exam._id}`, query = { cursoId: course.toHexString() };
    await get(examPath).query(query).expect(403);
    await post().send({ solicitudId: randomUUID(), evidencias: [{ tipo: 'enlace', url: 'https://github.com/example/repo' }] }).expect(400);
    await send(randomUUID(), pdf, ['https://github.com.example.test/repo']).expect(400);
    await send(randomUUID(), pdf, ['https://github.com/a', 'https://drive.google.com/a', 'https://docs.google.com/a', 'https://youtu.be/a']).expect(400);
    await send(randomUUID(), Buffer.from('not a document')).expect(400);
    await send(randomUUID(), Buffer.alloc(10_000_001)).expect(413);
    await post().field('solicitudId', randomUUID()).attach('documento', pdf, 'a.pdf').attach('documento', pdf, 'b.pdf').expect(400);
    await post(draft).field('solicitudId', randomUUID()).attach('documento', pdf, 'a.pdf').expect(404);
    expect(await readdir(root)).toEqual([]);

    const requestId = randomUUID();
    const fullSizePdf = projectPdfWithSize(pdf, PROJECT_DOCUMENT_LIMIT);
    const links = ['https://github.com/example/repo', 'https://drive.google.com/file/d/example/view', 'https://youtu.be/example'];
    const first = await send(requestId, fullSizePdf, links).expect(201);
    const path = `entregas-proyecto/${first.body.id}/documento`;
    expect(first.text).not.toMatch(/sha256|referencia|nombre-del-cliente/);
    expect(first.body.evidencias).toContainEqual({ tipo: 'archivo', nombre: 'proyecto.pdf', mime: PDF_MIME, bytes: fullSizePdf.length });
    const download = await get(path).buffer(true).parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => callback(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(Buffer.isBuffer(download.body) && fullSizePdf.equals(download.body)).toBe(true);
    expect(download.headers).toMatchObject({
      'content-disposition': 'attachment; filename="proyecto.pdf"',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    await get(path, otherAccess).expect(404);
    await get(examPath).query(query).expect(200);
    await send(requestId, projectDocx, links).expect(409);
    expect((await send(requestId, fullSizePdf, [...links].reverse()).expect(201)).body).toEqual(first.body);

    const second = await post().field('solicitudId', randomUUID()).attach('documento', projectDocx, 'a.docx').expect(201);
    expect(second.body.evidencias[0].nombre).toBe('proyecto.docx');
    const last = await Promise.all([send(randomUUID(), pdf), send(randomUUID(), pdf)]);
    expect(last.map((res) => res.status).sort()).toEqual([201, 403]);
    expect(await readdir(root)).toHaveLength(3);
    expect((await get(`cursos/${course}/entregas-proyecto`).expect(200)).body.items).toHaveLength(3);
    await send(randomUUID(), pdf).expect(403);
    await expect(app.get(ProjectSubmissionPort).hasValidSubmission(other.toHexString(), course.toHexString())).resolves.toBe(false);
    for (const name of await readdir(root)) await unlink(join(root, name));
    await get(examPath).query(query).expect(503);
    await get(path).expect(503);
  }, 30_000);
});
