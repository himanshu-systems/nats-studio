import { UserAuthority } from "@bindings";
import { useActiveConnection } from "./activeConnection";

/**
 * What a connection's access level lets the UI do (ADR-0020). The backend
 * enforces the same rules; this is so controls are disabled with a reason
 * instead of failing when used.
 */
export interface Access {
  authority: UserAuthority;
  /** Why message contents, values, files and monitoring are off, or `undefined`. */
  readBlocked?: string;
  /** Why publishing and changes are off, or `undefined`. */
  writeBlocked?: string;
}

export const READ_ONLY_REASON = "This connection is read-only. Change its access level in the connection profile.";
export const WRITE_ONLY_REASON = "This connection is write-only. Change its access level in the connection profile.";

export const AUTHORITY_LABEL: Record<UserAuthority, string> = {
  [UserAuthority.ReadWrite]: "Read and write",
  [UserAuthority.Read]: "Read-only",
  [UserAuthority.Write]: "Write-only",
};

export function accessFor(authority: UserAuthority = UserAuthority.ReadWrite): Access {
  return {
    authority,
    readBlocked: authority === UserAuthority.Write ? WRITE_ONLY_REASON : undefined,
    writeBlocked: authority === UserAuthority.Read ? READ_ONLY_REASON : undefined,
  };
}

/**
 * The access level of one connection. Views stay mounted per connection, so
 * ask by id, not for whichever connection is active.
 */
export function useAccess(connectionId: string): Access {
  const { connections } = useActiveConnection();
  return accessFor(connections.find((c) => c.connectionId === connectionId)?.authority);
}
