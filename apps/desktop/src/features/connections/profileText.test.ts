import { describe, expect, it } from "vitest";
import type { ConnectionProfile } from "@bindings";
import {
  contextName,
  displayAddress,
  isLoopbackOnly,
  loginSummary,
  natsContextCommand,
  parseServerList,
  pastedSecretIssue,
  serverListError,
  serverUrlError,
  usesTls,
} from "./profileText";

const opts = { reconnectDelayMs: 2000, connectTimeoutMs: 5000, pingIntervalMs: 30000, noEcho: false };

function profile(over: Partial<ConnectionProfile>): ConnectionProfile {
  return { id: "p1", name: "Secured cluster - alice", servers: ["nats://10.0.0.5:4223"], auth: { kind: "none" }, options: opts, ...over };
}

describe("server addresses", () => {
  it("splits on commas, spaces and new lines", () => {
    expect(parseServerList(" nats://a:4222, nats://b:4222\nnats://c:4222 ")).toEqual([
      "nats://a:4222",
      "nats://b:4222",
      "nats://c:4222",
    ]);
  });

  it("accepts NATS schemes, bare host:port and IPv6", () => {
    for (const ok of ["nats://127.0.0.1:4222", "tls://nats.example.com", "wss://h:443", "localhost:4222", "nats://[::1]:4222"]) {
      expect(serverUrlError(ok)).toBeNull();
    }
  });

  it("says what is wrong", () => {
    expect(serverUrlError("http://h:8222")).toMatch(/isn't a NATS address/);
    expect(serverUrlError("nats://h:42x")).toMatch(/isn't a port/);
    expect(serverUrlError("nats://h:70000")).toMatch(/isn't a port/);
    expect(serverUrlError("nats://")).toMatch(/needs a host/);
    // A password in the URL would be saved in plain text.
    expect(serverUrlError("nats://alice:secret@h:4222")).toMatch(/under Authentication/);
    expect(serverListError("")).toMatch(/Enter the server's address/);
    expect(serverListError("nats://a:4222, nats://b:x")).toMatch(/^nats:\/\/b:x: /);
  });

  it("shows host and port, and the scheme only when it matters", () => {
    expect(displayAddress("nats://127.0.0.1:4223")).toBe("127.0.0.1:4223");
    expect(displayAddress("tls://nats.staging.internal:4222")).toBe("tls://nats.staging.internal:4222");
    expect(displayAddress("localhost:4222")).toBe("localhost:4222");
  });

  it("knows when every address is this machine", () => {
    expect(isLoopbackOnly(["nats://127.0.0.1:4222", "localhost:4223", "nats://[::1]:4222"])).toBe(true);
    expect(isLoopbackOnly(["nats://127.0.0.1:4222", "nats://10.0.0.5:4222"])).toBe(false);
    expect(isLoopbackOnly([])).toBe(false);
  });

  it("knows when the connection is encrypted", () => {
    expect(usesTls(profile({}))).toBe(false);
    expect(usesTls(profile({ servers: ["tls://h:4222"] }))).toBe(true);
    expect(usesTls(profile({ tls: { enabled: true, insecureSkipVerify: false } }))).toBe(true);
  });
});

describe("login summary", () => {
  it("names the method and, when known, who", () => {
    expect(loginSummary({ kind: "none" })).toEqual({ method: "no login" });
    expect(loginSummary({ kind: "userPassword", data: { username: "alice" } })).toEqual({ method: "password", who: "alice" });
    expect(loginSummary({ kind: "creds", data: { credsPath: "/home/dev/.nats/staging.creds" } })).toEqual({
      method: "creds file",
      who: "staging.creds",
    });
    expect(loginSummary({ kind: "nKey", data: {} })).toEqual({ method: "NKey" });
  });
});

describe("nats CLI command", () => {
  it("sets up the same connection, with placeholders for secrets", () => {
    const cmd = natsContextCommand(profile({ auth: { kind: "userPassword", data: { username: "alice" } } }));
    expect(cmd).toBe("nats context save secured-cluster-alice --server nats://10.0.0.5:4223 --user alice --password '<password>'");
  });

  it("carries several servers, creds, TLS files and the inbox prefix", () => {
    const cmd = natsContextCommand(
      profile({
        name: "Staging",
        servers: ["tls://a:4222", "tls://b:4222"],
        auth: { kind: "creds", data: { credsPath: "/home/dev/my creds/staging.creds" } },
        tls: { enabled: true, insecureSkipVerify: false, caCertPath: "/etc/ca.pem" },
        options: { ...opts, inboxPrefix: "_INBOX_team" },
      }),
    );
    expect(cmd).toBe(
      "nats context save staging --server 'tls://a:4222,tls://b:4222' --creds '/home/dev/my creds/staging.creds' --tlsca /etc/ca.pem --inbox-prefix _INBOX_team",
    );
  });

  it("makes a file-safe context name", () => {
    expect(contextName("Prod (EU) — read only")).toBe("prod-eu-read-only");
    expect(contextName("!!!")).toBe("nats-studio");
    expect(contextName("--dev  box--")).toBe("dev-box");
    expect(contextName("-")).toBe("nats-studio");
  });
});

describe("pastedSecretIssue", () => {
  it("flags what a paste brings along, and nothing else", () => {
    expect(pastedSecretIssue("", "password")).toBeNull();
    expect(pastedSecretIssue("s3cret-Example", "password")).toBeNull();
    expect(pastedSecretIssue("s3cret-Example ", "password")).toMatch(/starts or ends with a space/);
    expect(pastedSecretIssue(" s3cret", "password")).toMatch(/space/);
    expect(pastedSecretIssue("`s3cret-Example`", "password")).toMatch(/wrapped in ` marks/);
    expect(pastedSecretIssue('"abc"', "token")).toMatch(/wrapped in " marks/);
    expect(pastedSecretIssue("abc\n", "password")).toMatch(/line break/);
    expect(pastedSecretIssue("a`b", "password")).toBeNull();
  });
});
