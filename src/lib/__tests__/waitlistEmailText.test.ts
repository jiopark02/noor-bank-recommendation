import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Every visible sentence of the waitlist confirmation email, word for word.
 *
 * The real sender runs with a fake key, and fetch is stubbed to record what
 * the mail provider would have been sent and to throw, so nothing is
 * delivered. The clock is fixed because the footer carries the year.
 *
 * Mutations that turn this file red: any word of the subject, the title or the
 * body changed, a sentence added or removed, or space left under the last
 * paragraph.
 */

let bodies: string[] = [];

beforeEach(() => {
  bodies = [];
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-15T12:00:00Z") });
  vi.stubEnv("RESEND_API_KEY", "re_test_fake_key");
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body));
      throw new Error("network must not be reached");
    })
  );
  for (const method of ["log", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

const SENTENCES = [
  "NOOR",
  "You're on the list.",
  "Hi there,",
  "Thanks for signing up. Noor isn't open yet.",
  "When it opens, we'll email you. Noor reads the bank accounts you connect and shows an estimate of what's left after your bills and usual spending.",
  "© 2026 NOOR. All rights reserved.",
];

async function sent(): Promise<{ subject: string; html: string; text: string }> {
  const { sendWaitlistConfirmationEmail } = await import("@/lib/email");
  await sendWaitlistConfirmationEmail("probe@example.com");
  expect(bodies).toHaveLength(1);
  return JSON.parse(bodies[0]);
}

const runs = (s: string) =>
  s
    .replace(/&copy;/g, "©")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

describe("the waitlist confirmation email", () => {
  it("says exactly this in the HTML", async () => {
    const { subject, html } = await sent();
    expect(subject).toBe("You're on the Noor waitlist");
    expect(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toBe("You're on the Noor waitlist");
    const body = html.slice(html.indexOf("<body")).replace(/<!--[\s\S]*?-->/g, "");
    expect(runs(body.replace(/<[^>]*>/g, "\n"))).toEqual(SENTENCES);
  });

  it("says the same in the plain text, after the title", async () => {
    const { text } = await sent();
    expect(runs(text)).toEqual(["You're on the Noor waitlist", ...SENTENCES]);
  });

  it("leaves no space under the last paragraph of the message", async () => {
    const { html } = await sent();
    const message = html.slice(html.indexOf("<!-- Content -->"), html.indexOf("<!-- Footer -->"));
    const margins = message.match(/<p style="margin: [^;]*;/g);
    expect(margins).toEqual([
      '<p style="margin: 0 0 20px;',
      '<p style="margin: 0 0 20px;',
      '<p style="margin: 0;',
    ]);
  });
});
