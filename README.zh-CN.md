<div align="center">
  <img src="packages/web/public/favicon.svg" width="60" height="60" alt="gemini-agent-mcp logo" />
  <h1>gemini-agent-mcp</h1>
  <p>
    <a href="https://github.com/XTxiaoting14332/gemini-agent-mcp/actions/workflows/ci.yml"><img src="https://github.com/XTxiaoting14332/gemini-agent-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://m8ven.ai/mcp/xtxiaoting14332-gemini-agent-mcp-y2pv8v?s=readme"><img src="https://m8ven.ai/badge/mcp/xtxiaoting14332-gemini-agent-mcp-y2pv8v" alt="M8ven Score" /></a>
    <a href="https://github.com/XTxiaoting14332/gemini-agent-mcp/releases"><img src="https://img.shields.io/github/v/release/XTxiaoting14332/gemini-agent-mcp?include_prereleases" alt="Release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue.svg" alt="License: GPL-3.0" /></a>
    <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/Client-Go%201.24+-00ADD8?logo=go&logoColor=white" alt="Go Client" />
  </p>
</div>

[English README](README.md)

一个远程 MCP（Model Context Protocol）代理工具链，由云端/自托管网关、Web 控制台与 Go 本地客户端组成，用于让 Gemini Web 或 CLI 客户端穿透内网操作本地机器工作区、编辑代码、追踪 Diff 并按策略执行命令。

## 架构概览

```text
Gemini Web / CLI
   │  HTTPS (POST/GET /mcp/<deviceId>, Bearer 或 X-Gateway-Token)
   ▼
网关服务端 (Cloudflare Workers 或自托管 workerd)
   ├── RegistryHub (SQLite DO)  ── 设备注册表、clientToken、PBKDF2 管理员密码
   ├── RelayHub[deviceId] (SQLite DO + WebSocket Hibernation)
   │      ├── 工作区、Diff 记录、命令日志、待审批队列、设备 gatewayToken
   │      └── /ws/ui (向 Web 控制台推送实时状态)
   └── ASSETS (packages/web 静态前端)
          ▲
          │  出站 WSS (/ws/client, X-Client-Token + X-Device-Id)
          ▼
本地 Go 客户端 (gemini-mcp)
   └── ~/.gemini-mcp/config.json  ── serverUrl, clientToken, deviceId, mcpUrl, gatewayToken
```

每台接入的设备都会获得独立的 `deviceId`、独立的 MCP 地址 `/mcp/<deviceId>` 以及服务端生成的设备访问密码（`gatewayToken`）。在 WebUI 中修改或轮换设备密码时，在线客户端会自动收到同步并更新本地配置文件。

## 服务端部署

### 方式一：部署到 Cloudflare Workers

#### 一键部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/XTxiaoting14332/gemini-agent-mcp)

部署流程会依据根目录的 [.dev.vars.example](.dev.vars.example) 提示填写以下密钥：

- `ADMIN_PASSWORD`：Web 控制台初始管理员密码（部署后可在 WebUI 设置页修改）。
- `CLIENT_TOKEN`：本地客户端接入并注册设备时使用的预共享令牌。
- `SESSION_SECRET`：用于签发 WebUI 会话 Cookie 的 HMAC-SHA256 密钥。

#### 使用 Wrangler 手动部署

```bash
npm install
npm run build

npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put CLIENT_TOKEN
npx wrangler secret put SESSION_SECRET

npx wrangler deploy
```

根目录的 [wrangler.jsonc](wrangler.jsonc) 会在打包上传前自动构建 `@gemini-mcp/shared` 与 `@gemini-mcp/web`。

### 方式二：独立部署（VPS / Docker，无需 Cloudflare 账号）

服务端可以直接运行在任意 Linux / macOS 服务器或 Docker 容器中，底层通过开源的 `workerd` 运行时和本地 SQLite 持久化数据运行，不依赖 Cloudflare 云平台。

#### 在 VPS 上直接运行

