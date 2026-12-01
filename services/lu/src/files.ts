/**
 * Files sent to Lu (a receipt's photo, a bank's CSV, a statement's PDF): kept on the data
 * volume beside the database (`lu-files/<id>`), what's known of each in `lu_file`. A chat's
 * message holds a file by reference (`{type: "lu_file"}`), so the transcript stays small; it's
 * read in again each time the model is asked.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What Lu takes, and how much of each: what Claude can read, at sizes it takes. */
export const KINDS: Record<string, { what: "image" | "pdf" | "text"; max: number }> = {
  "image/jpeg": { what: "image", max: 5 * 1024 * 1024 },
  "image/png": { what: "image", max: 5 * 1024 * 1024 },
  "image/gif": { what: "image", max: 5 * 1024 * 1024 },
  "image/webp": { what: "image", max: 5 * 1024 * 1024 },
  "application/pdf": { what: "pdf", max: 10 * 1024 * 1024 },
  "text/csv": { what: "text", max: 1024 * 1024 },
  "text/plain": { what: "text", max: 1024 * 1024 },
};

/** A file's type, from what was said and its name (browsers say little for a CSV). */
export function typeOf(given: string, name: string): string {
  const type = given.split(";")[0]!.trim().toLowerCase();
  if (KINDS[type]) return type;
  if (/\.csv$/i.test(name)) return "text/csv";
  if (/\.(txt|qfx|ofx)$/i.test(name)) return "text/plain";
  if (/\.pdf$/i.test(name)) return "application/pdf";
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  if (/\.png$/i.test(name)) return "image/png";
  return type || "application/octet-stream";
}

export class Files {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  write(id: string, bytes: Uint8Array): void {
    writeFileSync(join(this.dir, id), bytes);
  }

  read(id: string): Buffer {
    return readFileSync(join(this.dir, id));
  }

  remove(ids: string[]): void {
    for (const id of ids) rmSync(join(this.dir, id), { force: true });
  }
}
