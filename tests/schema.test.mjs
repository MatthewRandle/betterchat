import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { descendants, folderPath } from '../web/tree.js';

const schema = readFileSync(new URL('../src-tauri/migrations/001_projects.sql', import.meta.url), 'utf8');

function fixture(foreignKeys = true) {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
  db.exec(schema);
  db.exec("INSERT INTO betterchat_projects(id, name) VALUES (1, 'Work'), (2, 'Personal')");
  const add = (id, project, parent, name) => db.prepare('INSERT INTO betterchat_folders(id, project_id, parent_id, name) VALUES (?, ?, ?, ?)').run(id, project, parent, name);
  add(1, 1, null, 'Research');
  add(2, 1, 1, 'Sources');
  add(3, 1, 2, 'Papers');
  add(4, 1, null, 'Archive');
  add(5, 2, null, 'Research');
  return { db, add };
}

test('migration is repeatable and preserves existing projects', () => {
  const { db } = fixture();
  db.exec(schema);
  assert.equal(db.prepare('SELECT count(*) AS n FROM betterchat_projects').get().n, 2);
  db.close();
});

test('folder names are unique within a parent, and can repeat elsewhere', () => {
  const { db, add } = fixture();
  assert.throws(() => add(6, 1, null, 'research'), /UNIQUE/);
  assert.throws(() => add(6, 1, 1, 'sources'), /UNIQUE/);
  add(6, 1, 4, 'Sources');
  assert.throws(() => db.exec("INSERT INTO betterchat_projects(name) VALUES ('work')"), /UNIQUE/);
  db.close();
});

test('invalid parents and cross-project moves are rejected even without foreign keys', () => {
  const { db, add } = fixture(false);
  assert.throws(() => add(6, 99, null, 'Missing project'), /Project does not exist/);
  assert.throws(() => add(6, 1, 99, 'Missing parent'), /same project/);
  assert.throws(() => add(6, 1, 5, 'Wrong project'), /same project/);
  assert.throws(() => db.exec('UPDATE betterchat_folders SET parent_id=5 WHERE id=1'), /same project/);
  assert.throws(() => db.exec('UPDATE betterchat_folders SET project_id=2 WHERE id=1'), /between projects/);
  db.close();
});

test('moving a folder carries its subtree and cannot create cycles', () => {
  const { db } = fixture();
  assert.throws(() => db.exec('UPDATE betterchat_folders SET parent_id=3 WHERE id=1'), /descendants/);
  assert.throws(() => db.exec('UPDATE betterchat_folders SET parent_id=1 WHERE id=1'), /descendants/);
  db.exec('UPDATE betterchat_folders SET parent_id=4 WHERE id=1');
  assert.equal(db.prepare('SELECT parent_id FROM betterchat_folders WHERE id=2').get().parent_id, 1);
  db.exec('UPDATE betterchat_folders SET parent_id=NULL WHERE id=2');
  assert.equal(db.prepare('SELECT parent_id FROM betterchat_folders WHERE id=2').get().parent_id, null);
  db.close();
});

for (const foreignKeys of [true, false]) {
  test(`deleting a subtree preserves siblings (foreign keys ${foreignKeys})`, () => {
    const { db } = fixture(foreignKeys);
    db.exec('DELETE FROM betterchat_folders WHERE id=1');
    assert.deepEqual(db.prepare('SELECT id FROM betterchat_folders ORDER BY id').all().map(row => row.id), [4, 5]);
    db.close();
  });
  test(`deleting a project preserves other projects (foreign keys ${foreignKeys})`, () => {
    const { db } = fixture(foreignKeys);
    db.exec('DELETE FROM betterchat_projects WHERE id=1');
    assert.deepEqual(db.prepare('SELECT id FROM betterchat_folders ORDER BY id').all().map(row => row.id), [5]);
    db.close();
  });
}

test('folder navigation and move choices handle deep and malformed trees', () => {
  const folders = [{ id: 1, parentId: null, name: 'Research' }, { id: 2, parentId: 1, name: 'Sources' }, { id: 3, parentId: 2, name: 'Papers' }, { id: 4, parentId: null, name: 'Archive' }];
  assert.deepEqual([...descendants(folders, 1)], [1, 2, 3]);
  assert.deepEqual(folderPath(folders, 3).map(f => f.name), ['Research', 'Sources', 'Papers']);
  assert.deepEqual(folderPath(folders, null), []);
  const cyclic = [{ id: 1, parentId: 2 }, { id: 2, parentId: 1 }];
  assert.equal(descendants(cyclic, 1).size, 2);
  assert.equal(folderPath(cyclic, 1).length, 2);
});
