// ============================================================================
// GET / POST /api/admin/switches
// ============================================================================
// Admin-only. GET answers the state of every operating switch, the most recent
// presses and the caller's role. POST presses one switch: it changes the
// switch and records the key, the new value, the reason and the role of the
// caller in one database call.
//
// Security:
//   - requireAdmin(request) must pass, and a null answer is a 403 before
//     anything else is read: this is the boundary, not the page.
//   - Who pressed comes from the verified token and admin_users only. The
//     body's key, stopped and reason are read; any other field is ignored.
//   - The response carries no user id and no email: a press shows its role.
//   - The reason is stored and shown, never written to a log.
//   - This route does not look at the switches themselves, so a stopped app
//     never stops the one place a switch is turned back on.
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/apiAuth";
import { createAdminClient } from "@/lib/supabase";
import { toLogSafeError } from "@/lib/logSafeError";
import {
  PRESS_ERROR_MESSAGES,
  parsePress,
  pressSwitch,
  readSwitchPanel,
} from "@/lib/opsSwitchAdmin";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  }

  try {
    const panel = await readSwitchPanel(createAdminClient());
    if (!panel) {
      console.error("admin/switches: read failed");
      return NextResponse.json(
        { error: "Failed to load switches" },
        { status: 500, headers: NO_STORE }
      );
    }
    return NextResponse.json({ ...panel, role: admin.role }, { headers: NO_STORE });
  } catch (err) {
    console.error("admin/switches: unexpected error:", toLogSafeError(err));
    return NextResponse.json(
      { error: "Failed to load switches" },
      { status: 500, headers: NO_STORE }
    );
  }
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  }

  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const parsed = parsePress(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: PRESS_ERROR_MESSAGES[parsed.error], code: parsed.error },
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    const saved = await pressSwitch(createAdminClient(), parsed.press, {
      userId: admin.userId,
      role: admin.role,
    });
    if (!saved) {
      console.error(`admin/switches: press failed key=${parsed.press.key}`);
      return NextResponse.json(
        { error: "Failed to update switch" },
        { status: 500, headers: NO_STORE }
      );
    }
    console.info(
      `[ops-switch] pressed key=${parsed.press.key} stopped=${parsed.press.stopped} role=${admin.role}`
    );
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (err) {
    console.error("admin/switches: unexpected error:", toLogSafeError(err));
    return NextResponse.json(
      { error: "Failed to update switch" },
      { status: 500, headers: NO_STORE }
    );
  }
}
