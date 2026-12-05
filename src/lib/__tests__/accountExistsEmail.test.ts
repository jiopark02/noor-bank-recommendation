import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

/**
 * sendAccountExistsEmail (email.ts), executed with the Resend client faked so
 * the payload it would send is captured.
 *
 * Mutations and the test each one turns red:
 *   a third parameter added (a name, say)                        -> AE1
 *   the payload sent to any address but the first argument       -> AE2
 *   a link built from anything but the app address's origin      -> AE3
 *   a link other than sign-in and reset added, or one dropped    -> AE3
 *   the recipient's address, or the app address's path or query,
 *   written into the body                                        -> AE4
 *   an app address that does not parse still sent               -> AE5
 */

const sent: Array<Record<string, unknown>> = [];

vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async (payload: Record<string, unknown>) => {
        sent.push(payload);
        return { data: { id: "fake" }, error: null };
      },
    };
  },
}));

async function load() {
  vi.stubEnv("RESEND_API_KEY", "re_test_fake_key");
  return import("../email");
}

beforeEach(() => {
  sent.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function hrefs(html: string): string[] {
  const found: string[] = [];
  const pattern = /href="([^"]*)"/g;
  let match = pattern.exec(html);
  while (match) {
    found.push(match[1]);
    match = pattern.exec(html);
  }
  return found;
}

function urls(text: string): string[] {
  return text.match(/https?:\/\/\S+/g) ?? [];
}

describe("sendAccountExistsEmail", () => {
  it("AE1 takes the recipient and the app address, nothing else", async () => {
    const { sendAccountExistsEmail } = await load();
    expect(sendAccountExistsEmail.length).toBe(2);
  });

  it("AE2 sends one email, to the address it was given, under the fixed subject", async () => {
    const { sendAccountExistsEmail, ACCOUNT_EXISTS_EMAIL_SUBJECT } = await load();
    expect(await sendAccountExistsEmail("ann@example.com", "https://noor.example")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("ann@example.com");
    expect(sent[0].subject).toBe(ACCOUNT_EXISTS_EMAIL_SUBJECT);
  });

  it("AE3 the only links are sign-in and password reset on the app address's origin", async () => {
    const { sendAccountExistsEmail } = await load();
    await sendAccountExistsEmail("ann@example.com", "https://noor.example/some/path?x=1#y");
    const html = String(sent[0].html);
    const text = String(sent[0].text);
    expect(hrefs(html)).toEqual([
      "https://noor.example/login",
      "https://noor.example/forgot-password",
    ]);
    expect(urls(text)).toEqual([
      "https://noor.example/login",
      "https://noor.example/forgot-password",
    ]);
  });

  it("AE4 nothing the caller passes but the origin reaches the body", async () => {
    const { sendAccountExistsEmail } = await load();
    const hostile = '<b>"x"</b>@example.com';
    await sendAccountExistsEmail(hostile, "https://noor.example/<script>alert(1)</script>?q=\"><img>");
    await sendAccountExistsEmail("someone.else@example.org", "https://noor.example");
    expect(sent).toHaveLength(2);
    const [first, second] = sent;
    expect(first.to).toBe(hostile);
    for (const part of ["html", "text"] as const) {
      const body = String(first[part]);
      expect(body).not.toContain("example.com");
      expect(body).not.toContain("<script>");
      expect(body).not.toContain("<img>");
      expect(body).not.toContain("<b>");
      // The body is the same for every recipient and every app path.
      expect(body).toBe(String(second[part]));
    }
  });

  it("AE5 an app address that does not parse sends nothing", async () => {
    const { sendAccountExistsEmail } = await load();
    for (const appUrl of ["", "not a url", "javascript:alert(1)"]) {
      expect(await sendAccountExistsEmail("ann@example.com", appUrl)).toBe(false);
    }
    expect(sent).toEqual([]);
  });
});
