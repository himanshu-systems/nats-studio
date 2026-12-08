# NATS brokers (Docker) for NATS Studio

A NATS **2.15** server with **JetStream**, **HTTP monitoring** and a **system
account**, for developing and testing NATS Studio. An optional **3-node
cluster** covers topology, routes, cross-server message tracing and R3 streams.

The app's default connection profile targets `nats://127.0.0.1:4222`, the
single node, and needs no credentials.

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
# Single node (nats://127.0.0.1:4222)
docker compose -f deploy/nats/docker-compose.yml up -d

# Also start the 3-node cluster (nats://127.0.0.1:4223,4224,4225)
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

## Users

Defined in [`accounts.conf`](./accounts.conf). **Development only:** the
passwords are in plain text.

| User | Password | Account | Use it for |
| --- | --- | --- | --- |
| *(none)* | | `APP` | Default. Connecting without credentials logs in as `app`. |
| `app` | `app` | `APP` | Normal work: pub/sub, JetStream, KV, Object Store. |
| `limited` | `limited` | `APP` | Testing permission errors: may only use `demo.>`. |
| `sys` | `sys` | `SYS` | Cluster-wide monitoring over NATS (`$SYS.REQ.SERVER.PING.*`), system events, admin requests. |

## Ports

| Service | Client | Monitoring |
| --- | --- | --- |
| `nats` (single node) | 4222 | 8222 |
| `n1` / `n2` / `n3` (cluster profile) | 4223 / 4224 / 4225 | 8223 / 8224 / 8225 |

## Quick checks

```bash
curl -s http://127.0.0.1:8222/healthz          # {"status":"ok"}
curl -s http://127.0.0.1:8222/varz | grep '"version"'
curl -s http://127.0.0.1:8223/routez | grep num_routes   # cluster: 2 per node
```

## Config

- [`nats-server.conf`](./nats-server.conf): the single node.
- [`cluster.conf`](./cluster.conf): shared by the cluster nodes (`SERVER_NAME` comes from the environment).
- [`accounts.conf`](./accounts.conf): accounts and users, included by both.

JetStream state lives in the named volumes `nats-studio-jetstream` and
`nats-studio-n1`…`n3`.
