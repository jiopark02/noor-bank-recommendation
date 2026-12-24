import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PlaidApi, type Configuration } from "plaid";

/**
 * What the Plaid client relies on axios for, through real axios.
 *
 * The real `plaidClient`, imported fresh with fake credentials, sends over
 * axios's own Node adapter to a loopback server. Nothing in axios is stubbed.
 * plaidAxiosPipeline.test.ts and plaidHttpTimeout.test.ts use the same harness
 * for the main failure and the time limits; this file holds what an axios
 * upgrade can change without turning those red:
 *
 *   - a credential left on any property of a rejected error, non-enumerable and
 *     symbol-keyed ones included, for each way a call can fail;
 *   - a property the redaction has never been checked against;
 *   - the request as it arrives: header names, header values and body bytes;
 *   - which statuses resolve, and that a redirect that keeps the method and
 *     body is not followed.
 *
 * The redaction replaces `config` and `response` and removes `request`; every
 * other property axios attaches is passed on as it is. So the property names
 * are asserted exactly: a new one fails here and has to be looked at before it
 * is added to the list.
 *
 * What it does not prove: anything about TLS, a proxy, or a live Plaid answer.
 */

// Fake values. Nothing here is or resembles a real credential.
const SENTINEL_CLIENT = "SENTINEL_CLIENT_contract_2b7d10";
const SENTINEL_SECRET = "SENTINEL_SECRET_contract_e46a95";
const SENTINEL_TOKEN = "SENTINEL_TOKEN_contract_83c1fa";
const SENTINELS = [SENTINEL_CLIENT, SENTINEL_SECRET, SENTINEL_TOKEN];

/** Lowered instance default for the cases that wait it out. */
const SHORT_TIMEOUT_MS = 100;

const PROXY_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "npm_config_proxy",
  "npm_config_http_proxy",
  "npm_config_https_proxy",
];
const KEYS = ["PLAID_ENV", "PLAID_CLIENT_ID", "PLAID_SECRET", ...PROXY_KEYS];

type Received = {
  method?: string;
  url?: string;
  rawHeaders: string[];
  body: Buffer;
};
type Responder = (req: IncomingMessage, res: ServerResponse) => void;
type Dispatcher = { defaults: { timeout?: unknown } };
type RedactedError = Error & Record<string, unknown>;

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
    return;
  }
  process.env[key] = value;
}

