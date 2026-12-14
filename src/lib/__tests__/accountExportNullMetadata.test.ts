import { describe, expect, it } from "vitest";
import {
  buildAccountExport,
  EXPORT_SECTIONS,
  type ExportRow,
  type PageRequest,
} from "../accountExport";
import { metadataForStorage } from "../profileSync";

/**
 * The account export with a users row whose raw_user_meta_data is null, the
 * value the profile sync stores for a metadata blob over its size limit.
 * Executed through buildAccountExport with a reader that answers each section
 * in one page; the route's own serialization (JSON.stringify of the body) is
 * repeated here.
 *
 * Mutations that turn this file red:
 *   - the export dropping or replacing a null column value -> E1
 *   - the export failing on a null column value            -> E1
 */

const USER = "11111111-1111-4111-8111-111111111111";
const IDENTITY = { id: USER, email: null, emailConfirmed: false };

function readerWith(users: ExportRow[]) {
  return async (request: PageRequest) => {
    const rows = request.table === "users" ? users : [];
    return { data: rows, error: null };
  };
}

describe("account export of a profile stored without metadata", () => {
  it("E1 exports the users row with raw_user_meta_data null and serializes", async () => {
    const stored = metadataForStorage({ pad: "a".repeat(9000) });
    expect(stored).toEqual({ value: null, oversized: true });

    const usersRow: ExportRow = {
      id: USER,
      email: "member@example.test",
      first_name: "Mina",
      last_name: null,
      raw_user_meta_data: stored.value,
      created_at: "2026-12-12T00:00:00.000Z",
      updated_at: "2026-12-12T00:00:00.000Z",
      status: null,
      residence_state: null,
    };

    const result = await buildAccountExport(IDENTITY, readerWith([usersRow]), {
      now: () => new Date("2026-12-12T01:00:00.000Z"),
    });

    expect(result.status).toBe(200);
    const users = result.body.users as ExportRow[];
    expect(users).toHaveLength(1);
    expect(users[0]).toHaveProperty("raw_user_meta_data", null);

    const text = JSON.stringify(result.body, null, 2);
    const parsed = JSON.parse(text) as { users: ExportRow[] };
    expect(parsed.users[0]).toHaveProperty("raw_user_meta_data", null);
  });

  it("E2 the users section still selects raw_user_meta_data", () => {
    const users = EXPORT_SECTIONS.find((s) => s.key === "users");
    expect(users?.columns.split(",").map((c) => c.trim())).toContain(
      "raw_user_meta_data"
    );
  });
});
