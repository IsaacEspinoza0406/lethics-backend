import { Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthenticatedUser, CurrentUser, Roles } from '../../auth/access-control';
import { FeedbackService } from '../application/feedback.service';
import { AnswerParams } from './simulators.dto';

const feedback = 'respuestaId, estado (procesando, completada o error), analisis, modelo y generadoEn';

@ApiTags('simuladores')
@ApiBearerAuth('access-token')
@ApiResponse({ status: 400, description: 'Identificador inválido.' })
@ApiResponse({ status: 401, description: 'Autenticación no válida.' })
@ApiResponse({ status: 403, description: 'Rol no permitido, módulo no disponible o límite de retroalimentaciones agotado.' })
@ApiResponse({ status: 404, description: 'Respuesta ajena o inexistente, caso inactivo o respuesta sin retroalimentación.' })
@ApiResponse({ status: 503, description: 'IA no disponible o con error, MongoDB, almacenamiento sin preparar o datos incompatibles.' })
@Roles('estudiante')
@Controller('respuestas-simulador/:respuestaId/retroalimentacion')
export class FeedbackController {
  constructor(private readonly service: FeedbackService) {}

  @Post() @HttpCode(200) @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Pide la retroalimentación de una respuesta propia.', description: 'Es cualitativa, generada por IA y sin calificación. La respuesta del estudiante se envía al proveedor (Gemini). Una ya completada se devuelve sin generarla de nuevo. Máximo tres por caso y cinco intentos cada treinta minutos.' })
  @ApiOkResponse({ description: `${feedback}.` })
  @ApiResponse({ status: 409, description: 'Ya se está generando, el caso cambió o no ofrece IA.' })
  @ApiResponse({ status: 429, description: 'Demasiados intentos en poco tiempo.' })
  request(@CurrentUser() user: AuthenticatedUser, @Param() params: AnswerParams) { return this.service.request(user.id, params.respuestaId); }

  @Get() @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Consulta la retroalimentación de una respuesta propia.' })
  @ApiOkResponse({ description: `${feedback}.` })
  get(@CurrentUser() user: AuthenticatedUser, @Param() params: AnswerParams) { return this.service.get(user.id, params.respuestaId); }
}
