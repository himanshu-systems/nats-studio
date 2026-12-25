import { describe, expect, it } from "vitest";
import { explainConnectFailure } from "./failureHelp";

describe("explainConnectFailure", () => {
  it("says a rejected login needs a profile change, not a retry", () => {
    for (const msg of ["the server rejected the credentials: authorization violation", "the server rejected the credentials"]) {
      const help = explainConnectFailure(msg, "AUTH_FAILED");
      expect(help.summary).toBe("The server rejected the login.");
      expect(help.fix).toBe("edit");
    }
  });

  it("tells a missing keychain secret from a rejected one", () => {
    expect(explainConnectFailure("missing credential: password", "AUTH_FAILED").summary).toBe("The profile's secret is missing.");
  });

  it("points at the creds file or the seed when the login can't be built", () => {
    expect(explainConnectFailure("authentication setup failed: read creds /x.creds: No such file").hint).toMatch(/creds file can't be read/);
    expect(explainConnectFailure("authentication setup failed: invalid nkey seed: bad").hint).toMatch(/starts with SU/);
  });

  it("treats unreachable and slow servers as worth retrying", () => {
    expect(explainConnectFailure("could not reach the server: Connection refused (os error 111)", "IO")).toMatchObject({
      summary: "Couldn't reach the server.",
      fix: "retry",
    });
    expect(explainConnectFailure("could not reach the server: Connection refused (os error 111)").hint).toMatch(/Nothing is listening/);
    expect(explainConnectFailure("connection timed out: timed out", "CONNECTION_TIMEOUT").fix).toBe("retry");
  });

  it("recognises TLS and address mistakes", () => {
    expect(explainConnectFailure("tls setup failed: invalid peer certificate").summary).toBe("The TLS handshake failed.");
    expect(explainConnectFailure("invalid server address: nats://", "INVALID_ARGUMENT").fix).toBe("edit");
  });

  it("calls a certificate problem a TLS one, though the message never says TLS", () => {
    const cases: [string, RegExp][] = [
      ["could not reach the server: IO error: invalid peer certificate: UnknownIssuer", /No CA this profile trusts/],
      ['tls setup failed: TLS error: the certificate of "tls://10.0.0.1:4222" is not valid for "x": it is issued for "localhost"', /for another name/],
      ["could not reach the server: IO error: invalid peer certificate: certificate expired", /has expired/],
      ["could not reach the server: IO error: received fatal alert: CertificateRequired", /asks for a client certificate/],
      ["could not reach the server: IO error: received fatal alert: BadCertificate", /CA certificate/],
    ];
    for (const [message, hint] of cases) {
      const help = explainConnectFailure(message, "IO");
      expect(help).toMatchObject({ summary: "The TLS handshake failed.", fix: "edit" });
      expect(help.hint).toMatch(hint);
    }
  });

  it("falls back to the message itself", () => {
    expect(explainConnectFailure("something odd")).toEqual({ summary: "Something odd", hint: "", fix: "retry" });
  });
});
