//! Parsing the server's `Permissions Violation` errors (ADR-0023 §1.1).
//!
//! async-nats delivers the `-ERR` text with its outer quotes trimmed, e.g.
//! `Permissions Violation for Publish to "$JS.API.INFO"`.

use ns_types::PermissionOperation;

/// A parsed violation: what was refused, on which subject (and queue group).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedViolation {
    pub operation: PermissionOperation,
    pub subject: String,
    pub queue: Option<String>,
}

const PREFIX: &str = "permissions violation for ";

/// Parse a server error text; `None` when it is not a permission violation.
///
/// Matching of the fixed words is case-insensitive; the subject and queue are
/// returned exactly as the server quoted them.
#[must_use]
pub fn parse_violation(text: &str) -> Option<ParsedViolation> {
    let text = text.trim().trim_matches('\'');
    let head = text.get(..PREFIX.len())?;
    if !head.eq_ignore_ascii_case(PREFIX) {
        return None;
    }
    let rest = &text[PREFIX.len()..];
    let lower = rest.to_ascii_lowercase();
    // Longest form first: "Publish with Reply of" also starts with "Publish".
    let (operation, after) = if lower.starts_with("publish with reply of ") {
        (
            PermissionOperation::PublishReply,
            &rest["publish with reply of ".len()..],
        )
    } else if lower.starts_with("publish to ") {
        (PermissionOperation::Publish, &rest["publish to ".len()..])
    } else if lower.starts_with("subscription to ") {
        (
            PermissionOperation::Subscribe,
            &rest["subscription to ".len()..],
        )
    } else {
        return None;
    };
    let (subject, tail) = quoted(after)?;
    let queue = match tail.trim_start().to_ascii_lowercase() {
        t if t.starts_with("using queue ") => {
            let t = tail.trim_start();
            quoted(&t["using queue ".len()..]).map(|(q, _)| q.to_owned())
        }
        _ => None,
    };
    Some(ParsedViolation {
        operation,
        subject: subject.to_owned(),
        queue,
    })
}

/// Split `"value" rest` into (`value`, `rest`).
fn quoted(s: &str) -> Option<(&str, &str)> {
    let s = s.strip_prefix('"')?;
    let end = s.find('"')?;
    let value = &s[..end];
    (!value.is_empty()).then_some((value, &s[end + 1..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(op: PermissionOperation, subject: &str, queue: Option<&str>) -> Option<ParsedViolation> {
        Some(ParsedViolation {
            operation: op,
            subject: subject.into(),
            queue: queue.map(Into::into),
        })
    }

    // Texts as NATS 2.15.3 sent them (verified with raw-protocol probes).
    #[test]
    fn publish() {
        assert_eq!(
            parse_violation(r#"Permissions Violation for Publish to "$JS.API.STREAM.CREATE.X""#),
            v(
                PermissionOperation::Publish,
                "$JS.API.STREAM.CREATE.X",
                None
            )
        );
    }

    #[test]
    fn subscription_with_and_without_queue() {
        assert_eq!(
            parse_violation(r#"Permissions Violation for Subscription to "secret.>""#),
            v(PermissionOperation::Subscribe, "secret.>", None)
        );
        assert_eq!(
            parse_violation(
                r#"Permissions Violation for Subscription to "secret.q" using queue "workers""#
            ),
            v(PermissionOperation::Subscribe, "secret.q", Some("workers"))
        );
    }

    #[test]
    fn publish_with_reserved_reply() {
        assert_eq!(
            parse_violation(r#"Permissions Violation for Publish with Reply of "_R_.abc""#),
            v(PermissionOperation::PublishReply, "_R_.abc", None)
        );
    }

    #[test]
    fn tolerates_outer_quotes_and_case() {
        assert_eq!(
            parse_violation(r#"'permissions violation for publish to "a.b"'"#),
            v(PermissionOperation::Publish, "a.b", None)
        );
    }

    #[test]
    fn other_errors_are_not_violations() {
        assert_eq!(parse_violation("Authorization Violation"), None);
        assert_eq!(parse_violation("Slow Consumer"), None);
        assert_eq!(parse_violation("Permissions Violation for Something"), None);
        assert_eq!(
            parse_violation(r#"Permissions Violation for Publish to """#),
            None
        );
        assert_eq!(parse_violation(""), None);
    }
}
