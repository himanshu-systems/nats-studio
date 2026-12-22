# NATS brokers (Docker) for NATS Studio

Two NATS **2.15** setups with **JetStream** and **HTTP monitoring**:

- **The dev broker**, a single node for developing and testing NATS Studio.
  It lets anyone in (no credentials needed) and has one fixture user per
  access-control case, so it listens **on this machine only**.
- **The secured cluster**, three nodes (compose profile `cluster`) set up like
  a real deployment: **every client must log in**, and the admin decides who
  may, with which role. This one is open to the network. Use it to show that a
  developer given the address gets in only with their own user and password
  or NKey. See [`access/README.md`](./access/README.md).

The app's default connection profile targets `nats://127.0.0.1:4222`, the dev
broker, and needs no credentials.

## Install Docker (Linux)

```bash
sudo apt install docker.io docker-compose-v2      # Ubuntu / Debian
sudo usermod -aG docker "$USER"                   # then log out and back in
docker compose version                            # check it works
```

On macOS or Windows, install Docker Desktop instead.

## Usage

Run from the repo root:

```bash
# Dev broker (nats://127.0.0.1:4222)
docker compose -f deploy/nats/docker-compose.yml up -d

# Secured cluster: create the admin user and the route secret once, then start
deploy/nats/access/access.sh init
docker compose -f deploy/nats/docker-compose.yml --profile cluster up -d

# Status / logs
docker compose -f deploy/nats/docker-compose.yml --profile cluster ps
docker compose -f deploy/nats/docker-compose.yml logs -f

# Stop (keeps JetStream data) / stop and wipe data
docker compose -f deploy/nats/docker-compose.yml --profile cluster down
docker compose -f deploy/nats/docker-compose.yml --profile cluster down -v
```

Port 4222 must be free. If a native `nats-server` is already running, stop it
first.

## Dev broker users

Defined in [`accounts.conf`](./accounts.conf). **Development only:** each
password is the user name, in plain text.

| User | Account | Use it for |
| --- | --- | --- |
| *(none)* | `APP` | Default. Connecting without credentials logs in as `app`. |
| `app` | `APP` | Normal work: pub/sub, JetStream, KV, Object Store. |
| `limited` | `APP` | Permission errors: may only use `demo.>`. |
| `readonly` | `APP` | JetStream read-only: lists and reads work, every change is refused. |
| `nouserinfo` | `APP` | May not ask the server who it is (`$SYS.REQ.USER.INFO`). |
| `teaminbox` | `APP` | Replies only reach it with the inbox prefix `_INBOX_team`. |
| `denylist` | `APP` | Everything except `secret.>`. |
| `responder` | `APP` | May only answer requests it receives on `svc.>`. |
| `partner` | `PARTNER` | Serves `partner.api.>` and `partner.events.>`, which `APP` imports. |
| `sys` | `SYS` | Cluster-wide monitoring over NATS (`$SYS.REQ.SERVER.PING.*`), system events, admin requests. |

The secured cluster has none of these: its users are the ones the admin adds
with [`access/access.sh`](./access/access.sh).

## Ports

| Service | Client | Monitoring | Reachable from |
| --- | --- | --- | --- |
| `nats` (dev broker) | 4222 | 8222 | this machine only |
| `n1` / `n2` / `n3` (secured cluster) | 4223 / 4224 / 4225 | 8223 / 8224 / 8225 | client ports: the network, login required. Monitoring: this machine only |

NATS monitoring has no login of its own, so its ports stay on `127.0.0.1`.

## Quick checks

```bash
curl -s http://127.0.0.1:8222/healthz          # {"status":"ok"}
curl -s http://127.0.0.1:8222/varz | grep '"version"'
curl -s http://127.0.0.1:8223/routez | grep num_routes   # cluster: routes up
```

## Config

- [`nats-server.conf`](./nats-server.conf): the dev broker, with
  [`accounts.conf`](./accounts.conf), its accounts and fixture users.
- [`cluster.conf`](./cluster.conf): shared by the cluster nodes
  (`SERVER_NAME` comes from the environment). It includes
  `access/users.conf`, which [`access/access.sh`](./access/access.sh)
  generates from the user list and [`access/roles.conf`](./access/roles.conf).

JetStream state lives in the named volumes `nats-studio-jetstream` and
`nats-studio-n1`…`n3`.
