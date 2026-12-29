import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { normalize } from '../shared/search.ts'

export function openDatabase(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'gifomania.sqlite'))
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')
  db.function('norm', { deterministic: true }, s => normalize(String(s)))
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
  if (version > 3) throw new Error('База данных создана более новой версией Gifomania.')
  if (version === 0) {
    db.exec(`
      BEGIN IMMEDIATE;

      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        username_key TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL
      ) STRICT;

      CREATE TABLE sessions (
        hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX sessions_user ON sessions(user_id);
      CREATE INDEX sessions_expiry ON sessions(expires);

      CREATE TABLE tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        hash TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      ) STRICT;
      CREATE INDEX tokens_user ON tokens(user_id);

      CREATE TABLE gifs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sha256 TEXT NOT NULL,
        filename TEXT NOT NULL,
        size INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        tags TEXT NOT NULL,
        vibe TEXT NOT NULL,
        emoji TEXT NOT NULL,
        favorite INTEGER NOT NULL,
        search TEXT NOT NULL,
        source TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, sha256)
      ) STRICT;
      CREATE INDEX gifs_recent ON gifs(user_id, created_at DESC);
      CREATE INDEX gifs_favorite ON gifs(user_id, favorite, created_at DESC);
      PRAGMA user_version = 1;
      COMMIT;
    `)
  }
  if (version < 2) {
    // All v1 originals are GIFs. Their paths, hashes and URLs stay unchanged.
    transaction(db, () => {
      db.exec(`
        ALTER TABLE gifs ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'image/gif'
          CHECK(mime_type IN ('image/gif', 'image/jpeg', 'image/png', 'image/webp', 'image/avif'));
        ALTER TABLE gifs ADD COLUMN kind TEXT NOT NULL DEFAULT 'gif'
          CHECK(kind IN ('gif', 'meme', 'image', 'sticker'));
        ALTER TABLE gifs ADD COLUMN sticker_filename TEXT;
        ALTER TABLE gifs ADD COLUMN sticker_size INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX gifs_kind ON gifs(user_id, kind, created_at DESC);
        PRAGMA user_version = 2;
      `)
    })
  }
  if (version < 3) {
    transaction(db, () => {
      db.exec(`
        CREATE TABLE collections (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL,
          color TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(user_id, name_key)
        ) STRICT;
        CREATE TABLE collection_items (
          collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
          gif_id TEXT NOT NULL REFERENCES gifs(id) ON DELETE CASCADE,
          PRIMARY KEY(collection_id, gif_id)
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX collection_items_by_file ON collection_items(gif_id, collection_id);
        PRAGMA user_version = 3;
      `)
    })
  }
  return db
}

export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
