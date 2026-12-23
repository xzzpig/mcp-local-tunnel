# mcp-local-tunnel

[English](README.md) · 简体中文

**一个让外网客户端访问内网 MCP 工具的自托管网关。** 在外网可达的主机上运行 Relay，在内网 MCP 服务旁运行 Agent。Agent 主动建立 WebSocket 连接，内网无需开放入站端口。外网客户端通过标准 Streamable HTTP 发现和调用工具。

```mermaid
flowchart LR
    C[MCP Client] -->|HTTPS /mcp| R[Relay]
    A[Agent] -->|WSS /ws| R
    A -->|Streamable HTTP| H[HTTP MCP Server]
    A -->|stdio| S[Local MCP Process]
```

一个 Agent 可以连接多个 HTTP 和 stdio 服务。每个客户端使用独立的 API Key，按授权范围查看和调用工具。使用静态凭据时，无需数据库、浏览器登录或外部身份服务。

## 在一台机器上跑通示例

[Relay 配置](examples/gateway/relay.json)和 [Agent 配置](examples/gateway/agent.json)示例只开放一个工具 `screenshot`。示例假设你**已有**运行在 `http://127.0.0.1:8000/mcp` 的 MCP 服务。`windows` 和 `cua` 分别是设备和服务的标识，示例不限操作系统。使用其他服务时，请修改 Agent 中的 URL 和 Relay 授权列表 `allow` 中的原始工具名。

### 1. 从本仓库构建

建议使用 Node.js 24 LTS 和 npm。上游 npm 包和容器镜像未包含本分支的网关扩展。以下命令适用于 Bash。

```sh
git clone --branch feat/self-hosted-gateway https://github.com/xzzpig/mcp-local-tunnel.git
cd mcp-local-tunnel
npm ci
npm run build
```

### 2. 启动 Relay 和 Agent

在仓库根目录的**同一个终端**中依次执行下列命令。设备和客户端各用一份随机凭据。提示输入 `CUA_TOKEN` 时，填入本地 MCP 服务已有的令牌。如果本地服务无需认证，删除 Agent 配置中的 `headers`，并跳过输入令牌的两行命令。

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

### 3. 验证工具发现

等 Agent 输出已注册的工具后，执行下面的请求。它只列出工具，不会触发截图。

```sh
curl -sS http://127.0.0.1:3000/mcp/windows/cua \
  -H "Authorization: Bearer $client_key" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

预期在 `result.tools` 中看到 `screenshot`。在 MCP 客户端中选择 Streamable HTTP，填写同一 URL，并在每次请求中用 Bearer 认证传入客户端密钥。测试结束后，可停止两个进程。

```sh
kill "$agent_pid" "$relay_pid"
unset device_key client_key upstream_key agent_pid relay_pid
```

## 选择客户端入口

工具名由访问路径决定。其他设备上线或离线时，已有工具的名称保持不变。

| 访问路径 | 授权范围内可见的工具 | 工具名示例 |
| --- | --- | --- |
| `/mcp` | 所有设备 | `windows__cua__screenshot` |
| `/mcp/windows` | 指定设备 | `cua__screenshot` |
| `/mcp/windows/cua` | 指定服务 | `screenshot` |

## 配置访问权限

Relay 在 `tools/list` 和 `tools/call` 时都会检查 `allow`。规则格式为 `设备/服务/原始工具名`，每一段都可以单独写成 `*`。空数组不授予任何工具。下面的 Relay 配置只允许一个客户端截图，另一个客户端可以使用该服务的全部工具。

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

此时服务入口显示的工具名是 `capture`，授权规则仍使用 `screenshot`。网关不会在这个视图中额外提供内置的 `status` 和 `restart` 工具。每份随机密钥至少 32 个字符，不能复用。示例中只有静态令牌和上游 HTTP 请求头的值支持 `${ENV_NAME}` 环境变量替换。

## 接入内网设备

1. **公网 Relay**。连接和待处理请求保存在内存中，请运行单副本。在反向代理上启用 TLS，转发 `Authorization`、`/mcp` 及其子路径，并允许 `/ws` 升级到 WebSocket。示例只监听本机回环地址。如果容器位于 Ingress 后面，可将 `host` 改为 `0.0.0.0` 并限制直接访问端口。
2. **内网 Agent**。将 `relay` 改为公网 HTTPS 根地址，例如 `https://mcp.example.com`。Agent 自动添加 `/ws` 并通过 WSS 连接。上游服务仍使用内网地址。接入 stdio 时，可在 `servers` 下添加 `"files": {"command": ["node", "/opt/files/server.js"]}`，再单独授予访问权限。
3. **外网客户端**。使用类似 `https://mcp.example.com/mcp/windows/cua` 的地址。客户端只需要自己的 API Key。按进程分别注入所需凭据，轮换或吊销密钥后重启 Relay，并更新受影响的客户端或 Agent。

## OAuth 与上游兼容性

原有 OAuth 部署可以保留 `auth.issuer` 和会话模式。使用原有 OAuth Agent 配置运行 `node dist/index.js` 时，仍由 Stub 和 Daemon 管理会话。使用 `agent` 子命令可独立常驻运行。OAuth 首次登录仍需要浏览器。

在混合部署中，可在 Relay 顶层添加 `"oidcAccess": {"user-id": ["windows/cua/screenshot"]}`，将指定用户切换到静态设备视图。用户 ID 应与 `userClaim` 对应，默认取 `sub`。未映射用户继续访问自己的 OAuth 设备，并沿用原有命名规则。详见 [OAuth 身份服务配置指南（英文）](docs/oauth.md)。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| HTTP 401 | 检查客户端密钥和代理是否转发了 Bearer 认证头。 |
| HTTP 403 | 检查授权规则是否包含请求的设备和服务。 |
| 工具列表为空 | 检查 Agent 是否在线、上游凭据是否正确，以及授权规则中的原始工具名是否匹配。 |

## 开发与许可

在仓库根目录执行 `npm run build`、`npm run lint` 和 `npm test`。本项目基于 [domdomegg/mcp-local-tunnel](https://github.com/domdomegg/mcp-local-tunnel) 二次开发，采用 [MIT 许可证](LICENSE)。
