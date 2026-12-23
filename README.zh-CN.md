# MCP Local Tunnel · Go 1.0

[English](README.md) · 简体中文 · [运维手册](docs/operations.md) · [本地实测](docs/measurements.md)

在自托管网关上按需开放内网 MCP 工具、提示词和资源。Relay、Agent 和演示服务共用一个原生可执行文件，管理台内嵌在 Relay 中。运行网关无需安装 Node.js、Go 或数据库。自行接入的上游程序仍可能依赖各自的运行环境。

```mermaid
flowchart LR
  Client -->|Streamable HTTP · HTTPS| Relay
  Agent -->|outbound WSS| Relay
  Agent -->|stdio| Process
  Agent -->|HTTP / SSE| Server
```

本分支完全重写了 TypeScript 版本。请同时更新两端，重新生成凭据并配置权限。[旧分支](https://github.com/xzzpig/mcp-local-tunnel/tree/feat/self-hosted-gateway)保留原配置和 OAuth 代理实现。

## 本机快速体验

在 [Actions](https://github.com/xzzpig/mcp-local-tunnel/actions/workflows/ci.yaml) 成功运行的记录中下载 `native-gateway` 构建产物。按系统选择 linux、darwin（macOS）或 windows，按 CPU 选择 amd64（Intel/AMD）或 arm64（含 Apple Silicon）。将文件重命名为 `tunnel` 或 `tunnel.exe`，Unix 系统执行 `chmod +x ./tunnel`。也可使用 [go.mod](go.mod) 指定的 Go 版本，在仓库根目录执行 `go build -o tunnel .` 从源码构建。

在第一个终端创建包含随机凭据的独立目录，随后启动 Relay。在 PowerShell 中请把 `./tunnel` 换成 `.\\tunnel.exe`。

```sh
./tunnel init
./tunnel relay -config tunnel.local/relay.json
```

在同一工作目录打开第二个终端，启动 Agent。

```sh
./tunnel agent -config tunnel.local/agent.json
```

1. 打开[管理台](http://127.0.0.1:3000/)，输入 `tunnel.local/relay.json` 中的 `admin` 值。确认设备与服务页中的 `home/demo` 已上线。
2. 在 MCP 客户端选择 Streamable HTTP，地址填 `http://127.0.0.1:3000/mcp/home/demo`。请求头为 `Authorization: Bearer <key>`，将 `<key>` 换成同一文件中的 `clients.assistant.token`。不要给客户端分发管理密钥或设备密钥。
3. 用空参数 `{}` 调用 `hello`，应收到 `Hello from the private network`。在两个终端分别按 Ctrl+C 即可停止。演示配置记录了可执行文件的绝对路径，移动文件后需同步更新。

## 路由与授权

| 入口 | 演示工具名 | 范围 |
| --- | --- | --- |
| `/mcp` | `home__demo__hello` | 所有已授权设备 |
| `/mcp/home` | `demo__hello` | 指定设备 |
| `/mcp/home/demo` | `hello` | 指定服务 |
| `/mcp/groups/desk` | `home__demo__hello` | 客户端与分组授权的交集 |

规则格式为 `设备/服务/原始工具名`，每一段可使用 `*`。最后一段的 `*` 只匹配工具。若需开放服务的全部资源或提示词，分别授权 `home/demo/@resources` 或 `home/demo/@prompts`。别名只改变对外名称。[示例 Relay](examples/relay.yaml) 把 `hello` 改名为 `greet`，自动生成的演示配置保留 `hello`。

## 配对内网设备

在 HTTPS 入口后部署单副本 Relay，透传 Authorization 头和 `/ws/` 的 WebSocket 升级请求。管理台、管理 API 和指标仅对私网开放。在「设备与服务 → 配对设备」生成配对码，在内网设备上使用相同的设备名执行以下命令，五分钟内输入一次性配对码。

```sh
./tunnel pair -name office -relay https://mcp.example.com -config office.local.yaml
```

配对命令写入 YAML 兼容的 JSON，不会覆盖已有文件。参考 [Agent 示例](examples/agent.yaml)填写 `servers`，再校验并启动。在「客户端与权限」签发客户端密钥，只授权需要的工具。

```sh
./tunnel validate -mode agent -config office.local.yaml
./tunnel agent -config office.local.yaml
```

## 部署与开发

- [Compose](compose.yaml) · [K3s](deploy/k3s.yaml) · [Helm](deploy/chart) · [systemd](deploy/tunnel-agent.service) · [launchd](deploy/io.tunnel.agent.plist) · [Windows](deploy/agent.ps1)
- [配置 Schema](examples/config.schema.json) · [运维说明和已知限制](docs/operations.md) · [自动构建](.github/workflows/ci.yaml)
- `go vet ./...` · `go test -race ./...` · `go test -bench . -benchmem` · `./scripts/build.sh`

网关设计源自 [domdomegg/mcp-local-tunnel](https://github.com/domdomegg/mcp-local-tunnel)，采用 [MIT 许可证](LICENSE)。
