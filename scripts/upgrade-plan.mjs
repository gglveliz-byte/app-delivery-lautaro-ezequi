// Utilidades puras para el actualizador de esquema de producción.
// Aplican TODAS las entradas del journal posteriores a la línea base (idx >= 7),
// sin tope fijo, y clasifican cada sentencia para ejecutarla de forma idempotente.

export const FIRST_UPGRADE_IDX = 7;

export function upgradeEntries(journalEntries) {
  return journalEntries.filter((entry) => Number.isInteger(entry.idx) && entry.idx >= FIRST_UPGRADE_IDX);
}

/** Quita comentarios y espacios iniciales para que la sentencia real quede al comienzo. */
export function stripLeadingComments(statement) {
  const lines = statement.trim().split(/\r?\n/);
  let i = 0;
  while (i < lines.length && (lines[i].trim() === "" || lines[i].trim().startsWith("--"))) i++;
  return lines.slice(i).join("\n").trim();
}

export function statementKind(statement) {
  const sql = stripLeadingComments(statement);
  if (/^CREATE TYPE\s+"[^"]+"\."([^"]+)"/i.test(sql)) return "create_type";
  if (/^CREATE TABLE\s+(?!IF NOT EXISTS)/i.test(sql)) return "create_table";
  if (/^ALTER TABLE\s+"[^"]+"\s+ADD COLUMN\s+(?!IF NOT EXISTS)/i.test(sql)) return "add_column";
  if (/^CREATE (?:UNIQUE )?INDEX\s+(?!IF NOT EXISTS)/i.test(sql)) return "create_index";
  if (/^ALTER TABLE\s+"[^"]+"\s+DROP CONSTRAINT\s+"[^"]+"/i.test(sql)) return "drop_constraint";
  if (/^ALTER TABLE\s+"[^"]+"\s+ADD CONSTRAINT\s+"[^"]+"/i.test(sql)) return "add_constraint";
  if (/^CREATE OR REPLACE FUNCTION\b/i.test(sql)) return "replace_function";
  if (/^CREATE FUNCTION\b/i.test(sql)) return "create_function";
  if (/^CREATE TRIGGER\b/i.test(sql)) return "create_trigger";
  if (/^ALTER TYPE\s+"[^"]+"\."[^"]+"\s+ADD VALUE\b/i.test(sql)) return "add_enum_value";
  return "other";
}

export function makeIdempotent(statement) {
  const sql = stripLeadingComments(statement);
  switch (statementKind(sql)) {
    case "create_table":
      return sql.replace(/^CREATE TABLE\s+/i, "CREATE TABLE IF NOT EXISTS ");
    case "add_column":
      return sql.replace(/^ALTER TABLE\s+("[^"]+")\s+ADD COLUMN\s+/i, "ALTER TABLE $1 ADD COLUMN IF NOT EXISTS ");
    case "create_index":
      return sql.replace(/^CREATE (UNIQUE )?INDEX\s+/i, "CREATE $1INDEX IF NOT EXISTS ");
    default:
      return sql;
  }
}

export function schemaObject(statement, kind) {
  const sql = stripLeadingComments(statement);
  if (kind === "create_type") {
    const m = /^CREATE TYPE\s+"([^"]+)"\."([^"]+)"/i.exec(sql);
    return m ? { schema: m[1], name: m[2] } : null;
  }
  if (kind === "add_enum_value") {
    const m = /^ALTER TYPE\s+"([^"]+)"\."([^"]+)"\s+ADD VALUE\s+(?:IF NOT EXISTS\s+)?'([^']+)'/i.exec(sql);
    return m ? { schema: m[1], name: m[2], value: m[3] } : null;
  }
  const m = /^ALTER TABLE\s+"([^"]+)"\s+(?:DROP|ADD) CONSTRAINT\s+"([^"]+)"/i.exec(sql);
  return m ? { table: m[1], name: m[2] } : null;
}
