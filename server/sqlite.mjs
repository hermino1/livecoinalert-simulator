import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export function openSiteDatabase(filename, migrations) {
 const db = new DatabaseSync(filename);
 db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
 db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');

 function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
   const result = action();
   db.exec('COMMIT');
   return result;
  } catch (error) {
   db.exec('ROLLBACK');
   throw error;
  }
 }

 const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE name=?');
 const record = db.prepare('INSERT INTO schema_migrations (name) VALUES (?)');
 for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
  transaction(() => {
   if (applied.get(name)) return;
   db.exec(readFileSync(join(migrations, name), 'utf8'));
   record.run(name);
  });
 }

 function prepare(query, values = []) {
  return {
   bind: (...next) => prepare(query, next),
   async first() { return db.prepare(query).get(...values) ?? null; },
   async all() { return {results: db.prepare(query).all(...values)}; },
   async run() { return {meta: {changes: db.prepare(query).run(...values).changes}}; },
   execute() {
    const statement = db.prepare(query);
    if (statement.columns().length) return {results: statement.all(...values)};
    return {results: [], meta: {changes: statement.run(...values).changes}};
   },
  };
 }

 return {
  prepare,
  async batch(statements) { return transaction(() => statements.map(statement => statement.execute())); },
 };
}
