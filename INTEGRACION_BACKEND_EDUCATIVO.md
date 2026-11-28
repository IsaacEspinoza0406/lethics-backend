# Integración del backend educativo

Guía de los contratos implementados entre evaluaciones, proyectos y los futuros módulos de cursos/progreso. Backend B ya aportó datos académicos privados y un cargador de MongoDB; todavía no existen módulos NestJS de cursos o progreso en esta rama. Las fixtures demuestran el contrato, no una integración real con dichos servicios. La [guía del cargador](scripts/learning-content/README.md) documenta la adaptación del contenido y sus límites de seguridad.

## Responsabilidades y dependencias

- Backend A mantiene identidad/seguridad, evaluaciones, intentos, examen y entregas. Calcula resultados y aplica propiedad, idempotencia y límites.
- Backend B mantiene cursos, módulos, lecciones, flashcards, simuladores/IA, progreso y actividad. Verifica relaciones educativas y finalización de los módulos; decide cómo incorporar los resultados al progreso global.
- Frontend consume HTTP con la identidad autenticada. No decide rol, porcentaje, aprobación, progreso o validez de una entrega.
- El almacenamiento privado local de documentos se habilita en desarrollo con un directorio explícito. Producción requiere su propio adaptador.

Dependencia actual: [AssessmentsModule](src/modules/assessments/assessments.module.ts) importa [ProjectsModule](src/modules/projects/projects.module.ts), que exporta el puerto de consulta de entregas. Projects no importa Assessments. Ambos reutilizan la autenticación global. El adaptador de proyectos lee el catálogo compartido `cursos` en modo de solo lectura y filtra cursos publicados. La evaluación consulta el progreso mediante su puerto.

## Contratos reales

Los identificadores de documentos y referencias son ObjectId en MongoDB y cadenas hexadecimales canónicas de 24 caracteres en estos contratos. Los IDs internos de preguntas/opciones son cadenas estables dentro de cada versión. Los adaptadores reciben identidad y referencias resueltas por el servidor.

### Disponibilidad y progreso

[AssessmentContextPort](src/modules/assessments/application/assessment-context.ts) expone:

- `isAvailable(context: Readonly<AssessmentContext>): Promise<boolean>`.
- `finalExamEligibility(context: Readonly<FinalExamContext>): Promise<FinalExamEligibility>`. Tiene implementación predeterminada que rechaza finales sin integración.

```typescript
interface AssessmentContext {
  usuarioId: string;
  evaluacionId: string;
  cursoId: string;
  moduloId: string;
  version: number;
}
type FinalExamContext = Omit<AssessmentContext, 'moduloId'> & { moduloId: null };
interface FinalExamEligibility {
  cursoId: string;
  modulosCompletados: readonly string[];
  proyectoEntregado: boolean;
}
```

La composición real [ProjectAssessmentContext](src/modules/assessments/application/project-assessment-context.ts) delega en **AssessmentProgressPort**:

- `isQuizAvailable(context: Readonly<AssessmentContext>): Promise<boolean>`.
- `completedModules(context: Readonly<FinalExamContext>): Promise<{ cursoId: string; modulosCompletados: readonly string[] }>`.

Backend B debe acreditar existencia y pertenencia módulo/curso, disponibilidad para ese estudiante y los IDs distintos de los módulos realmente completados del mismo curso. No basta un contador ni una lista del cliente. Una lista parcial válida representa requisitos incompletos; un fallo de lectura debe lanzar error, nunca devolver datos inventados o una aprobación por defecto.

El puente obtiene `proyectoEntregado` desde ProjectSubmissionPort, no desde progreso ni desde HTTP. Conservar esta composición al conectar Backend B. El proveedor actual UnintegratedAssessmentProgress devuelve 503 para cuestionarios y finales; no se sustituye con fixtures en producción.

### Instrucciones y política del proyecto

[ProjectCoursePort](src/modules/projects/application/project-ports.ts) define `describe(owner: Readonly<ProjectOwner>): Promise<CourseProject | null>`.

```typescript
interface ProjectOwner { usuarioId: string; cursoId: string }
interface CourseProject {
  cursoId: string;
  instrucciones: string;
  politica: ProjectPolicy;
}
interface ProjectPolicy {
  archivoObligatorio?: boolean;
  maxEntregas: number;
  maxEnlaces: number;
  hostsEnlace: readonly string[];
  maxArchivos: number;
  formatosArchivo: readonly string[];
  maxArchivoBytes: number;
}
```