```bash
npm install
npm run build -w @gemini-mcp/shared && npm run build -w @gemini-mcp/web

cp .dev.vars.example .dev.vars
# 编辑 .dev.vars，设置 ADMIN_PASSWORD、CLIENT_TOKEN 与 SESSION_SECRET

npm run start:server
```

服务默认监听 `0.0.0.0:8787`，并将 Durable Object 的 SQLite 数据持久化到 `./data` 目录。

#### 使用 Docker 部署

```bash
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars 填入密钥

docker build -t gemini-agent-mcp .
docker run -d \
  --name gemini-agent-mcp \
  --restart unless-stopped \
  -p 8787:8787 \
  -v "$(pwd)/data:/app/data" \
  -v "$(pwd)/.dev.vars:/app/.dev.vars:ro" \
  gemini-agent-mcp
```

#### 反向代理配置说明

Gemini Web 要求远程 MCP 地址使用 HTTPS。在自托管场景下，建议使用 Caddy、Nginx 或 Traefik 反代 `8787` 端口，开启 WebSocket 转发并传递 `X-Forwarded-Proto` 与 `X-Forwarded-Host` 请求头，网关在客户端握手时会自动下发公网 `https://` 地址。

Caddy 示例：

```caddyfile
mcp.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

## 客户端使用

### 下载预编译二进制

[GitHub Releases](https://github.com/XTxiaoting14332/gemini-agent-mcp/releases) 提供 `windows/amd64`、`linux/amd64`、`linux/arm64` 和 `linux/armhf` 四个平台的静态二进制文件。

Linux（`amd64`）安装示例：

```bash
curl -fsSL -o gemini-mcp https://github.com/XTxiaoting14332/gemini-agent-mcp/releases/latest/download/gemini-mcp-linux-amd64
chmod +x gemini-mcp
sudo mv gemini-mcp /usr/local/bin/gemini-mcp
```

### 首次配置与启动

首次运行时可通过命令行参数传入服务端地址与客户端令牌，或直接运行 `gemini-mcp` 按交互提示输入：

```bash
gemini-mcp \
  --url https://your-gateway.example.com \
  --token <CLIENT_TOKEN> \
  --name workstation
```

连接成功后，服务端会返回该设备专属的 `deviceId`、`mcpUrl` 和 `gatewayToken`，客户端将其写入 `~/.gemini-mcp/config.json`（权限 `0600`）并在终端打印连接信息。此后直接执行即可：

```bash
gemini-mcp
```

如需指定自定义配置文件路径或仅生成配置不立即连接：

```bash
gemini-mcp --config /path/to/config.json
gemini-mcp init --url https://your-gateway.example.com --token <CLIENT_TOKEN> --name server-01
```

在代理环境下，客户端会自动遵循 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` 环境变量及 Windows 系统代理，也支持通过 `--proxy <url>` 显式指定（如 `http://127.0.0.1:7890`、`socks5://127.0.0.1:1080`，或使用 `--proxy direct` 强制直连）。

## Gemini 侧 MCP 配置

### Gemini Web（`gemini.google.com`）

在 Gemini Web 端「连接到 MCP 服务器」弹窗中，服务端已提供标准 MCP OAuth 2.1 自动发现（`/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server`）与 PKCE 授权端点（`/oauth/authorize`、`/oauth/token`、`/oauth/register`）：

1. **MCP 服务器网址：** `https://your-gateway.example.com/mcp/<deviceId>`
2. 展开 **其他设置**（可直接填入 Web 控制台 **Overview** 页面显示的参数，或留空走动态客户端注册）：
   - **客户端 ID（OAuth 客户端 ID）：** `<deviceId>`
   - **客户端密钥（OAuth 客户端密钥）：** `<DEVICE_GATEWAY_TOKEN>`（服务端下发的设备密码）
3. 点击 **下一步** 后，在跳转出的网关授权页输入设备密码或管理员密码点击 **同意授权** 即可完成关联。

