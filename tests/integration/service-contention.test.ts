import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { AuthorityDb } from "../../src/db.js";
import { GjcCoordinatorClient } from "../../src/gjc.js";
import { GjcRuntimeService } from "../../src/service.js";
import { tempDb } from "../helpers.js";

it("resumes on the next service cycle after a competing writer releases its lock", async () => {
  const path = tempDb();
  const db = new AuthorityDb(path);
  const writer = new Database(path);
  const service = new GjcRuntimeService(db, new GjcCoordinatorClient());
  const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    db.db.pragma("busy_timeout = 1");
    db.db.exec("CREATE TABLE ticks (n INTEGER)");
    writer.exec("BEGIN IMMEDIATE");
    let attempts = 0;
    await service.run(1, () => attempts >= 2, async () => {
      if (++attempts === 2) writer.exec("ROLLBACK");
      db.db.prepare("INSERT INTO ticks VALUES (?)").run(attempts);
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("SQLITE_BUSY"));
    expect(db.db.prepare("SELECT n FROM ticks").all()).toEqual([{ n: 2 }]);
  } finally {
    log.mockRestore();
    writer.close();
    service.close();
    db.close();
  }
});

it("propagates non-lock SQLite errors even with a lock-like message", async () => {
  const db = new AuthorityDb(tempDb());
  const service = new GjcRuntimeService(db, new GjcCoordinatorClient());
  const failure = new Database.SqliteError("database is locked", "SQLITE_IOERR");
  let attempted = false;
  try {
    await expect(service.run(1, () => attempted, async () => {
      attempted = true;
      throw failure;
    })).rejects.toBe(failure);
  } finally {
    service.close();
    db.close();
  }
});
