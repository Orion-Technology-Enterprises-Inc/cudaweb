import { db } from '@/lib/db';

/**
 * Make sure the messaging tables exist before they are queried.
 *
 * The database is only ever built from prisma/template.sqlite, and only when
 * no database file exists yet. An installation that already has one therefore
 * never picks up tables added in a later release: Prisma knows the models,
 * SQLite does not have them, and every query fails with
 *
 *   The table `main.Conversations` does not exist in the current database.
 *
 * Shipping Messages without this would break it for every existing user while
 * working perfectly on a fresh install - which is the worst way to find out.
 *
 * Done through Prisma's raw executor rather than `prisma db push` or a second
 * SQLite driver: the CLI is not reliably present in a packaged app, push can
 * propose destructive changes against real data, and adding a native module
 * for six DDL statements is not worth another binary in the installer.
 *
 * Every statement is IF NOT EXISTS, so this is safe to run repeatedly and
 * touches nothing that already exists. The result is memoised per process, so
 * the cost is one pass on the first messaging request.
 */

const DDL = [
  `CREATE TABLE IF NOT EXISTS "Conversations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "peerNodeId" TEXT NOT NULL,
    "peerUserId" TEXT NOT NULL DEFAULT '',
    "peerName" TEXT NOT NULL DEFAULT '',
    "orgId" TEXT NOT NULL DEFAULT '',
    "peerAddress" TEXT NOT NULL DEFAULT '',
    "lastMessage" TEXT NOT NULL DEFAULT '',
    "lastActivity" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unreadCount" INTEGER NOT NULL DEFAULT 0,
    "createAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updateAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS "Messages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT NOT NULL DEFAULT '',
    "attachments" TEXT NOT NULL DEFAULT '',
    "modelName" TEXT NOT NULL DEFAULT '',
    "createAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Messages_conversationId_fkey" FOREIGN KEY ("conversationId")
      REFERENCES "Conversations" ("id") ON DELETE CASCADE ON UPDATE CASCADE
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Conversations_peerNodeId_key" ON "Conversations"("peerNodeId")`,
  `CREATE INDEX IF NOT EXISTS "Conversations_lastActivity_idx" ON "Conversations"("lastActivity")`,
  `CREATE INDEX IF NOT EXISTS "Messages_conversationId_idx" ON "Messages"("conversationId")`,
  `CREATE INDEX IF NOT EXISTS "Messages_conversationId_createAt_idx" ON "Messages"("conversationId", "createAt")`
];

let ready = null;

export function ensureMessagingTables() {
  if (!ready) {
    ready = (async () => {
      for (const statement of DDL) {
        await db.$executeRawUnsafe(statement);
      }
    })().catch(err => {
      // Let the next request try again rather than caching a failure.
      ready = null;
      throw err;
    });
  }
  return ready;
}
