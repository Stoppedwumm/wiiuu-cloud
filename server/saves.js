import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import * as tar from "tar";
const MAX = 128 * 1024 * 1024,
  EXPANDED_MAX = 512 * 1024 * 1024;
export function safeEntry(e) {
  return (
    ["File", "Directory"].includes(e.type) &&
    !e.path.startsWith("/") &&
    !e.path.split(/[\\/]/).includes("..") &&
    !e.path.includes("\\") &&
    (e.path.startsWith("bis/user/") ||
      e.path.startsWith("bis/system/save/") ||
      (e.path === "system/Profiles.json" && e.type === "File"))
  );
}
export class Saves {
  constructor(db) {
    this.db = db;
  }
  async upload(uid, gameId, dir, afterCapture = async () => {}) {
    const version = randomUUID(),
      file = path.join(dir, `${version}.tgz`);
    await mkdir(path.join(dir, "bis/user"), { recursive: true });
    await mkdir(path.join(dir, "bis/system/save"), { recursive: true });
    const paths = ["bis/user", "bis/system/save"];
    try {
      await stat(path.join(dir, "system/Profiles.json"));
      paths.push("system/Profiles.json");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    try {
      await tar.c(
        {
          gzip: true,
          file,
          cwd: dir,
          portable: true,
          noMtime: true,
          filter: (p, s) => s.isFile() || s.isDirectory(),
        },
        paths,
      );
      await afterCapture();
      if ((await stat(file)).size > MAX)
        throw new Error("Save exceeds 128 MiB compressed; local data retained");
      const bytes = await readFile(file),
        hash = createHash("sha256").update(bytes).digest("hex");
      // PostgreSQL commits the archive and metadata together in one atomic upsert.
      // A failure leaves the previous complete snapshot in place.
      return await this.db.save(uid, gameId, bytes, hash, version);
    } finally {
      await rm(file, { force: true });
    }
  }
  async restore(uid, gameId, dir) {
    const saved = await this.db.loadSave(uid, gameId);
    if (!saved) return;
    const data = saved.archive;
    if (
      data.length > MAX ||
      createHash("sha256").update(data).digest("hex") !== saved.sha256
    )
      throw new Error("Save integrity verification failed");
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "restore.tgz");
    await writeFile(file, data);
    try {
      let size = 0,
        count = 0,
        unsafe = false;
      await tar.t({
        file,
        onReadEntry: (e) => {
          size += e.size;
          count++;
          if (!safeEntry(e) || size > EXPANDED_MAX || count > 100000)
            unsafe = true;
        },
      });
      if (unsafe) throw new Error("Unsafe or oversized save archive");
      await tar.x({
        file,
        cwd: dir,
        strict: true,
        preserveOwner: false,
        noChmod: true,
      });
    } finally {
      await rm(file, { force: true });
    }
  }
}
