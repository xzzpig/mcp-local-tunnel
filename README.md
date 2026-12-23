# MCP Local Tunnel · Go 1.0

English · [简体中文](README.zh-CN.md) · [Operations](docs/operations.md) · [Local measurements](docs/measurements.md)

Expose selected MCP tools, prompts and resources from a private network through a self-hosted gateway. One native executable runs the Relay, the Agent and a built-in demo. The Relay serves the management console. No Node.js, Go runtime installation or database is required on the target machine. An upstream program can still require its own runtime.

```mermaid
flowchart LR
  Client -->|Streamable HTTP · HTTPS| Relay
  Agent -->|outbound WSS| Relay
  Agent -->|stdio| Process
  Agent -->|HTTP / SSE| Server
```

This branch replaces the TypeScript implementation. Upgrade both ends together, create new credentials and recreate your policies. The [previous branch](https://github.com/xzzpig/mcp-local-tunnel/tree/feat/self-hosted-gateway) retains the old configuration and OAuth proxy.

## Run the local demo

Get the matching binary from the `native-gateway` artifact of a successful [Actions run](https://github.com/xzzpig/mcp-local-tunnel/actions/workflows/ci.yaml). Choose linux, darwin (macOS) or windows and amd64 (Intel/AMD) or arm64 (including Apple Silicon). Rename it to `tunnel` or `tunnel.exe`. On Unix, run `chmod +x ./tunnel`. To build from source, use the Go version in [go.mod](go.mod) and run `go build -o tunnel .` in the repository root.

In the first terminal, create a new private directory with randomly generated credentials and start the Relay. In PowerShell, use `.\\tunnel.exe` in place of `./tunnel`.

```sh
./tunnel init
./tunnel relay -config tunnel.local/relay.json
```

Start the Agent in a second terminal in the same working directory.

```sh
./tunnel agent -config tunnel.local/agent.json
```

1. Open [the console](http://127.0.0.1:3000/) and enter the `admin` value from `tunnel.local/relay.json`. Check that `home/demo` is online. The console currently uses Simplified Chinese.
2. Set your MCP client to Streamable HTTP, URL `http://127.0.0.1:3000/mcp/home/demo`. Send `Authorization: Bearer <key>`, replacing `<key>` with `clients.assistant.token` from the same file. Keep the admin and device keys private.
3. Call `hello` with `{}`. Expect `Hello from the private network`. Stop each terminal with Ctrl+C. The demo records the current executable path, so update the command if you move the binary.

## Route and authorize

| URL | Demo tool | Scope |
| --- | --- | --- |
| `/mcp` | `home__demo__hello` | All authorized devices |
| `/mcp/home` | `demo__hello` | One device |
| `/mcp/home/demo` | `hello` | One service |
| `/mcp/groups/desk` | `home__demo__hello` | Client grants intersected with group rules |

Rules use `device/service/originalTool`. A single `*` matches a whole segment. The last `*` covers tools only. Grant `home/demo/@resources` or `home/demo/@prompts` explicitly for all resources or prompts of a service. Aliases change display names only. The [example Relay](examples/relay.yaml) renames `hello` to `greet`. The generated demo keeps `hello`.

## Pair a remote device

Run a single Relay behind HTTPS. Forward the Authorization header and WebSocket upgrades on `/ws/`. Keep the console, admin API and metrics on a private network. Generate a device code in the console under 设备与服务 → 配对设备. On the private device, run the following command with the same device name and enter the code within five minutes.

```sh
./tunnel pair -name office -relay https://mcp.example.com -config office.local.yaml
```

The command writes JSON, a valid YAML subset, and refuses to overwrite an existing file. Add services under `servers` using the [Agent example](examples/agent.yaml), then validate and start. Create a client key under 客户端与权限 and grant only the required tools.

```sh
./tunnel validate -mode agent -config office.local.yaml
./tunnel agent -config office.local.yaml
```

## Deployment and development

- [Compose](compose.yaml) · [K3s](deploy/k3s.yaml) · [Helm](deploy/chart) · [systemd](deploy/tunnel-agent.service) · [launchd](deploy/io.tunnel.agent.plist) · [Windows](deploy/agent.ps1)
- [Configuration schema](examples/config.schema.json) · [Operations and limitations](docs/operations.md) · [CI](.github/workflows/ci.yaml)
- `go vet ./...` · `go test -race ./...` · `go test -bench . -benchmem` · `./scripts/build.sh`

Based on the gateway concept from [domdomegg/mcp-local-tunnel](https://github.com/domdomegg/mcp-local-tunnel). [MIT License](LICENSE).
