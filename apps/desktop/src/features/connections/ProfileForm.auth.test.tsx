import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ConnectionAuth, ConnectionProfile, ConnectionProfileInput } from "@bindings";
import { ProfileForm } from "./ConnectionsView";

// Credentials-based auth (.creds file, JWT + NKey seed, NKey-only) for servers in
// operator / decentralized-JWT mode — issue #38.

function profile(auth: ConnectionAuth): ConnectionProfile {
  return {
    id: "p1",
    name: "Operator dev",
    servers: ["nats://127.0.0.1:4222"],
    auth,
    options: { reconnectDelayMs: 2000, connectTimeoutMs: 5000, pingIntervalMs: 30000, noEcho: false },
  };
}

function renderForm(initial?: ConnectionProfile): { onSubmit: ReturnType<typeof vi.fn> } {
  const onSubmit = vi.fn();
  render(
    <ProfileForm
      initial={initial}
      existing={initial ? [initial] : []}
      pending={false}
      error={null}
      submitLabel="Save"
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit };
}

async function pickAuth(currentLabel: string, label: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: currentLabel }));
  await user.click(screen.getByRole("button", { name: label }));
}

const submitted = (onSubmit: ReturnType<typeof vi.fn>): ConnectionProfileInput =>
  onSubmit.mock.calls[0]![0] as ConnectionProfileInput;

describe("ProfileForm — credentials auth", () => {
  it("offers .creds, JWT + seed and NKey auth", async () => {
    renderForm();
    await userEvent.setup().click(screen.getByRole("button", { name: "No auth" }));
    for (const label of ["Credentials file (.creds)", "JWT + NKey seed", "NKey seed"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
  });

  it("submits a .creds path, and requires one", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderForm();
    await pickAuth("No auth", "Credentials file (.creds)");

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    await user.type(screen.getByPlaceholderText("/path/to/user.creds"), "  /home/me/dev.creds ");
    expect(save).toBeEnabled();
    await user.click(save);

    expect(submitted(onSubmit).auth).toEqual({ kind: "creds", data: { credsPath: "/home/me/dev.creds" } });
  });

  it("submits a pasted JWT with its seed, and requires both on a new profile", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderForm();
    await pickAuth("No auth", "JWT + NKey seed");

    const save = screen.getByRole("button", { name: "Save" });
    await user.type(screen.getByPlaceholderText(/^eyJ0eX/), "eyJhbGc.payload.sig");
    expect(save).toBeDisabled(); // seed still missing

    await user.type(screen.getByPlaceholderText("SUA…"), "SUAEXAMPLESEED");
    await user.click(save);

    expect(submitted(onSubmit).auth).toEqual({
      kind: "jwt",
      data: { jwt: "eyJhbGc.payload.sig", seed: "SUAEXAMPLESEED" },
    });
  });

  it("keeps the client certificate fields closed until they are asked for", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("checkbox", { name: "Enable TLS" }));

    const key = screen.getByPlaceholderText("client-key.pem");
    expect(key).not.toBeVisible();
    expect(screen.getByPlaceholderText("ca.pem")).toBeVisible();
    await user.click(screen.getByText("Mutual TLS (optional)"));
    expect(key).toBeVisible();
  });

  it("submits an NKey seed", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderForm();
    await pickAuth("No auth", "NKey seed");

    await user.type(screen.getByPlaceholderText("SUA…"), "SUANKEYSEED");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(submitted(onSubmit).auth).toEqual({ kind: "nKey", data: { seed: "SUANKEYSEED" } });
  });

  it("keeps .creds auth when an existing profile is edited (no silent reset to 'No auth')", async () => {
    const { onSubmit } = renderForm(profile({ kind: "creds", data: { credsPath: "/etc/nats/dev.creds" } }));

    expect(screen.getByRole("button", { name: "Credentials file (.creds)" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("/etc/nats/dev.creds")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Save" }));
    expect(submitted(onSubmit).auth).toEqual({ kind: "creds", data: { credsPath: "/etc/nats/dev.creds" } });
  });

  it("lets an existing JWT profile keep its stored seed by leaving the field blank", async () => {
    const { onSubmit } = renderForm(profile({ kind: "jwt", data: { jwt: "eyJstored.jwt.sig" } }));

    expect(screen.getByDisplayValue("eyJstored.jwt.sig")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Leave blank to keep existing")).toBeInTheDocument();

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    await userEvent.setup().click(save);

    // seed omitted => the backend keeps the one already in the keychain.
    expect(submitted(onSubmit).auth).toEqual({ kind: "jwt", data: { jwt: "eyJstored.jwt.sig", seed: undefined } });
  });
});
