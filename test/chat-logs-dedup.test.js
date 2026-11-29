import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { logChatMessage } from "../src/db/chat-logs.js";
import { SCHEMA_MIGRATIONS } from "../src/db/schema.js";

function makeD1(db) {
  return {
    prepare(sql) {
      let args=[];
      return {
        bind(...values){args=values;return this;},
        async run(){const result=db.prepare(sql).run(...args);return {meta:{changes:Number(result.changes||0)}};},
        async first(){return db.prepare(sql).get(...args)||null;},
        async all(){return {results:db.prepare(sql).all(...args)};}
      };
    }
  };
}

test("replayed or edited Telegram messages update one archive row instead of duplicating it",async()=>{
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE chat_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id INTEGER NOT NULL,chat_type TEXT NOT NULL,message_id INTEGER,user_id INTEGER,role TEXT NOT NULL,content TEXT NOT NULL,media_type TEXT,created_at INTEGER NOT NULL)");
  const migration=SCHEMA_MIGRATIONS.find(item=>item.id===32);
  assert.ok(migration,"migration 32 must install the archive identity index");
  for(const sql of migration.statements)db.prepare(sql).run();
  const env={DB:makeD1(db)};
  await logChatMessage(env,{chat_id:77,chat_type:"private",message_id:501,user_id:77,role:"user",content:"original",created_at:100});
  const first=db.prepare("SELECT id FROM chat_logs WHERE chat_id=77 AND message_id=501 AND role='user'").get();
  await logChatMessage(env,{chat_id:77,chat_type:"private",message_id:501,user_id:77,role:"user",content:"edited/replayed",created_at:101});
  const rows=db.prepare("SELECT id,content,created_at FROM chat_logs WHERE chat_id=77 AND message_id=501 AND role='user'").all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,first.id,"cursor identity must remain stable");
  assert.equal(rows[0].content,"edited/replayed");
  assert.equal(rows[0].created_at,101);
});