function answer(status: number, body: unknown, headers = {}): Responder {
  return (_req, res) => {
    res.writeHead(status, { "Content-Type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
}

async function listen(
  respond: Responder
): Promise<{ server: Server; port: number; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push({
        method: req.method,
        url: req.url,
        rawHeaders: req.rawHeaders,
        body: Buffer.concat(chunks),
      });
      respond(req, res);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return { server, port: (server.address() as AddressInfo).port, received };
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * Every string reachable from `root` through own properties, whether or not
 * they are enumerable, with buffers read as text. inspect() is added because it
 * is what a log line prints.
 */
function reachableText(root: unknown): string {
  const found: string[] = [inspect(root, { depth: null, showHidden: true })];
  const seen = new Set<unknown>();
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      found.push(value);
      continue;
    }
    if (value === null) continue;
    if (typeof value !== "object" && typeof value !== "function") continue;
    if (seen.has(value)) continue;
    seen.add(value);
    if (ArrayBuffer.isView(value)) {
      const { buffer, byteOffset, byteLength } = value;
      found.push(Buffer.from(buffer, byteOffset, byteLength).toString("utf8"));
      continue;
    }
    if (value instanceof Map) pending.push(...value.keys(), ...value.values());
    if (value instanceof Set) pending.push(...value.values());
    for (const key of Reflect.ownKeys(value)) {
      found.push(String(key));
      try {
        pending.push((value as Record<PropertyKey, unknown>)[key]);
      } catch {
        // A getter that throws holds nothing a reader could reach either.
      }
    }
  }
  return found.join("\n");
}

let original: Record<string, string | undefined> = {};
let plaid: typeof import("../plaid");
let configuration: Configuration;
let servers: Server[] = [];

async function serve(respond: Responder): Promise<Received[]> {
  const { server, port, received } = await listen(respond);
  servers.push(server);
  configuration.basePath = `http://127.0.0.1:${port}`;
  return received;
}

function lowerDefaultTimeout(): void {
  const { axios } = plaid.plaidClient as unknown as { axios: Dispatcher };
  axios.defaults.timeout = SHORT_TIMEOUT_MS;
}

/** The rejection of one call; a call that resolves fails the test. */
async function rejection(
  client: Pick<PlaidApi, "accountsGet"> = plaid.plaidClient
): Promise<RedactedError> {
  return client.accountsGet({ access_token: SENTINEL_TOKEN }).then(
    () => {
      throw new Error("the Plaid call resolved instead of rejecting");
    },
    (reason: unknown) => reason as RedactedError
  );
}

beforeEach(async () => {
  original = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  // A proxy set on the machine would send the request away from loopback.
  for (const key of PROXY_KEYS) setEnv(key, undefined);
  setEnv("PLAID_ENV", "sandbox");
  setEnv("PLAID_CLIENT_ID", SENTINEL_CLIENT);
  setEnv("PLAID_SECRET", SENTINEL_SECRET);

  servers = [];
  vi.resetModules();
  plaid = await import("../plaid");
  // Discarded with the module after each test, so basePath is not restored.
  configuration = (
    plaid.plaidClient as unknown as { configuration: Configuration }
  ).configuration;
});

afterEach(async () => {
  await Promise.all(servers.map(close));
  for (const key of KEYS) setEnv(key, original[key]);
  vi.resetModules();
});

type Failure = {
  name: string;
  arrange: () => Promise<unknown>;
  code: string;
  status?: number;
  /** axios wraps a lower-level error here, and keeps it as `cause`. */
  wrapsCause?: boolean;
};

const PLAID_ERROR = {
  error_type: "ITEM_ERROR",
  error_code: "ITEM_LOGIN_REQUIRED",
  request_id: "req-1",
};

const FAILURES: Failure[] = [
  {
    name: "an HTTP error answer",
    arrange: () => serve(answer(400, PLAID_ERROR)),
    code: "ERR_BAD_REQUEST",
    status: 400,
  },
  {
    name: "a redirect answer",
    arrange: () => serve(answer(302, {}, { Location: "/elsewhere" })),
    code: "ERR_BAD_RESPONSE",
    status: 302,
  },
  {
    name: "no answer within the time limit",
    arrange: () => {
      lowerDefaultTimeout();
      return serve(() => {});
    },
    code: "ECONNABORTED",
  },
  {
    name: "an answer that stalls after its headers",
    arrange: () => {
      lowerDefaultTimeout();
      return serve((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"accounts":');
      });
    },
    code: "ECONNABORTED",
  },
  {
    name: "a refused connection",
    arrange: async () => {
      await serve(() => {});
      await Promise.all(servers.splice(0).map(close));
    },
    code: "ECONNREFUSED",
    wrapsCause: true,
  },
  {
    name: "a connection closed before any answer",
    arrange: () => serve((req) => req.socket.destroy()),
    code: "ECONNRESET",
    wrapsCause: true,
  },
];

describe("a rejected Plaid call", () => {
  it.each(FAILURES)("carries no credential: $name", async (failure) => {
    // Red if: the interceptor is removed, or axios copies a header or the
    // request body into the message, the stack, the cause or a new property.
    await failure.arrange();
    const error = await rejection();

    expect(error.redacted).toBe(true);
    expect(error.code).toBe(failure.code);
    const text = reachableText(error);
    for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
  });

  it.each(FAILURES)("has only known properties: $name", async (failure) => {
    // Red if: axios attaches a property the redaction passes on unexamined.
    await failure.arrange();
    const error = await rejection();

    const keys = Reflect.ownKeys(error);
    const names = keys.filter((key) => typeof key === "string").sort();
    const expected = [
      "code",
      "config",
      "isAxiosError",
      "message",
      "name",
      "plaidDiagnostics",
      "redacted",
      "response",
      "stack",
      ...(failure.wrapsCause ? ["cause"] : []),
      ...(failure.status !== undefined ? ["status"] : []),
    ].sort();
    expect(names).toEqual(expected);

    // The one symbol axios may add marks where the cause's stack begins.
    for (const key of keys) {
      if (typeof key === "symbol") expect(key.description).toBe("causeStack");
    }
    expect((error.response as { status?: number }).status).toBe(failure.status);
  });

  it.each(FAILURES)(
    "would carry the credentials without the interceptor: $name",
    async (failure) => {
      // Control: the same search finds every sentinel on the same failure when
      // the client is built without the redacting instance.
      await failure.arrange();
      const { axios } = plaid.plaidClient as unknown as { axios: Dispatcher };
      const bare = new PlaidApi(configuration);
      const timeout = axios.defaults.timeout as number;
      const error = await rejection({
        accountsGet: (request) =>
          bare.accountsGet(request, { timeout, maxRedirects: 0 }),
      });

      expect(error.redacted).toBeUndefined();
      const text = reachableText(error);
      for (const sentinel of SENTINELS) expect(text).toContain(sentinel);
    }
  );
});

describe("the request as it arrives", () => {
  it("has the SDK's headers, once each, and nothing unexpected", async () => {
    // Red if: axios drops, renames, duplicates or adds a header.
    const received = await serve(answer(200, { accounts: [] }));
    await plaid.plaidClient.accountsGet({ access_token: SENTINEL_TOKEN });

    expect(received).toHaveLength(1);
    const { method, url, rawHeaders } = received[0];
    expect(method).toBe("POST");
    expect(url).toBe("/accounts/get");

    const names = rawHeaders.filter((_, index) => index % 2 === 0);
    expect(names.map((name) => name.toLowerCase()).sort()).toEqual([
      "accept",
      "accept-encoding",
      "connection",
      "content-length",
      "content-type",
      "host",
      "plaid-client-id",
      "plaid-secret",
      "plaid-version",
      "user-agent",
    ]);

    const valueOf = (name: string) => rawHeaders[rawHeaders.indexOf(name) + 1];
    expect(valueOf("PLAID-CLIENT-ID")).toBe(SENTINEL_CLIENT);
    expect(valueOf("PLAID-SECRET")).toBe(SENTINEL_SECRET);
    expect(valueOf("Content-Type")).toBe("application/json");
    expect(valueOf("Accept")).toBe("application/json, text/plain, */*");
    // The SDK's own values, not axios's default agent.
    const sdkHeaders = configuration.baseOptions.headers;
    expect(valueOf("Plaid-Version")).toBe(sdkHeaders["Plaid-Version"]);
    expect(valueOf("User-Agent")).toBe(sdkHeaders["User-Agent"]);
  });

  it("has the SDK's JSON as its body, byte for byte", async () => {
    // Red if: axios serializes the SDK's string again or miscounts its bytes.
    const received = await serve(answer(200, { accounts: [] }));
    const request = {
      access_token: SENTINEL_TOKEN,
      options: { account_ids: ["계좌-é"] },
    };
    await plaid.plaidClient.accountsGet(request);

    const { body, rawHeaders } = received[0];
    expect(body.toString("utf8")).toBe(JSON.stringify(request));
    const length = rawHeaders[rawHeaders.indexOf("Content-Length") + 1];
    expect(length).toBe(String(body.length));
  });
});

describe("which answers resolve", () => {
  it.each([200, 201, 299])("%i resolves with the parsed body", async (status) => {
    const body = { accounts: [], request_id: "req-ok" };
    await serve(answer(status, body));
    const response = await plaid.plaidClient.accountsGet({
      access_token: SENTINEL_TOKEN,
    });
    expect(response.status).toBe(status);
    expect(response.data).toEqual(body);
  });

  it.each([300, 304, 400, 429, 500, 503])("%i rejects", async (status) => {
    // Red if: the default validateStatus widens, or stops being merged.
    await serve(answer(status, PLAID_ERROR));
    const error = await rejection();
    expect(error.message).toBe(`Request failed with status code ${status}`);
    expect((error.response as { status?: number }).status).toBe(status);
  });

  it.each([307, 308])(
    "%i, which would resend the body, is not followed",
    async (status) => {
      // Red if: maxRedirects: 0 stops selecting the transport that never follows.
      const elsewhere = await listen(answer(200, { accounts: [] }));
      servers.push(elsewhere.server);
      const location = `http://127.0.0.1:${elsewhere.port}/accounts/get`;
      const received = await serve(answer(status, {}, { Location: location }));

      const error = await rejection();

      expect(error.message).toBe(`Request failed with status code ${status}`);
      expect(received).toHaveLength(1);
      expect(received[0].body.toString("utf8")).toContain(SENTINEL_TOKEN);
      expect(elsewhere.received).toHaveLength(0);
    }
  );
});
