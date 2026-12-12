import { readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { game, romFilename } from "./schema.js";

export class Catalog {
  constructor(db, directory = process.env.GAMES_DIR || "/srv/wiiuu/games") {
    this.db = db;
    this.directory = directory;
    this.files = new Set();
    this.scannedAt = 0;
    this.pending = null;
  }
  sync() {
    if (this.pending) return this.pending;
    if (this.scannedAt && Date.now() - this.scannedAt < 5000)
      return Promise.resolve();
    this.pending = this.scan().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }
  async scan() {
    const entries = await readdir(this.directory, { withFileTypes: true });
    const files = new Set(
      entries
        .filter(
          (entry) =>
            entry.isFile() && romFilename.safeParse(entry.name).success,
        )
        .map((entry) => entry.name),
    );
    await this.db.transaction(async (tx) => {
      const existing = new Set(
        (await tx.list("games")).map((row) => row.data.rom),
      );
      for (const filename of [...files].sort()) {
        if (existing.has(filename)) continue;
        const stem = filename.replace(/\.(nsp|xci|nro)$/i, "");
        const title =
          stem
            .replace(/\[(?:[0-9a-f]{16}|v\d+(?:\.\d+)*)\]/gi, " ")
            .replace(/\s+/g, " ")
            .trim() || stem;
        // Stable IDs keep saves linked across rescans and controller restarts.
        const id =
          "auto-" + createHash("sha256").update(filename).digest("hex");
        await tx.create(
          `games/${id}`,
          game.parse({ title: title.slice(0, 120), rom: filename }),
        );
      }
    });
    // Publish only successful scans; a filesystem/DB failure must be retried.
    this.files = files;
    this.scannedAt = Date.now();
  }
  async available() {
    await this.sync();
    return (await this.db.list("games")).filter(
      ({ data }) => data.enabled && this.files.has(data.rom),
    );
  }
}
