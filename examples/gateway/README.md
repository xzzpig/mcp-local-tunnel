# 自托管 MCP 网关

本目录提供 [Relay 配置](relay.json) 和 [Agent 配置](agent.json)。示例假设本机 8000 端口已有支持 Streamable HTTP 的 MCP 服务，且提供名为 `screenshot` 的工具。请按实际情况修改 URL 和授权列表。若上游无需认证，删除 `headers` 字段。

## 启动

在这个 fork 的仓库根目录执行 `npm ci` 和 `npm run build`。上游 npm 包和镜像没有这些扩展。示例使用 JSON，可继续用环境变量 `MCP_LOCAL_TUNNEL_CONFIG` 指定配置文件。

分别用 `openssl rand -hex 32` 生成两份独立随机值，用部署环境的 Secret 管理功能注入相应进程。静态凭据至少 32 个字符，禁止复用。只有 Token 和 HTTP Header 值支持 `${ENV_NAME}` 展开，缺失时启动失败。

| 变量 | 需要配置的位置 |
| --- | --- |
| `WINDOWS_AGENT_TOKEN` | Relay 和 windows Agent |
| `PI_CLIENT_TOKEN` | Relay 和外部 MCP 客户端 |
| `CUA_TOKEN` | 仅 Agent，使用上游已有的凭据 |

在 Relay 所在机器运行

```sh
node dist/index.js relay --config examples/gateway/relay.json
```

在内网设备运行

```sh
node dist/index.js agent --config examples/gateway/agent.json
```

示例默认仅供本机联调。跨机器部署时，将 Agent 的 `relay` 改成公网 HTTPS 根地址，如 `https://mcp.example.com`。反向代理必须转发 Authorization 和 /ws 的 WebSocket Upgrade。容器内可将 Relay 的 host 改为 0.0.0.0 并通过受控入口提供 TLS。公网不要使用明文 HTTP。连接和请求状态保存在内存中，请运行单副本。修改或吊销凭据后重启 Relay，更新相应 Agent 或客户端的密钥并重启。

客户端使用 Streamable HTTP，在每次请求中设置 `Authorization: Bearer <PI_CLIENT_TOKEN 的值>`。下列命令查看本机服务的工具列表。

```sh
curl -sS http://127.0.0.1:3000/mcp/windows/cua \
  -H "Authorization: Bearer ${PI_CLIENT_TOKEN}" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## 路由和权限

| 入口 | 示例工具名 |
| --- | --- |
| /mcp | windows__cua__screenshot |
| /mcp/windows | cua__screenshot |
| /mcp/windows/cua | screenshot |

- 每条 `allow` 必须写成 `设备/服务/原始工具名`，支持单个字段为 `*`，如 `windows/cua/*`。空数组拒绝所有工具。多个规则取并集。授权同时适用于工具列表和调用。网关不提供内置 status 和 restart。授权范围内设备离线时，列表为空。
- 设备和服务 ID 最长 63 字符，以英文字母或数字开头，可用点、短横线和单个非末尾下划线。设备名绑定 Token，同名新连接会替换旧连接。请为不同设备配置不同名称和凭据。
- 原始工具名支持英文字母、数字、下划线、点和短横线。可在 relay.json 顶层加 `"toolAliases": {"windows/cua/screenshot": "capture"}`。授权始终使用原始名称。最终名称超过 128 字符的工具在该入口隐藏，可用短别名或更具体的入口访问。别名冲突时请求报错。
- 本地 stdio 服务沿用 `{"command":["node","/path/to/server.js"],"env":{"EXAMPLE":"value"}}` 格式。Token Agent 仅向子进程提供 SDK 默认环境及显式配置的 env，请按需补齐。
- 配置 Agent Token 自动启用常驻模式，不依赖 stdin 或浏览器。使用 SIGTERM 或 SIGINT 退出。未配置 Token 时，`agent` 子命令或 `runtime: "standalone"` 也可让 OAuth Agent 常驻，首次登录仍需浏览器。原有无子命令的 OAuth 配置继续使用 Stub 和 Daemon。

## 与 OAuth 共存

Relay 可保留原有 `auth.issuer` 等配置。默认情况下，OAuth 用户在 /mcp 仍只看到自己通过 OAuth 接入的设备，沿用上游命名和管理工具。若要让指定 OAuth 用户访问静态设备，在 Relay 顶层增加下列映射，键使用 userClaim 对应的稳定用户 ID（默认 sub）。

```json
{
  "oidcAccess": {
    "user-id-from-issuer": ["windows/cua/screenshot"]
  }
}
```

映射用户的 /mcp 切换到静态设备视图，按映射授权，也可访问设备和服务路径。未映射用户保持原行为。纯静态部署省略 auth 和 oidcAccess，无需 OIDC。
