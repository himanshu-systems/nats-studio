//! What a connection's access level allows (ADR-0020). The level comes from the
//! profile and only ever narrows what the server permits.
//!
//! Two kinds of operation are checked. Listing names and settings (streams,
//! consumers, buckets, keys, objects) is neither: every level may do it, since
//! a write needs a target to point at.

use ns_types::UserAuthority;

use crate::error::ConnectionError;

/// What an operation needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    /// See data: message contents, values, files, live subjects, monitoring.
    Read,
    /// Publish, or change or delete anything on the server.
    Write,
}

/// `Ok` if a connection at `authority` may do something needing `access`.
pub(crate) fn check(authority: UserAuthority, access: Access) -> Result<(), ConnectionError> {
    match (authority, access) {
        (UserAuthority::Read, Access::Write) => Err(ConnectionError::NotPermitted(
            "This connection is read-only (set on its profile), so NATS Studio won't publish or change anything.",
        )),
        (UserAuthority::Write, Access::Read) => Err(ConnectionError::NotPermitted(
            "This connection is write-only (set on its profile), so NATS Studio won't show messages, values, files or monitoring.",
        )),
        _ => Ok(()),
    }
}

/// What publishing needs. A publish is a write, with one exception: asking the
/// running micro-services to identify themselves (`$SRV.PING|INFO|STATS|SCHEMA`, with
/// no body) changes nothing and is how the Services view reads them.
#[must_use]
pub fn publish_access(subject: &str, has_body: bool) -> Access {
    let mut tokens = subject.split('.');
    let discovery = tokens.next() == Some("$SRV")
        && matches!(tokens.next(), Some("PING" | "INFO" | "STATS" | "SCHEMA"))
        // At most a service name and an instance id.
        && tokens.count() <= 2;
    if discovery && !has_body {
        Access::Read
    } else {
        Access::Write
    }
}

/// What fetching from a consumer needs. A fetch only looks while the consumer
/// will deliver the message again. With no acks, or a single delivery, it takes
/// the message from whoever it was meant for, which is a change.
#[must_use]
pub fn fetch_access(ack_policy: &str, max_deliver: Option<u64>) -> Access {
    if ack_policy == "none" || max_deliver == Some(1) {
        Access::Write
    } else {
        Access::Read
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_level_allows_what_it_says() {
        let allows = |authority, access| check(authority, access).is_ok();
        assert!(allows(UserAuthority::ReadWrite, Access::Read));
        assert!(allows(UserAuthority::ReadWrite, Access::Write));
        assert!(allows(UserAuthority::Read, Access::Read));
        assert!(!allows(UserAuthority::Read, Access::Write));
        assert!(allows(UserAuthority::Write, Access::Write));
        assert!(!allows(UserAuthority::Write, Access::Read));
    }

    #[test]
    fn only_bodiless_service_discovery_is_a_read() {
        for subject in [
            "$SRV.PING",
            "$SRV.INFO",
            "$SRV.STATS.echo",
            "$SRV.INFO.echo.abc123",
            // Sent by the Services view with the others: one refusal would
            // fail the whole scan.
            "$SRV.SCHEMA",
        ] {
            assert_eq!(publish_access(subject, false), Access::Read, "{subject}");
            assert_eq!(publish_access(subject, true), Access::Write, "{subject}");
        }
        for subject in [
            "orders.new",
            "$SRV",
            "$SRV.DELETE",
            "$SRV.INFO.echo.abc.more",
            "$SRVX.PING",
            "$JS.API.STREAM.DELETE.X",
        ] {
            assert_eq!(publish_access(subject, false), Access::Write, "{subject}");
        }
    }

    #[test]
    fn a_fetch_that_takes_the_message_is_a_write() {
        assert_eq!(fetch_access("explicit", None), Access::Read);
        assert_eq!(fetch_access("all", Some(5)), Access::Read);
        assert_eq!(fetch_access("none", None), Access::Write);
        assert_eq!(fetch_access("explicit", Some(1)), Access::Write);
    }
}
