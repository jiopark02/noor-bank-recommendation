import { sanitizeNameField } from "./validation";

/**
 * A display name as /auth/callback sends it to POST /api/auth/sync-profile.
 *
 * The names come from user_metadata, which the user can write through the Auth
 * API, so their length and type are the user's choice, and the route refuses a
 * body over its byte limit. Each name goes through sanitizeNameField, the same
 * function the server applies to it, so the length criterion has one source and
 * the body stays under that limit whatever the metadata holds. The trim removes
 * the one space a cut can leave at the end, which makes the value one the
 * server's sanitizeNameField leaves unchanged: the server stores the name as
 * sent. A value that is not a string becomes "".
 */
export function syncProfileName(value: unknown): string {
  return sanitizeNameField(value).trim();
}

export type CallbackSyncBody = {
  id: string;
  first_name: string;
  last_name: string;
};

/** The body /auth/callback sends: the verified user's id and the two names. */
export function buildCallbackSyncBody(
  id: string,
  firstName: unknown,
  lastName: unknown
): CallbackSyncBody {
  return {
    id,
    first_name: syncProfileName(firstName),
    last_name: syncProfileName(lastName),
  };
}
