//! The session identity (ADR-0023 §2.1): who the server says a connection is,
//! and what its permissions allow. Asked with `$SYS.REQ.USER.INFO`, which any
//! user may send on NATS 2.10 and later unless its permissions forbid it.

use ns_core::{CoreError, DomainError, ErrorCode, SubjectPermission};
use ns_types::{
    CapabilityAccess, CapabilityCheckDto, IdentitySource, SessionIdentityDto, SubjectPermissionDto,
};
use serde::Deserialize;

pub(crate) const USER_INFO_SUBJECT: &str = "$SYS.REQ.USER.INFO";

/// Stands in for "any name" in a checked subject. A permission listing only
/// particular names (one stream, say) won't match it.
const ANY: &str = "NS_STUDIO_ANY";

#[derive(Deserialize)]
struct Reply {
    server: Option<ServerPart>,
    data: Option<UserInfo>,
    error: Option<ApiError>,
}

#[derive(Deserialize)]
struct ServerPart {
    name: Option<String>,
    cluster: Option<String>,
}

#[derive(Deserialize)]
struct UserInfo {
    user: Option<String>,
    account: Option<String>,
    account_name: Option<String>,
    permissions: Option<Permissions>,
    /// Time left before the credentials expire, in nanoseconds (Go `time.Duration`).
    expires: Option<u64>,
}

