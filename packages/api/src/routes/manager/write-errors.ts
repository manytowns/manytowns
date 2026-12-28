import {
  ReleaseFreezeActiveError,
  ReleaseMutationAuthorityError,
  ReleaseMutationCompletionUncertainError,
} from "../../release-freeze.ts";

/** Postgres unique violation, whether raw from pg or wrapped by drizzle's
 * DrizzleQueryError (which carries the driver error as `cause`). */
export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ((error as { code?: unknown }).code === "23505") return true;
  const cause = (error as { cause?: unknown }).cause;
  return (
    typeof cause === "object" && cause !== null && (cause as { code?: unknown }).code === "23505"
  );
}

export function releaseFreezeWriteError(error: unknown): {
  statusCode: 423 | 503;
  message: string;
} {
  if (error instanceof ReleaseFreezeActiveError) {
    return { statusCode: 423, message: error.message };
  }
  if (error instanceof ReleaseMutationCompletionUncertainError) {
    return { statusCode: 503, message: error.message };
  }
  if (!(error instanceof ReleaseMutationAuthorityError)) throw error;
  return {
    statusCode: 503,
    message:
      "Release freeze status could not be verified. Nothing was saved; try again after release operations complete.",
  };
}
