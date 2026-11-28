import { Body, Controller, Get, Header, Param, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, Roles } from '../../auth/access-control';
import { ProjectsService } from '../application/projects.service';
import { APPROVED_PROJECT_POLICY, PROJECT_DOCUMENT_LIMIT } from '../domain/approved-project-policy';
import { EvidenceInput } from '../domain/project';
import { ProjectCourseParams, ProjectHistoryDto, ProjectSubmissionParams, SubmitProjectDto } from './project.dto';

@ApiTags('proyectos')
@ApiBearerAuth('access-token')
@ApiResponse({ status: 400, description: 'Entrada, evidencia, formato o tamaño inválidos.' })
@ApiResponse({ status: 401, description: 'Autenticación inválida.' })
@ApiResponse({ status: 403, description: 'Rol no permitido o límite de entregas agotado.' })
@ApiResponse({ status: 404, description: 'Proyecto o entrega no disponible para el estudiante.' })
@ApiResponse({ status: 503, description: 'Dependencias, política o almacenamiento no disponibles.' })
@Roles('estudiante')
@Controller()
export class ProjectsController {
  constructor(private readonly service: ProjectsService) {}
  @Get('cursos/:cursoId/proyecto') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Instrucciones y política autorizadas del proyecto del curso.' })
  @ApiOkResponse({ description: 'cursoId, instrucciones y política aprobada del proyecto.' })
  instructions(@CurrentUser() user: AuthenticatedUser, @Param() params: ProjectCourseParams) { return this.service.instructions(user.id, params.cursoId); }

  @Post('cursos/:cursoId/entregas-proyecto') @Header('Cache-Control', 'no-store')
  @UseInterceptors(FileInterceptor('documento', {
    limits: { fileSize: PROJECT_DOCUMENT_LIMIT, files: 1, fields: 2, parts: 3, fieldNameSize: 32, fieldSize: 12_288 },
  }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: {
    properties: {
      solicitudId: { type: 'string', maxLength: 128 },
      documento: { type: 'string', format: 'binary', description: 'Un PDF o DOCX de hasta 10000000 bytes.' },
      evidencias: { type: 'string', description: 'Lista JSON de hasta 3 objetos de tipo enlace.' },
    },
    required: ['solicitudId', 'documento'],
    type: 'object',
  } })
  @ApiOperation({ summary: 'Registrar una entrega con un documento obligatorio y enlaces opcionales.',
    description: 'Repetir solicitudId con el mismo documento y enlaces recupera la entrega original. Cambiar su contenido produce 409.' })
  @ApiCreatedResponse({ description: 'Entrega registrada. No expone referencias privadas ni hashes.' })
  @ApiResponse({ status: 409, description: 'solicitudId ya usado para otra entrega.' })
  @ApiResponse({ status: 413, description: 'Documento demasiado grande.' })
  submit(@CurrentUser() user: AuthenticatedUser, @Param() params: ProjectCourseParams, @Body() body: SubmitProjectDto,
    @UploadedFile() document?: { buffer: Buffer }) {
    return this.service.submit(user.id, params.cursoId, { solicitudId: body.solicitudId, evidencias: body.evidencias as EvidenceInput[] }, document?.buffer);
  }
  @Get('cursos/:cursoId/entregas-proyecto') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Historial propio por curso, fecha descendente y paginación.' })
  @ApiOkResponse({ description: 'items, pagina, limite y hayMas; solo entregas del usuario autenticado.' })
  history(@CurrentUser() user: AuthenticatedUser, @Param() params: ProjectCourseParams, @Query() page: ProjectHistoryDto) { return this.service.history(user.id, params.cursoId, page); }

  @Get('entregas-proyecto/:entregaId/documento')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: 'Descargar el documento de una entrega propia.' })
  @ApiOkResponse({ content: Object.fromEntries(APPROVED_PROJECT_POLICY.formatosArchivo.map(
    (mime) => [mime, { schema: { type: 'string', format: 'binary' } }],
  )) })
  async download(@CurrentUser() user: AuthenticatedUser, @Param() params: ProjectSubmissionParams) {
    const document = await this.service.download(user.id, params.entregaId);
    return new StreamableFile(document.bytes, {
      type: document.mime, disposition: `attachment; filename="${document.nombre}"`,
    });
  }

  @Get('entregas-proyecto/:entregaId') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Detalle público de una entrega propia.' })
  @ApiOkResponse({ description: 'id, cursoId, solicitudId, estado, fechaEntrega y evidencias; sin usuarioId ni referencias de almacenamiento.' })
  get(@CurrentUser() user: AuthenticatedUser, @Param() params: ProjectSubmissionParams) { return this.service.get(user.id, params.entregaId); }
}
