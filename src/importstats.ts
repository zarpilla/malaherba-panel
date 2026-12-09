import { DatabaseSync } from "node:sqlite";
import { db, together } from "./db.ts";

// Once: what malaherbasoft/api had counted (its `comptadors`), into `counters`. It adds, so it is done only once, after
// nginx sends /api/e here and the old service is stopped: `node src/importstats.ts <estadistiques.sqlite>`.

db.exec("CREATE TABLE IF NOT EXISTS stats_imports (source TEXT PRIMARY KEY, at TEXT NOT NULL, rows INTEGER NOT NULL)");
const file = process.argv[2];
if (!file) throw new Error("which file? node src/importstats.ts <estadistiques.sqlite>");
const done = db.prepare("SELECT at FROM stats_imports WHERE source = 'malaherbasoft-api'").get() as { at: string } | undefined;
if (done) throw new Error(`already imported, on ${done.at}`);
const rows = new DatabaseSync(file, { readOnly: true }).prepare("SELECT dia, joc, ev, v, n FROM comptadors").all() as { dia: string; joc: string; ev: string; v: string; n: number }[];
// None: most likely its figures were still in the -wal file, that was not copied with it (2026-12-08). Nothing is marked.
if (!rows.length) throw new Error(`no rows in ${file}: copy its -wal file too, if there is one`);
// (the import of stats.ts makes the table, and nothing else is needed of it)
await import("./stats.ts");
together(() => {
  const add = db.prepare("INSERT INTO counters (day, game, origin, ev, v, n) VALUES (?, ?, '', ?, ?, ?) ON CONFLICT (day, game, origin, ev, v) DO UPDATE SET n = n + excluded.n");
  for (const r of rows) add.run(r.dia, r.joc, r.ev, r.v, r.n);
  db.prepare("INSERT INTO stats_imports (source, at, rows) VALUES ('malaherbasoft-api', ?, ?)").run(new Date().toISOString(), rows.length);
});
console.log(`[stats] ${rows.length} rows imported from ${file}`);
