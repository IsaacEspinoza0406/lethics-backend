import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { CourseProject, ProjectCoursePort, ProjectOwner } from '../application/project-ports';
import { APPROVED_PROJECT_POLICY } from '../domain/approved-project-policy';
import { validText } from '../domain/project';

@Injectable()
export class PublishedProjectCourse extends ProjectCoursePort {
  constructor(@InjectConnection() private readonly connection: Connection) { super(); }

  async describe(owner: Readonly<ProjectOwner>): Promise<CourseProject | null> {
    const db = this.connection.db;
    if (this.connection.readyState !== 1 || !db ||
      !(await db.listCollections({ name: 'cursos' }, { nameOnly: true }).hasNext())) {
      throw new Error('Catálogo de cursos no disponible');
    }
    // Published courses have the same student visibility as the learning catalogue.
    const course = await db.collection('cursos').findOne(
      { _id: new Types.ObjectId(owner.cursoId), estado: 'publicado' },
      { projection: { proyectoFinal: 1 } },
    );
    if (!course) return null;
    const project = course.proyectoFinal as { instrucciones?: unknown; formatosPermitidos?: unknown } | undefined;
    const formats = project?.formatosPermitidos;
    if (!validText(project?.instrucciones, 20000) || !Array.isArray(formats) || !formats.length ||
      formats.some((format) => format !== 'PDF' && format !== 'DOCX')) {
      throw new Error('Contenido de proyecto incompatible');
    }
    return { cursoId: owner.cursoId, instrucciones: project.instrucciones, politica: APPROVED_PROJECT_POLICY };
  }
}
