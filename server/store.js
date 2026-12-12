import pg from "pg";

// Metadata is JSONB; save archives use native BYTEA. No Firebase database SDK.
export class Store {
  constructor(connectionString = process.env.DATABASE_URL) {
    if (!connectionString && !process.env.PGHOST)
      throw new Error(
        "Configure DATABASE_URL or the PostgreSQL PGHOST/PGUSER/PGPASSWORD environment variables",
      );
    this.pool = new pg.Pool({
      connectionString,
      max: 12,
      connectionTimeoutMillis: 5000,
      query_timeout: 30000,
    });
    this.pool.on("error", (e) =>
      console.error("PostgreSQL connection error", e.message),
    );
  }
  async init() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(82549862)");
      await client.query(`CREATE TABLE IF NOT EXISTS app_records (
        key TEXT PRIMARY KEY, value JSONB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS saves (
        uid TEXT NOT NULL, game_id TEXT NOT NULL, version UUID NOT NULL,
        sha256 TEXT NOT NULL, archive BYTEA NOT NULL, updated_at BIGINT NOT NULL,
        PRIMARY KEY(uid,game_id), CHECK(octet_length(archive)<=134217728)
      );`);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  async read(key, client = this.pool) {
    return (
      (await client.query("SELECT value FROM app_records WHERE key=$1", [key]))
        .rows[0]?.value ?? null
    );
  }
  async list(prefix, client = this.pool) {
    const base = prefix.endsWith("/") ? prefix : prefix + "/";
    const rows = (
      await client.query(
        `SELECT key,value FROM app_records WHERE starts_with(key,$1) AND strpos(substr(key,length($1)+1),'/')=0 ORDER BY key`,
        [base],
      )
    ).rows;
    return rows.map((r) => ({ id: r.key.slice(base.length), data: r.value }));
  }
  async transaction(fn) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // All metadata mutations share this transaction lock, including absent user
      // locks. READ COMMITTED + the lock serializes admission across controllers.
      await client.query("SELECT pg_advisory_xact_lock(82549862)");
      const tx = {
        read: (key) => this.read(key, client),
        list: (prefix) => this.list(prefix, client),
        write: async (key, value) => {
          await client.query(
            "INSERT INTO app_records(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [key, JSON.stringify(value)],
          );
        },
        create: async (key, value) => {
          await client.query(
            "INSERT INTO app_records(key,value) VALUES($1,$2::jsonb)",
            [key, JSON.stringify(value)],
          );
        },
        remove: async (key) => {
          await client.query("DELETE FROM app_records WHERE key=$1", [key]);
        },
      };
      tx.patch = async (key, fields) => {
        const value = await tx.read(key);
        if (!value) throw new Error(`Missing database record: ${key}`);
        for (const [field, next] of Object.entries(fields)) {
          const parts = field.split(".");
          let target = value;
          if (
            parts.some((p) =>
              ["__proto__", "constructor", "prototype"].includes(p),
            )
          )
            throw new Error("Invalid field");
          for (const part of parts.slice(0, -1)) {
            target[part] ??= {};
            target = target[part];
          }
          target[parts.at(-1)] = next;
        }
        await tx.write(key, value);
      };
      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  write(key, value) {
    return this.transaction((tx) => tx.write(key, value));
  }
  patch(key, value) {
    return this.transaction((tx) => tx.patch(key, value));
  }
  remove(key) {
    return this.transaction((tx) => tx.remove(key));
  }
  async save(uid, gameId, archive, sha256, version) {
    const updatedAt = Date.now();
    await this.pool.query(
      `INSERT INTO saves(uid,game_id,version,sha256,archive,updated_at) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(uid,game_id) DO UPDATE SET version=excluded.version,sha256=excluded.sha256,archive=excluded.archive,updated_at=excluded.updated_at
      WHERE saves.sha256<>excluded.sha256`,
      [uid, gameId, version, sha256, archive, updatedAt],
    );
    return this.saveInfo(uid, gameId);
  }
  async saveInfo(uid, gameId) {
    const r = (
      await this.pool.query(
        "SELECT version,sha256,octet_length(archive) AS bytes,updated_at FROM saves WHERE uid=$1 AND game_id=$2",
        [uid, gameId],
      )
    ).rows[0];
    return r
      ? {
          version: r.version,
          sha256: r.sha256,
          bytes: r.bytes,
          updatedAt: Number(r.updated_at),
        }
      : null;
  }
  async loadSave(uid, gameId) {
    const r = (
      await this.pool.query(
        "SELECT archive,sha256 FROM saves WHERE uid=$1 AND game_id=$2",
        [uid, gameId],
      )
    ).rows[0];
    return r ?? null;
  }
  async listSaves(uid) {
    return (
      await this.pool.query(
        "SELECT game_id,updated_at,octet_length(archive) AS bytes FROM saves WHERE uid=$1 ORDER BY updated_at DESC",
        [uid],
      )
    ).rows.map((r) => ({
      gameId: r.game_id,
      updatedAt: Number(r.updated_at),
      bytes: r.bytes,
    }));
  }
  close() {
    return this.pool.end();
  }
}
