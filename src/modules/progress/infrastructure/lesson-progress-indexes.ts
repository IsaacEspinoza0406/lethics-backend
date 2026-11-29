import { Db } from 'mongodb';

/** Read-only capability check of an exact, complete unique index. */
export async function hasUniqueIndex(db: Db, collection: string, fields: readonly string[]): Promise<boolean> {
  const indexes = await db.collection(collection).listIndexes().toArray();
  return indexes.some((i) => i.unique === true && i.hidden !== true && !i.sparse && !i.partialFilterExpression &&
    Object.keys(i.key).join(',') === fields.join(',') && fields.every((field) => i.key[field] === 1) && (!i.collation || i.collation.locale === 'simple'));
}

/** Without this unique index a student could end up with two records per lesson. */
export const hasLessonProgressUniqueness = (db: Db): Promise<boolean> => hasUniqueIndex(db, 'progreso_leccion', ['usuarioId', 'leccionId']);
