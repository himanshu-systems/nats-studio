# Who may connect to the secured cluster

The 3-node cluster (compose profile `cluster`) is set up the way a deployment
should be: **nobody gets in without credentials the admin issued**. The admin
(the person who deploys NATS, or the technical lead) runs `access.sh`.
Developers receive only their own credentials and the server address.

## How it is secured

- **No anonymous access.** There is no default user: a client without a valid
  user and password, or NKey, is refused with `Authorization Violation`.
- **One user per person, with a role.** The role decides which subjects the
  user may publish and subscribe to, and which JetStream operations they may
  run. See [Roles](#roles).
- **No user's secret in the server config.** Passwords are stored as bcrypt
  hashes, NKeys as public keys. For an NKey user, even the login never sends
  the secret: the server checks a signature.
- **Servers need a password to join the cluster**, so nothing else on the
  network can pose as a fourth node.
- **Monitoring stays private.** NATS monitoring (8223–8225) has no login, so
  it only listens on `127.0.0.1`. Developers use the client ports 4223–4225.

| File | In git | What it is |
| --- | --- | --- |
| [`access.sh`](./access.sh) | yes | The admin tool. |
| [`roles.conf`](./roles.conf) | yes | The roles: permission sets. |
| `users.tsv` | **no** | The user list: name, account, role, password hash or public key. |
| `users.conf` | **no** | Generated from the two above; the servers read it. |
| `deploy/access-secrets/` | **no** | The secrets: each user's password or NKey seed, and the route password. Readable by you only. |

The secrets folder sits outside `deploy/nats`, so it isn't mounted into the
servers. Keep it on the admin's machine, and back it up somewhere safe: a lost
password can be replaced (`passwd`), but nobody can read it back from the
servers.

## First run

From the repo root (Docker must be running):

```bash
deploy/nats/access/access.sh init
docker compose -f deploy/nats/docker-compose.yml --profile cluster up -d --force-recreate n1 n2 n3
```

`init` creates `admin` (full access), `sysadmin` (the system account, for
server-wide monitoring) and the route password. `init --force` starts over:
it revokes everyone.

## Day to day

```bash
A=deploy/nats/access/access.sh
$A add alice developer          # alice logs in with a password
$A add bob readonly --nkey      # bob logs in with an NKey
$A show alice                   # print alice's credentials, to hand over
$A passwd alice                 # new password; the old one stops working at once
$A remove alice                 # revoke: her open connections are closed at once
$A list                         # who has access
$A roles                        # which roles exist
```

Every change is checked by `nats-server` itself before anything is applied.
Then the three nodes reload the config, without a restart and without
dropping anyone else. If the check fails, nothing is reloaded and the
server's error is printed.

## Roles

| Role | Account | May |
| --- | --- | --- |
| `admin` | `APP` | Everything: any subject, create, change and delete streams and consumers. |
| `developer` | `APP` | Publish and subscribe on `demo.>` and `orders.>`, read streams, create and use consumers. Not create, purge or delete streams. |
| `readonly` | `APP` | Subscribe to `demo.>` and `orders.>`, read streams and consumers. No publishing. |
| `system` | `SYS` | Server-wide monitoring over NATS (`$SYS.>`); sees no application data. |

The subjects are examples: edit [`roles.conf`](./roles.conf) to fit the
project, then run `access.sh apply`. A new block such as `TEAM_LEAD = { … }`
becomes the role `team-lead`.

## Handing over credentials

Give each developer:

1. **The address** of a node, such as `nats://<server-ip>:4223`. The `nats`
   CLI and the NATS client libraries also take all three, comma-separated
   (`nats://<server-ip>:4223,nats://<server-ip>:4224,nats://<server-ip>:4225`),
   so they can fail over when a node is down. A NATS Studio profile holds one
   address.
2. **Their credentials**, privately, one person at a time:
   - password users: the user name and the password from `access.sh show <name>`;
   - NKey users: the seed (it starts with `SU`) from `access.sh show <name>`.

In NATS Studio, under **Connections → New profile**, enter the address, then
pick the auth: **Username / password**, or **NKey seed** and paste the seed.
The app keeps secrets in the OS keychain.

## Demo

1. **No credentials:** a profile with *No auth* is refused: "The server
   rejected the credentials." The same happens with a wrong password or an
   unknown user.
2. **A developer** (`alice`): connects. Publishing to `orders.new` works.
   Creating a stream is refused, and the message names what was refused:
   "The server refused publish to "$JS.API.STREAM.CREATE.…"".
3. **A read-only user with an NKey** (`bob`): can browse streams and read
   messages. Publishing is refused.
4. **Revoking:** run `access.sh remove alice` while she is connected. Her
   connection is closed at once, and NATS Studio marks it failed ("the server
   rejected the credentials") instead of retrying.
5. **Rotating:** `access.sh passwd alice`. The old password is refused, the
   new one works.
6. **From another machine:** the client ports 4223–4225 answer, but only with
   credentials. The dev broker (4222) and monitoring (8222–8225) are not
   reachable at all.

Without NATS Studio, the `nats` CLI in Docker shows the same. The password
is read from the environment, so it stays out of the shell history:

```bash
docker run --rm natsio/nats-box nats -s nats://<server-ip>:4223 account info
#   nats: error: setup failed: nats: Authorization Violation
read -rsp 'Password: ' NATS_PASSWORD && export NATS_PASSWORD
docker run --rm -e NATS_USER=alice -e NATS_PASSWORD natsio/nats-box \
  nats -s nats://<server-ip>:4223 account info
```

To see who is connected, as whom: `curl -s 'http://127.0.0.1:8223/connz?auth=true'`
on the server.

## Before a real deployment

This setup secures *who* gets in. Before it faces a real network, also:

- **Turn on TLS.** Without TLS, a password crosses the network in plain text,
  and anyone on the path can read it and every message. NKey logins never
  send the secret, but the messages are still readable. Add a `tls { }` block
  to `cluster.conf` with a certificate for the server's name, and give
  developers `tls://` addresses. Encrypt the routes too if the nodes run on
  different hosts.
- **Firewall.** Open the client ports only to the developers' network. Keep
  the route port (6222) between the servers and monitoring (8222) private.
- **Look after the secrets folder.** Store it encrypted, back it up, and hand
  credentials over one person at a time on a private channel. Remove people
  the day they leave.
- **Many users or teams?** Switch to operator mode (JWTs, managed with
  `nsc`). Accounts and users are then issued and revoked without touching the
  server config, and each person gets a `.creds` file, which NATS Studio
  accepts (*Credentials file (.creds)*).
- **Set limits** per account where it matters: JetStream storage, connections,
  subscriptions.

## Troubleshooting

| Message | Meaning |
| --- | --- |
| `not set up yet` | Run `access.sh init` first. |
| `the cluster config is invalid; nothing was reloaded` | Usually an error in `roles.conf`: the server's message above says where. Fix it, then `access.sh apply`. |
| The cluster doesn't start: `error parsing include file './access/users.conf'` | `access.sh init` hasn't been run. |
| NATS Studio: "The server rejected the credentials." | Wrong user, password or seed, or the user was removed. |
| NATS Studio: "The server refused publish to …" (or subscription to …) | The user's role doesn't allow that subject. Change the role in `roles.conf`, or give the user another role (remove, then add). |