El adaptador [PublishedProjectCourse](src/modules/projects/infrastructure/published-project-course.ts) lee `cursos.proyectoFinal` de cursos publicados. Usa las instrucciones del catálogo y comprueba el formato de los datos estructurados. El código aplica la [política aprobada](src/modules/projects/domain/approved-project-policy.ts) sin interpretar las instrucciones como configuración. Un curso inexistente o en borrador devuelve 404 en HTTP. Un catálogo sin preparar o incompatible devuelve 503.

**Política definitiva.** Cada entrega exige exactamente un PDF o DOCX de hasta **10 000 000 bytes**, hasta tres enlaces HTTPS y un máximo de tres entregas por proyecto y estudiante, incluida la primera. Las reentregas conservan el historial. Las evidencias adicionales se envían únicamente mediante enlaces.

La [configuración de hosts](src/config/project-evidence-hosts.ts) admite únicamente esta lista exacta:

| Host | Uso |
|---|---|
| `github.com` | Repositorios y enlaces permanentes a archivos de GitHub. |
| `drive.google.com` | Archivos y carpetas de Google Drive. |
| `docs.google.com` | Enlaces compartidos a Documentos, Hojas de cálculo y Presentaciones de Google. |
| `youtube.com`, `www.youtube.com` | Enlaces normales a videos de YouTube. |
| `youtu.be` | Enlaces cortos oficiales de YouTube. |

