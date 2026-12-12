import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase';
import { sendWaitlistConfirmationEmail } from '@/lib/email';
import { toLogSafeError } from '@/lib/logSafeError';
import { readRequestJsonWithByteLimit } from '@/lib/boundedRequestJson';
import { validateEmail } from '@/lib/validation';
import { preloginGate } from '@/lib/preloginRateLimit';

// The body is one email address. Its largest valid form is a few hundred
// bytes; anything over this is refused before it is parsed.
const WAITLIST_MAX_BODY_BYTES = 4096;

export async function POST(request: NextRequest) {
  const read = await readRequestJsonWithByteLimit(request, WAITLIST_MAX_BODY_BYTES);
  if (read.kind === 'too_large') {
    return NextResponse.json({ message: 'Request is too large' }, { status: 413 });
  }
  // A body that is absent, unreadable or not JSON comes back as undefined.
  if (read.value === undefined) {
    return NextResponse.json({ message: 'Invalid request body' }, { status: 400 });
  }
  const body: unknown = read.value;

  // Only `email` is read. A `name` in the body is ignored: it is neither stored
  // nor put into the confirmation email, because this route is unauthenticated
  // and the waitlist page never sends one.
  const emailField =
    typeof body === 'object' && body !== null
      ? (body as { email?: unknown }).email
      : undefined;

  if (emailField !== undefined && emailField !== null && typeof emailField !== 'string') {
    return NextResponse.json({ message: 'Please enter a valid email address' }, { status: 400 });
  }

  const rawEmail = emailField?.trim();

  if (!rawEmail) {
    return NextResponse.json({ message: 'Email is required' }, { status: 400 });
  }

  const email = rawEmail.toLowerCase();

  if (!validateEmail(email).isValid) {
    return NextResponse.json({ message: 'Please enter a valid email address' }, { status: 400 });
  }

  const supabase = createAdminClient();

  // The per-network limit, after the format check so a mistyped address is
  // not counted, and before the insert, so a refused request stores nothing
  // and sends no mail.
  const limited = await preloginGate({
    rpc: (fn, args) => supabase.rpc(fn, args),
    bucket: 'waitlist',
    headers: request.headers,
    mode: process.env.PRELOGIN_IP_LIMIT_MODE,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
  if (limited) {
    return NextResponse.json(limited.body, { status: limited.status });
  }

  // Persist the lead first. A saved row is the primary outcome; the confirmation
  // email is best-effort. If email were sent first (as it used to be), a mail
  // failure would 500 before the insert and the lead would be lost with no
  // record of who signed up.
  const { error } = await supabase.from('waitlist_signups').insert({
    email,
    source: 'waitlist_page',
  });

  if (error) {
    // Duplicate email (UNIQUE violation). Return 409 and do NOT send a
    // confirmation email — the address is already registered.
    if (error.code === '23505') {
      return NextResponse.json({ message: 'already_registered' }, { status: 409 });
    }
    console.error('Waitlist insert error:', toLogSafeError(error));
    return NextResponse.json({ message: 'Something went wrong. Please try again.' }, { status: 500 });
  }

  // Lead is saved. Send the confirmation email best-effort: we MUST await it
  // (Vercel freezes the function once the response returns, so an un-awaited
  // send never fires), but a send failure must not fail the request. The user
  // gets 200 either way because the lead really was persisted.
  // sendWaitlistConfirmationEmail can signal failure by returning false rather
  // than throwing, so we check both the thrown case and the return value.
  try {
    const emailSent = await sendWaitlistConfirmationEmail(email);
    if (!emailSent) {
      console.error('Waitlist confirmation email failed to send: kind=returned_false');
    }
  } catch (emailError) {
    console.error(
      'Waitlist confirmation email failed to send: kind=threw',
      toLogSafeError(emailError)
    );
  }

  return NextResponse.json({ success: true }, { status: 200 });
}
