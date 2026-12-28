import { sql, type Db } from "@manytowns/db";

/**
 * Accounts with an email address and a password, made at the site's own sign-up
 * (infra/authentik/email-accounts). Off unless EMAIL_ACCOUNTS is "true".
 *
 * Never on where people sign in with an account from elsewhere: accounts are matched by
 * email, so whoever signed up with somebody's address would get that person's characters.
 */
export interface EmailAccounts {
  /** What the site says it keeps about people, as Markdown (privacy-notice.ts). */
  privacyNoticeFile: string;
}

export function loadEmailAccounts(env: NodeJS.ProcessEnv): EmailAccounts | undefined {
  const asked = env.EMAIL_ACCOUNTS?.trim() ?? "";
  if (asked === "" || asked === "false") return undefined;
  if (asked !== "true") throw new Error('EMAIL_ACCOUNTS must be "true" or "false"');

  if (env.DEMO_SITE?.trim() === "true") {
    throw new Error("EMAIL_ACCOUNTS can't be on with DEMO_SITE");
  }

  const privacyNoticeFile = env.PRIVACY_NOTICE_FILE?.trim();
  if (!privacyNoticeFile) throw new Error("EMAIL_ACCOUNTS needs PRIVACY_NOTICE_FILE");
  return { privacyNoticeFile };
}

/** What a game says about signing in (PeopleRules). Named here, as config.ts reads this file. */
interface SignInRules {
  hasOwnSignIn?: unknown;
  outsideIdentity?: unknown;
  outsideAccount?: unknown;
}

/** As the game opens, before it answers anything: one sign-in for each game, its own or this one. */
export function assertOnlySignIn(game: SignInRules, setting = "EMAIL_ACCOUNTS"): void {
  if (game.hasOwnSignIn || game.outsideIdentity || game.outsideAccount) {
    throw new Error(`${setting} can't be on: this game signs people in itself`);
  }
}

/**
 * Before anybody is let in: only a database made from the engine's own tables will do
 * (packages/db/migrations/engine). Any other one can hold people from another sign-in.
 */
export async function assertEngineDatabase(db: Db): Promise<void> {
  const { rows } = await db.execute<{ made: boolean }>(
    // Asked of the catalog: the API's own login may not look inside the drizzle schema.
    sql`select exists (select from pg_catalog.pg_tables where schemaname = 'drizzle'
      and tablename = '__engine_migrations') as made`,
  );
  if (rows[0]?.made !== true) {
    throw new Error(
      "EMAIL_ACCOUNTS can't be on: this database belongs to a game with its own sign-in",
    );
  }
}
