import { createHash } from "node:crypto";
import {
  readdir,
  lstat,
  mkdir,
  mkdtemp,
  copyFile,
  chmod,
  writeFile,
  rename,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./schema.js";

const ncaName = /^([0-9a-f]{32})(?:\.cnmt)?\.nca$/i;
const preparing = new Map();
async function entries(directory) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return [];
    throw error;
  }
}
async function regularFile(filename) {
  try {
    const stat = await lstat(filename, { bigint: true });
    return stat.isFile() && stat.size > 0n ? stat : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
async function archives(directory) {
  const result = [];
  for (const entry of await entries(directory)) {
    const match = ncaName.exec(entry.name);
    if (!match) continue;
    let source = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const parts = await entries(source);
      if (parts.some((part) => part.name !== "00"))
        throw new HttpError(
          503,
          "Multi-part firmware NCAs are unsupported; combine the parts or install firmware in Ryujinx first",
        );
      source = path.join(source, "00");
    } else if (!entry.isFile()) continue;
    const stat = await regularFile(source);
    if (!stat)
      throw new HttpError(
        503,
        `Firmware NCA is empty, missing or not a regular file: ${entry.name}`,
      );
    result.push({
      id: match[1].toLowerCase(),
      source,
      size: String(stat.size),
      mtime: String(stat.mtimeNs),
    });
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}
async function layout(base) {
  // Accept a Ryujinx data root, bis/system, Contents itself, or a raw dump.
  for (const contents of [
    path.join(base, "Contents"),
    path.join(base, "bis/system/Contents"),
    base,
  ]) {
    const found = await archives(path.join(contents, "registered"));
    if (found.length) {
      const canonical = found.every(
        (record) =>
          path.basename(record.source) === "00" &&
          path.basename(path.dirname(record.source)) === `${record.id}.nca`,
      );
      return canonical ? { contents } : { archives: found };
    }
  }
  const found = await archives(base);
  return found.length ? { archives: found } : null;
}
async function discover(root) {
  const direct = await layout(root);
  if (direct) return direct;
  const candidates = [];
  for (const entry of await entries(root)) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const found = await layout(path.join(root, entry.name));
    if (found) candidates.push(found);
  }
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1)
    throw new HttpError(
      503,
      "Multiple firmware folders found. Set FIRMWARE_DIR to the specific version directory and recreate the API",
    );
  throw new HttpError(
    503,
    "No usable firmware found in FIRMWARE_DIR. Supply installed Contents/registered or an extracted folder of .nca files (one version); a ZIP alone is not sufficient",
  );
}

// Ryujinx's installer stores each NCA as registered/<ID>.nca/00. Normalize
// extracted dumps once into an immutable shared cache, leaving originals intact.
// This arranges files; the emulator still checks keys and NCA compatibility.
export async function firmwareContents(root, stateDirectory) {
  const found = await discover(root);
  if (found.contents) return found.contents;
  const records = found.archives;
  if (new Set(records.map((record) => record.id)).size !== records.length)
    throw new HttpError(
      503,
      "Firmware contains duplicate NCA IDs; select one clean extracted firmware version",
    );
  const digest = createHash("sha256")
    .update(JSON.stringify(records))
    .digest("hex");
  const cache = path.join(stateDirectory, "firmware", digest);
  if (await regularFile(path.join(cache, ".ready")))
    return path.join(cache, "Contents");
  if (!preparing.has(cache)) {
    const pending = (async () => {
      await mkdir(path.dirname(cache), { recursive: true });
      const temporary = await mkdtemp(
        path.join(path.dirname(cache), ".prepare-"),
      );
      try {
        for (const record of records) {
          const destination = path.join(
            temporary,
            "Contents/registered",
            `${record.id}.nca`,
          );
          await mkdir(destination, { recursive: true });
          await copyFile(record.source, path.join(destination, "00"));
          await chmod(path.join(destination, "00"), 0o444);
        }
        await writeFile(path.join(temporary, ".ready"), digest);
        await rename(temporary, cache);
        return path.join(cache, "Contents");
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    })().finally(() => preparing.delete(cache));
    preparing.set(cache, pending);
  }
  return preparing.get(cache);
}
