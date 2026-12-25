import { createHmac } from 'node:crypto';
import type { Prisma } from '@prisma/client';

export const ATTEMPT_WINDOW_MINUTES = 15;
type Database = Pick<Prisma.TransactionClient, '$queryRaw' | 'agentLoginAttempt'>;
/** Tries per window: one network on one account, one network on all accounts, one account from everywhere. */
type Limits = { here: number; network: number; account: number };

/** Wrong passwords allowed per window. The website and the Windows app share these counts. */
export const SIGN_IN_LIMITS: Limits = { here: 10, network: 100, account: 100 };

/** Adds one to each counter in a single statement, so parallel requests each get their own number. */
async function add(db: Database, keys: string[]) {
  const rows = await db.$queryRaw<{ keyHash: string; count: number }[]>`
    INSERT INTO "AgentLoginAttempt" ("keyHash", count, "windowStart")
    SELECT key, 1, timezone('UTC', now()) FROM unnest(${keys}::text[]) AS key
    ON CONFLICT ("keyHash") DO UPDATE SET
      count = CASE WHEN "AgentLoginAttempt"."windowStart" > timezone('UTC', now()) - make_interval(mins => ${ATTEMPT_WINDOW_MINUTES}::int)
        THEN "AgentLoginAttempt".count + 1 ELSE 1 END,
      "windowStart" = CASE WHEN "AgentLoginAttempt"."windowStart" > timezone('UTC', now()) - make_interval(mins => ${ATTEMPT_WINDOW_MINUTES}::int)
        THEN "AgentLoginAttempt"."windowStart" ELSE timezone('UTC', now()) END
    RETURNING "keyHash", count
  `;
  // A missing row means the count is unknown: treat that as over every limit.
  return (key: string) => rows.find(row => row.keyHash === key)?.count ?? Infinity;
}

/**
 * Records one try at a secret and says whether it may go ahead. Call it before checking the secret, so
 * parallel guesses cannot slip past. Only keyed daily fingerprints are stored, never an address or a username.
 */
export async function countAttempt(db: Database, kind: string, network: string, account: string, limits: Limits) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is required to limit sign-in attempts.');
  const day = new Date().toISOString().slice(0, 10);
  const key = (...parts: string[]) => createHmac('sha256', secret).update(JSON.stringify([kind, day, ...parts])).digest('hex');
  const here = key('here', network, account);
  const fromNetwork = key('network', network);
  const onAccount = key('account', account);

  const own = await add(db, [here, fromNetwork]);
  const blocked = own(here) > limits.here || own(fromNetwork) > limits.network;
  // Everyone shares the account count. A caller who is already refused must not be able to use it up,
  // or one person could lock a shop out from everywhere.
  const accountBlocked = !blocked && (await add(db, [onAccount]))(onAccount) > limits.account;
  return {
    /** This network has tried too often. */
    blocked,
    /** Many networks together have tried this account too often. */
    accountBlocked,
    /** After a success. The wider counts stay, so one known password cannot be used to reset them. */
    clear: () => db.agentLoginAttempt.deleteMany({ where: { keyHash: here } }),
  };
}