> **多设备接入提示：** 每个 `/mcp/<deviceId>` 端点均提供独立的 OAuth issuer（`/oauth/d/<deviceId>`）。若所使用的客户端（如 Gemini Web / App）按同一域名缓存 OAuth Token，在多台设备接入同一域名时，请在授权页使用**管理员密码**（或保持 WebUI 管理员已登录状态）并勾选 **「允许此授权访问当前网关下的所有设备」**，即可避免多设备 OAuth Token 互相覆盖（若填写单设备 `<DEVICE_GATEWAY_TOKEN>`，仍保持严格的纯单设备访问隔离）。

### Gemini CLI / 支持自定义请求头的客户端

支持自定义 Header 的客户端可直接使用静态 Bearer 或网关请求头配置：

```json
{
  "mcpServers": {
    "workstation": {
      "httpUrl": "https://your-gateway.example.com/mcp/<deviceId>",
      "headers": {
        "Authorization": "Bearer <DEVICE_GATEWAY_TOKEN>",
        "X-Gateway-Token": "<DEVICE_GATEWAY_TOKEN>"
      }
    }
  }
}
```

## 命令策略与安全机制

- **工作区路径隔离：** 客户端在执行文件操作（`list_dir`、`find_files`、`read_file`、`write_file`、`edit_file`、`delete_file`、`grep_search`、`git_status`、`git_diff`）和命令执行（`run_command`）前，会解析目标真实路径并校验其是否位于 WebUI 中已启用的工作区目录内，阻止符号链接或相对路径越权访问。
- **`auto` 模式（默认）：** 模型调用 `run_command` 时需评估 `risk_level`（`safe`、`moderate` 或 `high`）及原因，并经过 [packages/shared/src/risk.ts](packages/shared/src/risk.ts) 中的确定性高危规则兜底检查（如 `rm -rf`、`sudo`、管道执行远程脚本、`git push --force` 等）。`safe` 命令直接执行；`moderate` 和 `high` 命令会返回 `APPROVAL_REQUIRED` 与 `approval_id`，由模型在会话中询问用户回复“允许”或“拒绝”，也可直接在 WebUI 的 **Commands** 页面操作。
- **`bypass` 模式：** 跳过确认直接执行工作区命令，同时保留完整的 stdout、stderr、退出码和耗时审计记录。
- **密码存储：** WebUI 管理员密码以加盐 PBKDF2-SHA256 哈希保存在 `RegistryHub` SQLite 中。修改管理员密码会递增密码版本号并使旧会话 Cookie 立即失效。

## 目录结构

```text
.github/workflows/   CI 验证与多架构客户端 Release 构建工作流
packages/
  shared/            共享 TypeScript 协议定义、MCP 工具 Schema 与风险评估规则
  worker/            网关路由、MCP Streamable HTTP 处理、RelayHub 与 RegistryHub DO
  web/               React + Vite + Tailwind CSS v4 管理界面
  client-go/         Go 独立客户端二进制源码（cmd/gemini-mcp）
  client/            Node.js/TypeScript 参考实现与单文件打包产物
scripts/             基于本地 wrangler dev 的端到端集成测试
Dockerfile           基于 workerd 与本地 SQLite 持久化的自托管容器镜像
wrangler.jsonc       仓库根目录 Workers 配置（用于一键部署、CLI 及自托管运行）
```

## 本地开发

环境要求：Node.js 20+（测试环境为 Node 22）与 Go 1.24+。

```bash
npm install
npm run build
npm run typecheck
```

运行端到端集成测试（同时启动本地 `wrangler dev`、Go 二进制客户端与 Node 单文件客户端，验证鉴权、多设备隔离、Diff 记录、`auto` 审批与 `bypass` 执行）：

```bash
npm test
```

本地交叉编译全部 Release 目标平台二进制：

```bash
npm run build:binary-all
```

## 许可证

本项目源代码采用 **GNU General Public License v3.0 (GPL-3.0)** 开源，详见 [LICENSE](LICENSE)。
