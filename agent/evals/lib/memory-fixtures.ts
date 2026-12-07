/**
 * Made-up memory databases for the tests of `memory-store.ts` and the runner's
 * About you step. Not a test file itself. The tables come from the core's own
 * migrations, so the tests read what Sage writes.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

/** The repository root, for the migrations and the Zig sources. */
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** A new `app.db` with the topic tables, open for writing. */
export function memoryDb(prefix = "sage-memory-"): {
  db: DatabaseSync;
  path: string;
} {
  const path = join(mkdtempSync(join(tmpdir(), prefix)), "app.db");
  const db = new DatabaseSync(path);
  // The migrations add columns to dream_state, which an older one makes.
  db.exec("CREATE TABLE dream_state (slot INTEGER PRIMARY KEY);");
  for (const file of ["0028_topics.sql", "0029_topic_lines.sql"]) {
    db.exec(readFileSync(join(REPO_ROOT, "src", "schema", file), "utf8"));
  }
  return { db, path };
}

/** Adds a Dream topic, with one entry mention for each of `mentions`. */
export function addTopic(
  db: DatabaseSync,
  topic: {
    hidden?: boolean;
    id: number;
    kind?: string;
    mentions?: number;
    name: string;
    pinned?: boolean;
  }
): void {
  db.prepare(
    "INSERT INTO topic (id, kind, name, origin, pinned, hidden) VALUES (?, ?, ?, 'dream', ?, ?)"
  ).run(
    topic.id,
    topic.kind ?? "person",
    topic.name,
    topic.pinned === true ? 1 : 0,
    topic.hidden === true ? 1 : 0
  );
  for (let n = 1; n <= (topic.mentions ?? 0); n += 1) {
    db.prepare(
      "INSERT INTO topic_mention (topic_id, source_type, source_id, mentioned_on) VALUES (?, 'entry', ?, '2026-09-01')"
    ).run(topic.id, n);
  }
}

/** Adds a line to a page, or to About you when `topicId` is null. */
export function addLine(
  db: DatabaseSync,
  line: {
    hidden?: boolean;
    id: number;
    origin?: string;
    pinned?: boolean;
    /** The day each source said it. */
    saidOn?: string[];
    text: string;
    topicId: number | null;
    updatedAt?: string;
  }
): void {
  db.prepare(
    "INSERT INTO topic_line (id, topic_id, text, origin, pinned, hidden, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(
    line.id,
    line.topicId,
    line.text,
    line.origin ?? "dream",
    line.pinned === true ? 1 : 0,
    line.hidden === true ? 1 : 0,
    line.updatedAt ?? "2026-10-01T08:00:00.000Z"
  );
  for (const [n, day] of (line.saidOn ?? []).entries()) {
    db.prepare(
      "INSERT INTO topic_line_source (line_id, source_type, source_id, said_on, quote) VALUES (?, 'entry', ?, ?, 'quote')"
    ).run(line.id, n + 1, day);
  }
}