Referencias: [GitHub](https://docs.github.com/en/repositories/working-with-files/using-files/getting-permanent-links-to-files), [Google Drive](https://support.google.com/drive/answer/2375091), [Documentos de Google](https://support.google.com/a/users/answer/13004062), [YouTube](https://support.google.com/youtube/answer/57741) y [enlaces cortos de YouTube](https://blog.youtube/news-and-events/make-way-for-youtube-links/).

### Documentos y evidencia

`POST /cursos/:cursoId/entregas-proyecto` acepta `multipart/form-data` con estos campos:

| Campo | Tipo | Requisito |
|---|---|---|
| `solicitudId` | Texto | Obligatorio. Reusar solo si se repiten exactamente el documento y los enlaces. |
| `documento` | Archivo | Obligatorio. Un PDF o DOCX. |
| `evidencias` | Texto JSON | Opcional. Arreglo de hasta tres objetos `{"tipo":"enlace","url":"https://github.com/organizacion/proyecto"}`. |

El backend determina el MIME por el contenido. Comprueba la cabecera, las referencias y la estructura de páginas del PDF. Para DOCX comprueba el paquete ZIP, CRC, XML y los metadatos y relaciones de Word Open XML, con límites sobre el contenido expandido y sin procesar DTD ni resolver referencias externas. La comprobación es estructural. El servidor entrega los documentos como adjuntos.

El [puerto de archivos](src/modules/projects/application/project-ports.ts) almacena, recupera y verifica un documento por propietario, curso y referencia opaca. La implementación local guarda fuera de MongoDB y de la raíz pública. El nombre de archivo proporcionado por el estudiante no se usa como ruta. El historial y el detalle omiten referencias privadas y hashes. `GET /entregas-proyecto/:entregaId/documento` requiere autenticación, rol de estudiante y propiedad de la entrega. Una descarga ajena devuelve 404.

**Enlaces.** Se aceptan URLs HTTPS con host exacto y puerto predeterminado. Se rechazan credenciales, IP literales, autoridades ambiguas y fragmentos según el contrato de URL existente. El backend guarda la URL como referencia. No consulta DNS, sigue redirecciones ni solicita contenido, vistas previas o comprobaciones de disponibilidad. Si se incorpora esa capacidad, el cliente saliente tendrá que controlar cada salto, resolver A/AAAA, rechazar todas las direcciones no públicas, conectar a la IP pública validada manteniendo TLS y validación de nombre, y repetir el control por redirección para evitar DNS rebinding. Mantener restricciones de salida. [Guía SSRF de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

### Almacenamiento local

Configura `PROJECT_FILES_LOCAL_DIR` con la ruta absoluta a un directorio privado, persistente, existente y fuera del checkout y de toda raíz servida por HTTP. En Linux debe pertenecer a la cuenta del backend con permisos equivalentes a `0700`. Los archivos se crean con `0600`. En Windows, prepara y verifica la ACL para limitar el acceso a la cuenta del backend y a los administradores autorizados. Usa un volumen local que permita enlaces duros y comparte el mismo volumen entre procesos que atiendan una misma base de desarrollo. Producción no admite este directorio. La evaluación de S3 o R2 queda fuera de este cambio.

El servidor valida el documento antes de escribir, usa un temporal privado y publica de forma atómica sin sobrescribir. La escritura del archivo sucede antes de confirmar la transacción MongoDB. Si falla el almacenamiento, se aborta el registro. Si el proceso cae o el resultado del commit de MongoDB es incierto, puede quedar un temporal o un binario privado sin entrega asociada. El mismo envío se puede reintentar con la misma clave y los archivos sin entrega no son descargables. Para reconciliar, detén escritores, respalda MongoDB y el directorio, contrasta las claves con todos los registros de la base y revisa los candidatos antes de eliminarlos. Los temporales empiezan por `.upload-` y los binarios usan SHA-256 del JSON `[usuarioId, cursoId, referencia]` con IDs de MongoDB en hexadecimal. Nunca borres un binario tras un commit de resultado incierto sin comprobar sus referencias.

### Consultas que Backend A exporta

- [ProjectSubmissionPort](src/modules/projects/application/project-ports.ts): `hasValidSubmission(usuarioId: string, cursoId: string): Promise<boolean>`, exportado por ProjectsModule. Comprueba una entrega propia que cumple la política y verifica la existencia e integridad del documento almacenado. No exige aprobación docente ni consulta enlaces remotos.
- [AssessmentResultsPort](src/modules/assessments/application/assessment-context.ts), exportado por AssessmentsModule y provisto por AssessmentsService, ofrece `hasPassedFinalExam(usuarioId: string, cursoId: string): Promise<boolean>` y `quizResults(usuarioId: string, cursoId: string): Promise<QuizResult[]>`. La consulta del examen final conserva su implementación y contrato existentes. Ninguna operación modifica progreso.

`false` significa ausencia de entrega/aprobación, no fallo de dependencia. Las fallas se propagan y terminan en 503 sanitizado cuando se atiende HTTP. Son consultas internas para consumidores confiables: el llamador debe usar identidad autorizada y validar pertenencia de recursos.

#### Resultados de cuestionarios para progreso

```typescript
interface QuizResult { moduloId: string; aprobado: boolean }
// AssessmentResultsPort:
quizResults(usuarioId: string, cursoId: string): Promise<QuizResult[]>;
```

La consulta devuelve un resultado por módulo con al menos un intento completo y coherente del estudiante/curso. `aprobado` es verdadero si algún intento válido alcanzó el 70%, incluso en otra versión histórica; un reprobado posterior no elimina esa aprobación. Si todos reprobaron, el módulo aparece con `aprobado: false`. La presencia del módulo acredita presentación; Backend B puede usarla para la regla de la lección 10, sin confundirla con aprobación del módulo ni finalización del curso.

`[]` significa que no existen intentos válidos para esos IDs. MongoDB desconectado, colecciones sin preparar o errores de lectura/cierre del cursor producen ServiceUnavailableException (503); no se convierten en lista vacía ni se entregan resultados parciales. IDs inválidos producen BadRequestException (400).

La lectura filtra estudiante y curso, enlaza cada intento con su evaluación histórica de tipo cuestionario y comprueba coincidencia de curso, módulo y versión. Reutiliza la validación del historial y el motor existente para verificar respuestas completas, IDs/opciones, cantidad de aciertos y resultado persistido, sin escribir ni recalificar los documentos. Se excluyen intentos incompletos, inconsistentes o huérfanos y exámenes finales, incluso si un documento inválido declara un módulo. No se exige disponibilidad/publicación actual ni se consulta progreso: la evidencia histórica permanece independiente del desbloqueo actual.

Solo se devuelven `moduloId` y `aprobado`, ordenados por ID de módulo, no por orden pedagógico. No salen preguntas, respuestas, porcentajes, IDs de intentos o claves correctas. La consulta recorre el historial mediante cursor y mantiene en memoria únicamente el resumen por módulo. Su coste crece con los intentos: medir consultas e índices antes de optimizar en producción; este incremento no instala índices.

Backend B debe inyectar el puerto importando AssessmentsModule en el consumidor autorizado y usar el ID validado del estudiante. Debe comprobar curso/módulo y permisos desde sus propios servicios. La existencia del puerto no conecta automáticamente proveedores de progreso, no publica un endpoint y no habilita el examen. Al integrar progreso, conservar el cableado acíclico descrito abajo; no importar mutuamente los módulos completos. Los dobles de pruebas o implementaciones externas de AssessmentResultsPort deben incorporar el método nuevo.

## Cableado NestJS y ejemplo de consumo

Los puertos son clases abstractas y sus tokens de inyección son esas clases. Para conectar el progreso real, sustituir el proveedor de AssessmentProgressPort en AssessmentsModule. Los adaptadores de curso y de archivo local se registran en ProjectsModule. Registrar otro proveedor solo en AppModule no reemplaza automáticamente los proveedores locales de esos módulos. No usar `overrideProvider` fuera de las pruebas.

No importar el módulo educativo completo en Assessments si aquel ya importa Assessments para consultar resultados: se formaría un ciclo. Separar adaptadores/servicios de lectura de Backend B de los consumidores de resultados o utilizar un módulo de composición acíclico. Acordar el cableado tras revisar sus módulos reales; no crear copias de sus modelos ni recurrir a `forwardRef` para ocultar un diseño circular.

Ejemplo de consumidor interno en un futuro archivo dentro de `src/integration/`; el módulo que lo declare debe importar AssessmentsModule y ProjectsModule:

```typescript
import { Injectable } from '@nestjs/common';
import { AuthenticatedUser } from '../modules/auth/access-control';
import { AssessmentResultsPort } from '../modules/assessments/application/assessment-context';
import { ProjectSubmissionPort } from '../modules/projects/application/project-ports';

@Injectable()
export class StudentCourseResults {
  constructor(
    private readonly assessments: AssessmentResultsPort,
    private readonly projects: ProjectSubmissionPort,
  ) {}

  async read(user: Readonly<AuthenticatedUser>, cursoId: string) {
    const [cuestionarios, examenAprobado, proyectoEntregado] = await Promise.all([
      this.assessments.quizResults(user.id, cursoId),
      this.assessments.hasPassedFinalExam(user.id, cursoId),
      this.projects.hasValidSubmission(user.id, cursoId),
    ]);
    return { cuestionarios, examenAprobado, proyectoEntregado };
  }
}
```

Este ejemplo no implementa progreso ni publica un endpoint. Un controlador privado debe reutilizar [CurrentUser y Roles](src/modules/auth/access-control.ts), exigir estudiante y validar el curso/propiedad; nunca tomar usuarioId del body. [AccessControlModule](src/modules/auth/access-control.module.ts) instala JwtAuthGuard y RolesGuard globales en la aplicación principal. Public omite ambos: no aplicarlo a rutas educativas privadas. JWT emitidos pueden seguir válidos hasta expirar tras logout/reset; no hay revocación inmediata nueva.

## Reglas y contratos HTTP

Solo evaluaciones publicadas; preguntas/opciones embebidas sin opcionCorrectaId en respuestas públicas. Corrección en servidor y aprobación desde 70%. Todas las preguntas deben contestarse; esta fue una decisión provisional del equipo que debe confirmarse posteriormente. Cuestionarios admiten nuevos intentos ilimitados.

El examen exige cinco módulos distintos completados y entrega válida, sin aprobación docente adicional. Máximo tres intentos por estudiante/curso, incluso entre versiones. Aprobar no impide usar los cupos restantes. La finalización global del curso corresponde a Backend B.

Las rutas usan `/api/v1`, Bearer JWT, rol estudiante, DTO estricto y no-store:

- GET `/evaluaciones?moduloId=...`: cuestionarios. GET `/evaluaciones?tipo=examen_final&cursoId=...`: finales elegibles; sin elegibilidad/cupos se excluyen del listado.
- GET `/evaluaciones/:evaluacionId` y POST `/evaluaciones/:evaluacionId/intentos`: finales exigen `?cursoId=...` coincidente. Body de envío: `version`, `solicitudId`, `respuestas: [{preguntaId, opcionId}]`.
- GET `/intentos-evaluacion`: historial propio, filtros opcionales cursoId/moduloId/evaluacionId y orden fecha_desc/fecha_asc/porcentaje_desc/porcentaje_asc. GET `/intentos-evaluacion/:intentoId`: resultado propio.
- GET `/cursos/:cursoId/proyecto`: instrucciones y política. POST `/cursos/:cursoId/entregas-proyecto`: recepción multipart de un documento y enlaces opcionales.
- GET `/cursos/:cursoId/entregas-proyecto`: historial propio. GET `/entregas-proyecto/:entregaId`: entrega propia. GET `/entregas-proyecto/:entregaId/documento`: descarga autenticada.

Paginación: pagina predeterminada 1, máximo 10000; limite predeterminado 20, máximo 50. Intentos y entregas devuelven items/pagina/limite/hayMas; listado de evaluaciones devuelve items/pagina/limite. Creación y replay idéntico devuelven 201. Nuevo solicitudId representa nuevo envío sujeto al límite correspondiente; mismo identificador con otro curso/evaluación/versión/contenido produce 409. El orden de evidencias/respuestas se canonicaliza.

Errores: 400 entrada/evidencia inválida o cursoId requerido ausente; 401 autenticación inválida; 403 rol no permitido, requisitos de examen incompletos o cupos agotados; 404 evaluación/curso no disponible o recurso ajeno/inexistente; 409 conflicto de versión/idempotencia; 503 dependencia, política, MongoDB o índice no preparado. `isQuizAvailable=false` produce 404/exclusión. Los adaptadores pueden denegar explícitamente acceso mediante excepciones HTTP apropiadas; no deben convertir una falla en permiso o datos negativos aparentes.

Historial y replay de un resultado propio ya confirmado no exigen recuperar elegibilidad actual ni consumen cupos: no vuelven a presentar preguntas o registrar otro resultado. No aceptar rol, nota, progreso o validez enviados por el cliente. CORS y confianza en proxies permanecen deshabilitados; coordinar frontend/HTTPS/Origin antes del despliegue, sin recomendar localStorage para tokens.

## Persistencia y operación

Se mantienen evaluaciones, intentos_evaluacion y entregas_proyecto, con referencias ObjectId a usuarios/cursos/módulos. El progreso se consulta mediante puerto: no hay relación directa ni escritura desde A hacia progreso_curso. Las versiones e históricos son append-only por los modelos; MongoDB no impone claves foráneas ni protege contra operadores privilegiados que eludan Mongoose.

autoCreate/autoIndex están deshabilitados. Preparar colecciones e índices solo con autorización, respaldo y revisión de datos/duplicados antes de habilitar escritores:

- intentos_evaluacion: usuarioId_1_solicitudId_1, único `{usuarioId:1, solicitudId:1}`, collation simple; también usuarioId_1_fecha_-1 para historial.
- entregas_proyecto: usuarioId_1_solicitudId_1, único `{usuarioId:1, solicitudId:1}`, collation simple.

Las escrituras inspeccionan los índices únicos en lectura y rechazan ausencia, hidden, sparse, partial o incompatibilidad. No usan syncIndexes ni instalan índices. El instalador de identidad no los administra. No eliminar documentos/índices incompatibles para resolver una instalación. Esta guía no certifica la base real ni ejecuta migraciones.

El límite concurrente usa transacciones snapshot/majority, conteo persistido y _id ObjectId derivado del estudiante/curso/cupo; no mutex en memoria. Todos los escritores deben respetar ese protocolo y conservar históricos. Borrados, restauraciones selectivas o cambios concurrentes de política requieren coordinación operativa. El archivo local y MongoDB no comparten una transacción distribuida. El adaptador de escritura es idempotente y el procedimiento de reconciliación se describe en Almacenamiento local.

## Pasos para integrar y validar

1. Revisar las versiones reales de cursos/progreso de Backend B y su aprobación antes de acordar adaptadores. La referencia local inspeccionada origin/feat/learning-content apuntaba a 40c3c2b y solo contenía la base antigua de identidad; no demuestra el estado actual de GitHub. No se realizó fetch ni cambio de rama.
2. Confirmar datos ObjectId, pertenencia curso/módulo, identidad autorizada y fuente de política. Comprobar publicación y versionado. Para entregas rige la política aprobada descrita arriba.
3. Implementar adaptadores reales en los límites acordados, configurar proveedores acíclicos y mantener bloqueados los servicios ausentes. No conectar directamente modelos de A desde Backend B ni recrear cursos/progreso en A.
4. Preparar las colecciones/índices en un entorno autorizado. Para pruebas usar exclusivamente los helpers [MongoDB/Redis aislados](test/integration-isolation.ts), no la base de aplicación ni cuotas compartidas.
5. Reutilizar [evaluaciones](test/assessments.integration.spec.ts) y [entregas](test/projects.integration.spec.ts): cubren elegibilidad, publicación, 70%, límites, versiones, replay, concurrencia, privacidad, MongoDB fallido y puente A2 con entrega persistida. La [integración de documentos](test/project-files.integration.spec.ts) usa los adaptadores reales de catálogo y almacenamiento local, con progreso de prueba.
6. Con cambios de código, ejecutar `npm.cmd run build`, `npm.cmd run lint` y una regresión final `node scripts/mailpit.cjs suite`. El [runner](scripts/mailpit.cjs) habilita integraciones y detectOpenHandles; requiere MongoDB replica set, Redis, Docker y OpenSSL según [README](README.md). MongoDB usa bases UUID propias, Redis namespace exclusivo/TTL y Mailpit proyecto temporal sin correo real. Comprobar cero omisiones, recursos abiertos y limpieza; no FLUSH ni borrados de datos compartidos.

La integración de progreso de Backend B, la conexión del frontend y el almacenamiento de producción se validan por separado.
