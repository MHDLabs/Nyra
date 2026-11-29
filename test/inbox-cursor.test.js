import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_MIGRATIONS } from "../src/db/schema.js";

function makeDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE chat_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, chat_type TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL)");
  const migration = SCHEMA_MIGRATIONS.find((item) => item.id === 29);
  assert.ok(migration, "migration 29 must create inbox cursors");
  for (const sql of migration.statements) db.prepare(sql).run();
  return db;
}

function advanceCursor(db, chatId, logId) {
  db.prepare(
    "INSERT INTO inbox_read_cursors(chat_id,last_read_log_id,updated_at) VALUES(?,?,?) " +
    "ON CONFLICT(chat_id) DO UPDATE SET last_read_log_id=MAX(inbox_read_cursors.last_read_log_id,excluded.last_read_log_id),updated_at=excluded.updated_at"
  ).run(chatId, logId, 100);
}

function unreadCount(db, chatId) {
  return db.prepare(
    "SELECT COUNT(*) AS count FROM chat_logs cl LEFT JOIN inbox_read_cursors rc ON rc.chat_id=cl.chat_id " +
    "WHERE cl.chat_id=? AND cl.role='user' AND cl.id>COALESCE(rc.last_read_log_id,0)"
  ).get(chatId).count;
}

test("inbox cursors are monotonic and a later inbound message remains unread", () => {
  const db = makeDb();
  db.prepare("INSERT INTO chat_logs(chat_id,chat_type,role,content,created_at) VALUES(?,?,?,?,?)").run(42,"private","user","one",1);
  db.prepare("INSERT INTO chat_logs(chat_id,chat_type,role,content,created_at) VALUES(?,?,?,?,?)").run(42,"private","assistant","reply",2);
  const firstInbound = db.prepare("SELECT MAX(id) AS id FROM chat_logs WHERE chat_id=? AND role='user'").get(42).id;
  advanceCursor(db,42,firstInbound);
  assert.equal(unreadCount(db,42),0);

  db.prepare("INSERT INTO chat_logs(chat_id,chat_type,role,content,created_at) VALUES(?,?,?,?,?)").run(42,"private","user","arrived during open",3);
  const laterInbound = db.prepare("SELECT MAX(id) AS id FROM chat_logs WHERE chat_id=? AND role='user'").get(42).id;
  advanceCursor(db,42,firstInbound);
  assert.equal(unreadCount(db,42),1,"a newly arrived inbound message must remain unread");

  advanceCursor(db,42,laterInbound);
  advanceCursor(db,42,firstInbound);
  assert.equal(db.prepare("SELECT last_read_log_id FROM inbox_read_cursors WHERE chat_id=?").get(42).last_read_log_id,laterInbound);
  assert.equal(unreadCount(db,42),0);
});

test("inbox read cursors are isolated between private chats and groups", () => {
  const db = makeDb();
  for (const [chatId,chatType] of [[101,"private"],[-1001,"supergroup"]]) {
    db.prepare("INSERT INTO chat_logs(chat_id,chat_type,role,content,created_at) VALUES(?,?,?,?,?)").run(chatId,chatType,"user","hello",1);
  }
  const privateId=db.prepare("SELECT MAX(id) AS id FROM chat_logs WHERE chat_id=?").get(101).id;
  advanceCursor(db,101,privateId);
  assert.equal(unreadCount(db,101),0);
  assert.equal(unreadCount(db,-1001),1);
});


test("inbox history pagination uses a stable descending id cursor", () => {
  const db=makeDb();
  for(let i=1;i<=5;i++)db.prepare("INSERT INTO chat_logs(chat_id,chat_type,role,content,created_at) VALUES(?,?,?,?,?)").run(-1009,"supergroup","user","message "+i,i);
  const newest=db.prepare("SELECT id,content FROM chat_logs WHERE chat_id=? ORDER BY id DESC LIMIT 2").all(-1009).reverse();
  assert.deepEqual(newest.map(row=>row.content),["message 4","message 5"]);
  const older=db.prepare("SELECT id,content FROM chat_logs WHERE chat_id=? AND id<? ORDER BY id DESC LIMIT 2").all(-1009,newest[0].id).reverse();
  assert.deepEqual(older.map(row=>row.content),["message 2","message 3"]);
});
