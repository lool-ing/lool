// Authored for lool. Not ported from upstream.
//
// The Eventor runner register lives in a file of its own beside the
// database, named after it (lool.db-eventor, as SQLite names lool.db-wal, so
// it can never be the database itself), attached to the server's connection
// as schema `eventor`. Queries name its tables unqualified, as before. An
// import (eventor/cache.ts) builds the next register in lool.db-eventor.next
// and swaps it in here, so it
// never holds the write lock on lool.db: SQLite has one writer, and card
// reads must not wait for 250 000 runners. The swap is a DETACH, a rename
// and an ATTACH, all synchronous, so no query sees the register missing.
//
// An in-memory database (tests) starts with an in-memory register and moves
// it to a temporary file at its first import; close() removes that file.

import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';

/** The register's tables, created in `schema`: main in a build, eventor
 * when attached. Was part of 0000_baseline.sql. */
export function registerDdl(schema: string): string {
  return `
CREATE TABLE ${schema}.eventor_clubs (
  club_id integer PRIMARY KEY NOT NULL,
  name text NOT NULL,
  short_name text,
  media_name text,
  parent_id integer,
  modify_date_ms integer NOT NULL
);
CREATE TABLE ${schema}.eventor_competitors (
  person_id integer PRIMARY KEY NOT NULL,
  family_name text NOT NULL,
  given_name text NOT NULL,
  birth_year integer,
  sex text,
  club_id integer,
  si_card integer,
  emit_card integer,
  modify_date_ms integer NOT NULL,
  FOREIGN KEY (club_id) REFERENCES eventor_clubs(club_id) ON UPDATE no action ON DELETE no action
);
CREATE INDEX ${schema}.idx_eventor_name ON eventor_competitors (family_name, given_name);
-- Not unique: a card can be registered to more than one runner.
CREATE INDEX ${schema}.idx_eventor_si_card_lookup ON eventor_competitors (si_card) WHERE si_card IS NOT NULL;

-- Full-text mirrors for the name and club picker, kept in step by
-- triggers. remove_diacritics 2 folds å→a, ö→o, so "marsell" finds
-- "Mårsell".
CREATE VIRTUAL TABLE ${schema}.eventor_competitors_fts USING fts5(
  family_name,
  given_name,
  club_name,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE ${schema}.eventor_clubs_fts USING fts5(
  name,
  short_name,
  media_name,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER ${schema}.eventor_competitors_ai AFTER INSERT ON eventor_competitors
BEGIN
  INSERT INTO eventor_competitors_fts(rowid, family_name, given_name, club_name)
    SELECT
      NEW.person_id,
      NEW.family_name,
      NEW.given_name,
      COALESCE((SELECT name FROM eventor_clubs WHERE club_id = NEW.club_id), '');
END;
CREATE TRIGGER ${schema}.eventor_competitors_ad AFTER DELETE ON eventor_competitors
BEGIN
  DELETE FROM eventor_competitors_fts WHERE rowid = OLD.person_id;
END;
CREATE TRIGGER ${schema}.eventor_competitors_au AFTER UPDATE ON eventor_competitors
BEGIN
  DELETE FROM eventor_competitors_fts WHERE rowid = OLD.person_id;
  INSERT INTO eventor_competitors_fts(rowid, family_name, given_name, club_name)
    SELECT
      NEW.person_id,
      NEW.family_name,
      NEW.given_name,
      COALESCE((SELECT name FROM eventor_clubs WHERE club_id = NEW.club_id), '');
END;
CREATE TRIGGER ${schema}.eventor_clubs_ai AFTER INSERT ON eventor_clubs
BEGIN
  INSERT INTO eventor_clubs_fts(rowid, name, short_name, media_name)
    VALUES (NEW.club_id, NEW.name, COALESCE(NEW.short_name, ''), COALESCE(NEW.media_name, ''));
END;
CREATE TRIGGER ${schema}.eventor_clubs_ad AFTER DELETE ON eventor_clubs
BEGIN
  DELETE FROM eventor_clubs_fts WHERE rowid = OLD.club_id;
END;
CREATE TRIGGER ${schema}.eventor_clubs_au AFTER UPDATE ON eventor_clubs
BEGIN
  DELETE FROM eventor_clubs_fts WHERE rowid = OLD.club_id;
  INSERT INTO eventor_clubs_fts(rowid, name, short_name, media_name)
    VALUES (NEW.club_id, NEW.name, COALESCE(NEW.short_name, ''), COALESCE(NEW.media_name, ''));
END;
`;
}

/** Attach `file` (or ':memory:') as schema eventor, creating the tables in
 * a new one. */
export function attachEventorRegister(sqlite: Database.Database, file: string): void {
  sqlite.prepare('ATTACH DATABASE ? AS eventor').run(file);
  const made = sqlite
    .prepare("SELECT 1 FROM eventor.sqlite_master WHERE name = 'eventor_competitors'")
    .get();
  // One transaction: a start cut off half-way leaves nothing to trip over.
  if (!made) sqlite.transaction(() => sqlite.exec(registerDdl('eventor')))();
}

/** The attached register's file; '' when it is in memory. */
export function attachedRegisterFile(sqlite: Database.Database): string {
  const list = sqlite.pragma('database_list') as Array<{ name: string; file: string }>;
  return list.find((d) => d.name === 'eventor')?.file ?? '';
}

/** Where the register file is or goes: a temporary file for an in-memory one. */
export function eventorRegisterPath(sqlite: Database.Database): string {
  return attachedRegisterFile(sqlite) || path.join(tmpdir(), `lool-eventor-${randomUUID()}.db`);
}

/** Make the built register `next` the live one at `live`. If the rename
 * fails, the old file is attached again (an in-memory one comes back empty). */
export function swapEventorRegister(sqlite: Database.Database, next: string, live: string): void {
  const old = attachedRegisterFile(sqlite) || ':memory:';
  sqlite.exec('DETACH DATABASE eventor');
  try {
    renameSync(next, live);
  } catch (err) {
    attachEventorRegister(sqlite, old);
    throw err;
  }
  attachEventorRegister(sqlite, live);
}
