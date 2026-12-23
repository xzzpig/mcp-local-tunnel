# mcp-local-tunnel

English · [简体中文](README.zh-CN.md)

**A self-hosted MCP gateway for private networks.** Run a Relay on a reachable host and an Agent next to your MCP servers. The Agent opens an outbound WebSocket, so the private network needs no inbound ports. Remote clients use standard Streamable HTTP to discover and call tools.

```mermaid
flowchart LR
    C[MCP Client] -->|HTTPS /mcp| R[Relay]
    A[Agent] -->|WSS /ws| R
    A -->|Streamable HTTP| H[HTTP MCP Server]
    A -->|stdio| S[Local MCP Process]
```

One Agent can connect multiple HTTP and stdio servers. Give each client its own API key and choose which tools it can see and call. Static credentials work without a database, browser login or external identity provider.

## Quick start on one machine

The [Relay](examples/gateway/relay.json) and [Agent](examples/gateway/agent.json) examples expose one tool, `screenshot`, from an **existing** MCP server at `http://127.0.0.1:8000/mcp`. The names `windows` and `cua` identify the device and service. You can run the example on any OS. If your server differs, change the URL in the Agent file and the original tool name in the Relay’s `allow` list.

### 1. Build this fork

Use Node.js 24 LTS and npm. The upstream npm package and container image lack this fork’s gateway extensions. Run these commands in Bash.

```sh
git clone --branch feat/self-hosted-gateway https://github.com/xzzpig/mcp-local-tunnel.git
cd mcp-local-tunnel
npm ci
npm run build
```

### 2. Start the Relay and Agent

Run the following blocks in the **same shell** from the repository root. Generate separate credentials for the device and client. Set `CUA_TOKEN` to the credential your local server already accepts. If it needs no authentication, remove `headers` from the Agent JSON and skip the read and printf commands.

```sh
device_key=$(openssl rand -hex 32)
client_key=$(openssl rand -hex 32)
read -rs -p 'CUA_TOKEN> ' upstream_key
printf '\n'

WINDOWS_AGENT_TOKEN="$device_key" PI_CLIENT_TOKEN="$client_key" \
  node dist/index.js relay --config examples/gateway/relay.json &
relay_pid=$!

WINDOWS_AGENT_TOKEN="$device_key" CUA_TOKEN="$upstream_key" \
  node dist/index.js agent --config examples/gateway/agent.json &
agent_pid=$!
```

### 3. Verify discovery

Wait for the Agent to report its tools. This request lists the tools without taking a screenshot.

```sh
curl -sS http://127.0.0.1:3000/mcp/windows/cua \
  -H "Authorization: Bearer $client_key" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Look for `screenshot` in `result.tools`. To connect an MCP client, select Streamable HTTP, use the same URL and send the client key as a Bearer token on every request. When finished, stop both processes.

```sh
kill "$agent_pid" "$relay_pid"
unset device_key client_key upstream_key agent_pid relay_pid
```

## Choose an endpoint

The route determines the tool name. Connecting another device leaves existing names unchanged.

| Endpoint | Authorized scope | Example tool name |
| --- | --- | --- |
| `/mcp` | All devices | `windows__cua__screenshot` |
| `/mcp/windows` | One device | `cua__screenshot` |
| `/mcp/windows/cua` | One service | `screenshot` |

## Control access

The Relay checks `allow` on both `tools/list` and `tools/call`. Each rule uses `device/service/originalTool`. A whole segment can be `*`. An empty array grants nothing. This Relay configuration gives one client a single tool and another every tool from the same service.

```json
{
  "mode": "relay",
  "host": "127.0.0.1",
  "agents": {
    "windows": {"token": "${WINDOWS_AGENT_TOKEN}"}
  },
  "clients": {
    "viewer": {"token": "${VIEWER_KEY}", "allow": ["windows/cua/screenshot"]},
    "operator": {"token": "${OPERATOR_KEY}", "allow": ["windows/cua/*"]}
  },
  "toolAliases": {"windows/cua/screenshot": "capture"}
}
```

Here the service endpoint advertises `capture`. Permissions still use `screenshot`. The gateway adds no built-in `status` or `restart` tools to this view. Use distinct random keys of at least 32 characters. Only static tokens and upstream HTTP header values expand `${ENV_NAME}` in these examples.

## Connect a private network

1. **Relay** — Run one replica. Connections and pending requests live in memory. Terminate TLS at a reverse proxy, forward `Authorization`, route `/mcp` and its subpaths, and allow WebSocket upgrades on `/ws`. The sample binds to loopback. For a container behind an ingress, set `host` to `0.0.0.0` and restrict direct access to the port.
2. **Agent** — Set `relay` to the public HTTPS root, such as `https://mcp.example.com`. The Agent adds `/ws` and connects over WSS. Keep the upstream URL private. For stdio, add an entry like `"files": {"command": ["node", "/opt/files/server.js"]}` under `servers` and grant access separately.
3. **Client** — Use a URL such as `https://mcp.example.com/mcp/windows/cua`. Give the client only its own API key. Store each credential with the processes that need it. Restart the Relay after rotating or revoking keys and update the affected clients or Agents.

## OAuth and compatibility

Existing OAuth setups can keep `auth.issuer` and the original session-based Agent. Running `node dist/index.js` with an OAuth Agent configuration retains the Stub and Daemon workflow. The `agent` subcommand runs independently of local sessions. OAuth still requires browser login on first use.

In mixed deployments, add `"oidcAccess": {"user-id": ["windows/cua/screenshot"]}` to the Relay to switch that identity to the static device view. Match the configured `userClaim` (default `sub`). Unmapped users retain their own OAuth devices and the original naming rules. See the [OAuth provider guide](docs/oauth.md).

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| HTTP 401 | Check the client key and whether the proxy forwards the Bearer header. |
| HTTP 403 | Check whether any rule grants access to the requested device and service. |
| Empty tool list | Check Agent connectivity, upstream credentials and the original tool name in the rule. |

## Development

Run `npm run build`, `npm run lint` and `npm test` from the repository root. This fork builds on [domdomegg/mcp-local-tunnel](https://github.com/domdomegg/mcp-local-tunnel) under the [MIT License](LICENSE).