#[derive(Deserialize)]
struct Permissions {
    publish: Option<PermList>,
    subscribe: Option<PermList>,
    responses: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct PermList {
    allow: Option<Vec<String>>,
    deny: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct ApiError {
    description: Option<String>,
}

/// The identity in a `$SYS.REQ.USER.INFO` reply. `inbox_prefix` is the one
/// the connection uses for replies (`_INBOX` by default).
pub(crate) fn from_user_info(payload: &[u8], inbox_prefix: &str) -> SessionIdentityDto {
    let reply: Reply = match serde_json::from_slice(payload) {
        Ok(reply) => reply,
        Err(e) => return unknown(format!("The server's answer could not be read: {e}.")),
    };
    if let Some(error) = reply.error {
        let why = error
            .description
            .unwrap_or_else(|| "no reason given".to_owned());
        return unknown(format!("The server would not say who this user is: {why}."));
    }
    let Some(data) = reply.data else {
        return unknown("The server's answer named no user.".to_owned());
    };
    let permissions = data.permissions;
    let publish = permissions
        .as_ref()
        .and_then(|p| p.publish.as_ref())
        .map(to_dto);
    let subscribe = permissions
        .as_ref()
        .and_then(|p| p.subscribe.as_ref())
        .map(to_dto);
    let allow_responses = permissions.as_ref().is_some_and(|p| p.responses.is_some());
    let checks = checks(
        &to_permission(publish.as_ref()),
        &to_permission(subscribe.as_ref()),
        inbox_prefix,
    );
    let (server_name, cluster) = reply.server.map_or((None, None), |s| {
        (s.name, s.cluster.filter(|c| !c.is_empty()))
    });
    SessionIdentityDto {
        source: IdentitySource::Server,
        user: data.user,
        account: data.account_name.filter(|n| !n.is_empty()).or(data.account),
        server_name,
        cluster,
        publish,
        subscribe,
        allow_responses,
        expires_in_secs: data
            .expires
            .filter(|ns| *ns > 0)
            .map(|ns| ns / 1_000_000_000),
        checks,
        reason: None,
    }
}

/// Why the identity can't be known, from the error the request ended with.
pub(crate) fn from_request_error(err: &CoreError) -> SessionIdentityDto {
    let reason = match err.code() {
        ErrorCode::PermissionDenied => format!(
            "This user may not ask the server who it is: publishing to {USER_INFO_SUBJECT} isn't allowed."
        ),
        ErrorCode::NoResponders | ErrorCode::RequestTimeout | ErrorCode::ConnectionTimeout => {
            format!("The server didn't answer {USER_INFO_SUBJECT}. It needs NATS 2.10 or later.")
        }
        _ => format!("Asking the server who this user is failed: {err}."),
    };
    unknown(reason)
}

fn unknown(reason: String) -> SessionIdentityDto {
    SessionIdentityDto {
        source: IdentitySource::Unknown,
        user: None,
        account: None,
        server_name: None,
        cluster: None,
        publish: None,
        subscribe: None,
        allow_responses: false,
        expires_in_secs: None,
        checks: Vec::new(),
        reason: Some(reason),
    }
}

fn to_dto(list: &PermList) -> SubjectPermissionDto {
    SubjectPermissionDto {
        allow: list.allow.clone(),
        deny: list.deny.clone().unwrap_or_default(),
    }
}

fn to_permission(dto: Option<&SubjectPermissionDto>) -> SubjectPermission {
    dto.map_or_else(SubjectPermission::default, |d| SubjectPermission {
        allow: d.allow.clone(),
        deny: d.deny.clone(),
    })
}

/// Representative operations, checked against concrete subjects. Each family
/// is `<prefix><name>…`; the shown pattern puts `*` where a name goes.
fn checks(
    publish: &SubjectPermission,
    subscribe: &SubjectPermission,
    inbox_prefix: &str,
) -> Vec<CapabilityCheckDto> {
    let any_name = |prefix: &str, tokens: usize| {
        let names = vec![ANY; tokens].join(".");
        format!("{prefix}{names}")
    };
    let pattern = |prefix: &str, tokens: usize| format!("{prefix}{}", vec!["*"; tokens].join("."));
    let family = |id: &str, prefixes: &[&str], tokens: usize| {
        let best = prefixes
            .iter()
            .map(|prefix| access(publish, &any_name(prefix, tokens), prefix))
            .max_by_key(|a| rank(*a))
            .unwrap_or(CapabilityAccess::No);
        CapabilityCheckDto {
            id: id.to_owned(),
            access: best,
            subject: pattern(prefixes[0], tokens),
        }
    };
    let inbox = format!("{inbox_prefix}.");
    vec![
        CapabilityCheckDto {
            id: "streams.list".to_owned(),
            access: if publish.permits("$JS.API.STREAM.LIST") {
                CapabilityAccess::Yes
            } else {
                CapabilityAccess::No
            },
            subject: "$JS.API.STREAM.LIST".to_owned(),
        },
        family(
            "messages.read",
            &["$JS.API.STREAM.MSG.GET.", "$JS.API.DIRECT.GET."],
            1,
        ),
        family("streams.create", &["$JS.API.STREAM.CREATE."], 1),
        family("streams.delete", &["$JS.API.STREAM.DELETE."], 1),
        family(
            "consumers.create",
            &[
                "$JS.API.CONSUMER.CREATE.",
                "$JS.API.CONSUMER.DURABLE.CREATE.",
            ],
            2,
        ),
        CapabilityCheckDto {
            id: "replies".to_owned(),
            // The reply subscription async-nats makes: `<prefix>.<id>.*`.
            access: access(subscribe, &format!("{inbox}{ANY}.*"), &inbox),
            subject: format!("{inbox}>"),
        },
    ]
}

/// `yes` if `any_name` is permitted; `partial` if some allowed pattern under
/// `prefix` is (particular names only); otherwise `no`.
fn access(permission: &SubjectPermission, any_name: &str, prefix: &str) -> CapabilityAccess {
    if permission.permits(any_name) {
        return CapabilityAccess::Yes;
    }
    let some = permission.allow.as_ref().is_some_and(|allow| {
        allow
            .iter()
            .any(|p| p.starts_with(prefix) && permission.permits(p))
    });
    if some {
        CapabilityAccess::Partial
    } else {
        CapabilityAccess::No
    }
}

fn rank(access: CapabilityAccess) -> u8 {
    match access {
        CapabilityAccess::No => 0,
        CapabilityAccess::Partial => 1,
        CapabilityAccess::Yes => 2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `$SYS.REQ.USER.INFO` as nats-server 2.15.3 answered it for the
    /// secured cluster's `developer` role.
    const ALICE: &str = r#"{"server":{"name":"n1","host":"0.0.0.0","id":"NA4M","cluster":"studio-cluster","ver":"2.15.3","jetstream":true},
      "data":{"user":"alice","account":"APP","account_name":"APP","permissions":{
        "publish":{"allow":["demo.>","orders.>","$SYS.REQ.USER.INFO","$JS.API.INFO","$JS.API.STREAM.NAMES","$JS.API.STREAM.LIST",
          "$JS.API.STREAM.INFO.>","$JS.API.STREAM.MSG.GET.>","$JS.API.DIRECT.GET.>","$JS.API.CONSUMER.>","$JS.ACK.>","$JS.FC.>"]},
        "subscribe":{"allow":["demo.>","orders.>","_INBOX.>"]}}}}"#;

    fn access_of(identity: &SessionIdentityDto, id: &str) -> CapabilityAccess {
        identity
            .checks
            .iter()
            .find(|c| c.id == id)
            .unwrap_or_else(|| panic!("no check {id}"))
            .access
    }

    #[test]
    fn reads_user_account_server_and_permissions() {
        let me = from_user_info(ALICE.as_bytes(), "_INBOX");
        assert_eq!(me.source, IdentitySource::Server);
        assert_eq!(me.user.as_deref(), Some("alice"));
        assert_eq!(me.account.as_deref(), Some("APP"));
        assert_eq!(me.server_name.as_deref(), Some("n1"));
        assert_eq!(me.cluster.as_deref(), Some("studio-cluster"));
        let publish = me.publish.as_ref().expect("publish limits");
        assert_eq!(publish.allow.as_ref().map(Vec::len), Some(12));
        assert!(publish.deny.is_empty());
        assert!(!me.allow_responses);
        assert_eq!(me.expires_in_secs, None);
    }

    #[test]
    fn a_developer_reads_and_consumes_but_does_not_manage_streams() {
        let me = from_user_info(ALICE.as_bytes(), "_INBOX");
        assert_eq!(access_of(&me, "streams.list"), CapabilityAccess::Yes);
        assert_eq!(access_of(&me, "messages.read"), CapabilityAccess::Yes);
        assert_eq!(access_of(&me, "consumers.create"), CapabilityAccess::Yes);
        assert_eq!(access_of(&me, "replies"), CapabilityAccess::Yes);
        assert_eq!(access_of(&me, "streams.create"), CapabilityAccess::No);
        assert_eq!(access_of(&me, "streams.delete"), CapabilityAccess::No);
    }

    #[test]
    fn no_permissions_means_everything() {
        let me = from_user_info(
            br#"{"server":{"name":"dev"},"data":{"user":"app","account":"APP"}}"#,
            "_INBOX",
        );
        assert_eq!(me.publish, None);
        assert_eq!(me.subscribe, None);
        assert!(me.checks.iter().all(|c| c.access == CapabilityAccess::Yes));
    }

    #[test]
    fn particular_names_are_partial_and_deny_wins() {
        let me = from_user_info(
            br#"{"data":{"user":"ops","account":"APP","permissions":{
              "publish":{"allow":["$JS.API.STREAM.CREATE.ORDERS","$JS.API.STREAM.DELETE.*"],"deny":["$JS.API.STREAM.DELETE.*"]},
              "subscribe":{"allow":["_INBOX_team.>"]},
              "responses":{"max":1,"ttl":0}},"expires":90000000000}}"#,
            "_INBOX",
        );
        assert_eq!(access_of(&me, "streams.create"), CapabilityAccess::Partial);
        assert_eq!(access_of(&me, "streams.delete"), CapabilityAccess::No);
        // Replies come in under `_INBOX`, which this user may not subscribe to.
        assert_eq!(access_of(&me, "replies"), CapabilityAccess::No);
        assert!(me.allow_responses);
        assert_eq!(me.expires_in_secs, Some(90));
        // With the right inbox prefix they do arrive.
        let fixed = from_user_info(
            br#"{"data":{"user":"ops","permissions":{"subscribe":{"allow":["_INBOX_team.>"]}}}}"#,
            "_INBOX_team",
        );
        assert_eq!(access_of(&fixed, "replies"), CapabilityAccess::Yes);
    }

    #[test]
    fn errors_and_garbage_become_unknown_with_a_reason() {
        let refused = from_user_info(br#"{"error":{"code":403,"description":"nope"}}"#, "_INBOX");
        assert_eq!(refused.source, IdentitySource::Unknown);
        assert!(refused.reason.unwrap().contains("nope"));
        let garbage = from_user_info(b"not json", "_INBOX");
        assert_eq!(garbage.source, IdentitySource::Unknown);
        let denied = from_request_error(&CoreError::coded(
            ErrorCode::PermissionDenied,
            "permission denied: the server refused publish to \"$SYS.REQ.USER.INFO\"",
            false,
        ));
        assert!(denied.reason.unwrap().contains("may not ask"));
        let old = from_request_error(&CoreError::coded(
            ErrorCode::NoResponders,
            "no responders",
            false,
        ));
        assert!(old.reason.unwrap().contains("2.10"));
    }
}
