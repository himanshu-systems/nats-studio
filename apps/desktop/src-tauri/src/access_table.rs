//! Every IPC command and the access level it needs (ADR-0020). Test-only: it
//! reads the sources, so a command that is added without being classified, or
//! whose body doesn't do the check its class promises, fails `cargo test`.

use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Gate {
    /// App-level, or only names and settings: every level may call it.
    Open,
    Read,
    Write,
    /// Decided per request by `publish_access`.
    Publish,
    /// Read, plus Write when it joins a queue group.
    Subscribe,
    /// Read, plus Write when a fetch would take the message (`fetch_access`).
    Fetch,
}

use Gate::{Fetch, Open, Publish, Read, Subscribe, Write};

const COMMANDS: &[(&str, Gate)] = &[
    // app, settings, profiles, connection lifecycle
    ("app_info", Open),
    ("app_health", Open),
    ("settings_get", Open),
    ("settings_update", Open),
    ("ui_set_scale", Open),
    ("log_query", Open),
    ("connection_list_profiles", Open),
    ("connection_create_profile", Open),
    ("connection_update_profile", Open),
    ("connection_delete_profile", Open),
    ("connection_connect", Open),
    ("connection_disconnect", Open),
    ("connection_list", Open),
    ("connection_get_status", Open),
    ("connection_ping", Open),
    ("connection_identity", Open),
    ("saved_requests_list", Open),
    ("saved_requests_create", Open),
    ("saved_requests_update", Open),
    ("saved_requests_delete", Open),
    ("pubsub_unsubscribe", Open),
    ("pubsub_ack", Open),
    // names and settings
    ("js_account_info", Open),
    ("js_list_streams", Open),
    ("js_get_stream", Open),
    ("js_stream_subjects", Open),
    ("js_list_consumers", Open),
    ("js_list_buckets", Open),
    ("js_kv_keys", Open),
    ("js_list_object_buckets", Open),
    ("js_list_objects", Open),
    // data
    ("pubsub_subscribe", Subscribe),
    ("js_get_messages", Read),
    ("js_fetch_messages", Fetch),
    ("js_kv_get", Read),
    ("js_get_object", Read),
    ("js_object_get_file", Read),
    ("js_kv_history", Read),
    ("js_kv_watch", Read),
    ("monitor_varz", Read),
    ("monitor_connz", Read),
    // changes
    ("pubsub_publish", Publish),
    ("pubsub_request", Write),
    ("js_create_stream", Write),
    ("js_update_stream", Write),
    ("js_delete_stream", Write),
    ("js_purge_stream", Write),
    ("js_create_consumer", Write),
    ("js_update_consumer", Write),
    ("js_delete_consumer", Write),
    ("js_delete_message", Write),
    ("js_kv_put", Write),
    ("js_kv_delete", Write),
    ("js_kv_create_bucket", Write),
    ("js_delete_object", Write),
    ("js_object_create_bucket", Write),
    ("js_pause_consumer", Write),
    ("js_resume_consumer", Write),
    ("js_kv_delete_bucket", Write),
    ("js_object_delete_bucket", Write),
    ("js_object_put", Write),
    ("js_object_put_file", Write),
];

/// The commands the app registers, from `generate_handler!` in `main.rs`.
fn registered() -> Vec<&'static str> {
    let main = include_str!("main.rs");
    let list = main
        .split_once("generate_handler![")
        .and_then(|(_, rest)| rest.split_once(']'))
        .expect("main.rs has a generate_handler! list")
        .0;
    list.split(',')
        .filter_map(|entry| entry.trim().strip_prefix("commands::"))
        .collect()
}

/// Each command's body in `commands.rs`, by name.
fn bodies() -> BTreeMap<&'static str, &'static str> {
    include_str!("commands.rs")
        // At the start of a line: the module docs mention the attribute too.
        .split("\n#[tauri::command]")
        .skip(1)
        .map(|chunk| {
            let name = chunk
                .split_once("fn ")
                .and_then(|(_, rest)| rest.split_once('('))
                .expect("a command is a function")
                .0;
            (name, chunk)
        })
        .collect()
}

fn gate_of(body: &str) -> Gate {
    let read = body.contains("Access::Read");
    let write = body.contains("Access::Write");
    if body.contains("fetch_access(") && read {
        return Fetch;
    }
    match (body.contains("publish_access("), read, write) {
        (true, _, _) => Publish,
        (false, true, true) => Subscribe,
        (false, true, false) => Read,
        (false, false, true) => Write,
        (false, false, false) => Open,
    }
}

#[test]
fn every_registered_command_is_classified() {
    let mut registered = registered();
    let mut classified: Vec<&str> = COMMANDS.iter().map(|(name, _)| *name).collect();
    registered.sort_unstable();
    classified.sort_unstable();
    assert_eq!(
        registered, classified,
        "add new commands to COMMANDS with the access they need"
    );
}

#[test]
fn every_command_checks_the_access_its_class_says() {
    let bodies = bodies();
    for (name, gate) in COMMANDS {
        let body = bodies
            .get(name)
            .unwrap_or_else(|| panic!("{name} is not in commands.rs"));
        assert_eq!(gate_of(body), *gate, "{name}");
    }
}
