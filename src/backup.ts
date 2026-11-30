import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// A copy of the database, while the panel runs: `node src/backup.ts`. BACKUP_DIR, the last BACKUP_KEEP (14). To go back to
// one: stop the panel, put it in the place of panel.db and take panel.db-wal and panel.db-shm away.

const data = path.resolve(import.meta.dirname, "../data");
const DB = process.env.DB_FILE || path.join(data, "panel.db");
const BACKUPS = process.env.BACKUP_DIR || path.join(data, "backups");
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);

mkdirSync(BACKUPS, { recursive: true });
const file = `panel-${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}.db`;
const part = path.join(BACKUPS, `.${file}`);
new DatabaseSync(DB, { readOnly: true }).prepare("VACUUM INTO ?").run(part);
const ok = new DatabaseSync(part, { readOnly: true }).prepare("PRAGMA integrity_check").get() as { integrity_check: string };
if (ok.integrity_check !== "ok") throw new Error("the copy is not well");
renameSync(part, path.join(BACKUPS, file));
for (const old of readdirSync(BACKUPS).filter((f) => /^panel-\d{8}-\d{6}\.db$/.test(f)).sort().slice(0, -keep)) rmSync(path.join(BACKUPS, old));
console.log(`[backup] ${path.join(BACKUPS, file)}`);
