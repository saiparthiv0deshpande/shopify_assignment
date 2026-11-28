// Webhook events in SQLite. The primary key on webhook_id makes duplicate protection
// atomic: two concurrent deliveries cannot both insert.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createEventStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_events (
      webhook_id    TEXT PRIMARY KEY,
      topic         TEXT NOT NULL,
      shop_domain   TEXT NOT NULL,
      product_id    TEXT NOT NULL,
      product_title TEXT,
      product_status TEXT,
      updated_at    TEXT,
      triggered_at  TEXT,
      received_at   TEXT NOT NULL
    )
  `);
  const insert = db.prepare(`
    INSERT INTO webhook_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (webhook_id) DO NOTHING
  `);
  const recent = db.prepare('SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT ?');

  return {
    // Returns false when this delivery was already recorded.
    record(e) {
      const result = insert.run(e.webhookId, e.topic, e.shopDomain, e.productId, e.title, e.status,
        e.updatedAt, e.triggeredAt, new Date().toISOString());
      return result.changes === 1;
    },
    list: (limit = 50) => recent.all(limit),
    close: () => db.close(),
  };
}
