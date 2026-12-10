//! NATS subject matching: the one implementation (ADR-0023 §2.2).
//!
//! It lives in `ns-core` because `ns-nats` (layer 1) needs it to attribute
//! permission violations to calls, and the frontend never matches subjects
//! itself: it receives verdicts.

/// Whether `pattern` covers `subject`.
///
/// `*` in the pattern matches exactly one token and `>` (last token only)
/// matches one or more trailing tokens. A wildcard token in `subject` is
/// treated literally: it is covered only by `*`, `>`, or the same wildcard,
/// which is what "is this subscription inside that permission" needs.
#[must_use]
pub fn subject_matches(pattern: &str, subject: &str) -> bool {
    if pattern.is_empty() || subject.is_empty() {
        return false;
    }
    let mut subject_tokens = subject.split('.');
    let mut pattern_tokens = pattern.split('.').peekable();
    while let Some(p) = pattern_tokens.next() {
        if p == ">" {
            // `>` must be last and needs at least one remaining token.
            return pattern_tokens.peek().is_none() && subject_tokens.next().is_some();
        }
        match subject_tokens.next() {
            Some(s) if p == "*" && s != ">" => {}
            Some(s) if p == s => {}
            _ => return false,
        }
    }
    subject_tokens.next().is_none()
}

/// One direction (publish or subscribe) of a user's permissions: an optional
/// allow list (absent = everything) and a deny list. Deny wins.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SubjectPermission {
    pub allow: Option<Vec<String>>,
    pub deny: Vec<String>,
}

impl SubjectPermission {
    /// Whether `subject` is permitted.
    #[must_use]
    pub fn permits(&self, subject: &str) -> bool {
        let allowed = self
            .allow
            .as_ref()
            .is_none_or(|allow| allow.iter().any(|p| subject_matches(p, subject)));
        allowed && !self.deny.iter().any(|p| subject_matches(p, subject))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn literal_and_single_token_wildcards() {
        assert!(subject_matches("a.b.c", "a.b.c"));
        assert!(!subject_matches("a.b.c", "a.b"));
        assert!(!subject_matches("a.b", "a.b.c"));
        assert!(subject_matches("a.*.c", "a.x.c"));
        assert!(!subject_matches("a.*.c", "a.x.y.c"));
        assert!(subject_matches("*", "a"));
        assert!(!subject_matches("*", "a.b"));
    }

    #[test]
    fn full_wildcard_needs_a_token_and_must_be_last() {
        assert!(subject_matches("a.>", "a.b"));
        assert!(subject_matches("a.>", "a.b.c.d"));
        assert!(!subject_matches("a.>", "a"));
        assert!(subject_matches(">", "anything.at.all"));
        assert!(!subject_matches("a.>.c", "a.b.c"));
    }

    #[test]
    fn wildcards_in_the_subject_are_literal() {
        assert!(subject_matches("_INBOX.>", "_INBOX.abc.*"));
        assert!(subject_matches("a.*", "a.*"));
        assert!(subject_matches("a.>", "a.>"));
        assert!(!subject_matches("a.b", "a.*"));
        assert!(!subject_matches("a.*", "a.>"));
    }

    #[test]
    fn jetstream_api_subjects() {
        let create = "$JS.API.STREAM.CREATE.ORDERS";
        assert!(subject_matches("$JS.API.STREAM.CREATE.ORDERS", create));
        assert!(!subject_matches("$JS.API.STREAM.INFO.>", create));
        assert!(subject_matches(
            "$JS.API.CONSUMER.CREATE.ORDERS.>",
            "$JS.API.CONSUMER.CREATE.ORDERS.puller.orders.new"
        ));
    }

    #[test]
    fn empty_inputs_never_match() {
        assert!(!subject_matches("", "a"));
        assert!(!subject_matches("a", ""));
    }

    #[test]
    fn deny_wins_and_absent_allow_means_everything() {
        let open = SubjectPermission::default();
        assert!(open.permits("anything"));
        let deny = SubjectPermission {
            allow: None,
            deny: vec!["secret.>".into()],
        };
        assert!(deny.permits("demo.x"));
        assert!(!deny.permits("secret.x"));
        let both = SubjectPermission {
            allow: Some(vec!["demo.>".into()]),
            deny: vec!["demo.private.>".into()],
        };
        assert!(both.permits("demo.x"));
        assert!(!both.permits("demo.private.x"));
        assert!(!both.permits("other"));
        let none = SubjectPermission {
            allow: Some(vec![]),
            deny: vec![],
        };
        assert!(!none.permits("demo.x"));
    }
}
