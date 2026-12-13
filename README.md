# SkyProton Agent System

| Chat Mode                  | Workflow Mode                      |
| -------------------------- | ---------------------------------- |
| ![chat](./images/chat.png) | ![workflow](./images/workflow.png) |

## Tech Stack

| Area          | Technology                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| Frontend      | Next.js 16 (App Router) · React 19 · TypeScript 6 · Zustand 5 · Tailwind CSS 4 · Google Maps         |
| iOS app       | SwiftUI · MapKit                                                                                          |
| Backend       | Java 21 (virtual threads) · Spring Boot 3.5 · Spring Data JPA · Resilience4j 2.2 · SpringDoc OpenAPI |
| AI            | Spring AI 1.1 · LangGraph4j 1.7 · MCP server (SSE) · Apache Tika · Jsoup                               |
| LLM providers | OpenAI · Anthropic · OpenRouter · DeepSeek · local (Ollama)                                            |
| Go services   | Go 1.26 · Asynq (Redis-backed task queue)                                                                 |
| Agent CLI     | Go 1.26 · Cobra                                                                                           |
| Auth          | JJWT · WebAuthn (passkeys) · OTP email via Resend · Ed25519 CLI keys                                    |
| Data          | MySQL 8 · Weaviate (vectors) · Redis 7 (Lettuce, Redisson, Bucket4j) · Garage (S3-compatible storage)   |
| Messaging     | Apache Kafka (KRaft, single node)                                                                          |
| Web search    | SearXNG (self-hosted) · Lightpanda headless browser (CDP) · Google Web Risk                             |
| Travel data   | AeroDataBox via RapidAPI (flight details) · HEIC / RAW / Live Photo previews (`heic-to`, ImageIO)        |
| Observability | Prometheus · Grafana · Loki · Promtail                                                                  |
| Deployment    | Docker Compose · GitHub Actions (CLI cross-compile releases)                                              |

---

## System Architecture

![architecture](./images/architecture.png)

---

## Connectors (MCP)

External services are connected via OAuth (Google, Figma) or the Telegram Login Widget. Connector tokens are **org-scoped**: connecting Google in personal mode and in team mode produces two separate, isolated tokens.

- **Encrypted at rest** — access tokens and Telegram chat ids are stored with AES-256-GCM in both MySQL and the Redis cache (`CONNECTOR_TOKEN_ENCRYPTION_KEY`, base64 of 32 bytes). Legacy plaintext rows are re-encrypted at startup.
- **No refresh** — tokens live in Redis for their lifetime; once the provider token expires (Google: ~1h) the connection is dropped and the user reconnects.

| Connector       | Provider key | Features                                         |
| --------------- | ------------ | ------------------------------------------------ |
| Google Docs     | `google`   | Read documents, write new docs                   |
| Google Sheets   | `google`   | Read spreadsheets, write new sheets              |
| Google Slides   | `google`   | Read presentations, write new slides             |
| Google Calendar | `google`   | List upcoming events, create new events          |
| Figma           | `figma`    | OAuth token for Figma file access                |
| Telegram        | `telegram` | Send messages to the user's linked Telegram chat |

---

## Chat Agent

The chat agent can ask the user to pick from options mid-answer (`ChoicePromptAgentTool`): the choices render as a selectable list in the web chat, and the selection is stored with the conversation message. Tool calls made while answering (web search, web fetch, connectors, travel, etc.) are shown inline in the chat.

---

## Travel

| Feature   | Details                                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------------------- |
| Trips     | Stops, expenses and totals, map view                                                                                         |
| Files     | Per-trip folders and search for tickets / bookings / documents (8 MB per file); bytes stored in `storage-inner`             |
| Memories  | Photo album with HEIC, RAW and Live Photo support; previews generated in the browser / ImageIO                              |
| Flights   | Flight details from AeroDataBox, fetched once on add plus a manual refresh; upcoming flights only                          |
| Sharing   | Share a trip with specific users as READ or WRITE, with per-section switches for expenses, memories and files               |
| Chat      | Per-trip `allow_chat` opt-in (off by default) lets the chat agent read that trip; files and photos are never visible to chat |

---

## Workflow Engine

Workflows compose multiple AI agents into pipelines with three patterns:

| Pattern          | Description                                                                       |
| ---------------- | --------------------------------------------------------------------------------- |
| `ORCHESTRATOR` | One orchestrator agent routes tasks to specialist agents                          |
| `TEAM`         | Multiple agents run in`PARALLEL` or `SEQUENTIAL` order                        |
| `GRAPH`        | Explicit node graph — agents, conditions, and an end node wired together by hand |

Each workflow run executes inside an ephemeral Docker sandbox (`SandboxService`) with CPU/memory resource limits and a watchdog that terminates runaway containers. Agents can load user-uploaded **Skills** (code files) to extend their capabilities.

---

## Scheduler

The Go microservice (`:8082`) uses **Asynq** (Redis-backed) for durable cron scheduling, with schedule state persisted in MySQL.

### How it works

```
Frontend / Workflow Agent
        │
        │  REST (JWT or service-key)
        ▼
Go Scheduler (:8082)
  ├── REST API  →  cronmgr (asynq.Scheduler)  →  Redis
  └── Asynq Worker (same process)
           └── rag:trigger handler
                 └── POST Spring Boot /api/v1/scheduler/trigger
                           (MaxRetry=3, Timeout=5 min)
```

---

## Internal Microservices

| Service           | Port      | Backs                                                                            | Auth header       |
| ----------------- | --------- | -------------------------------------------------------------------------------- | ----------------- |
| `storage-inner` | `:8083` | Garage (S3-compatible) object storage                                            | `X-Storage-Key` |
| `auth-inner`    | `:8086` | JWT mint/validate, OTP, WebAuthn passkeys, CLI Ed25519 key auth                  | `X-Auth-Key`    |
| `finance-inner` | `:8087` | Financial portfolio (cash/stocks/crypto/futures/cards/salary) + live market data | `X-Finance-Key` |
| `travel-inner`  | `:8088` | Trips, stops, expenses, files, photo memories, flights (AeroDataBox), chat opt-in | `X-Travel-Key`  |

---

## Agent CLI

A standalone Go binary that wraps the backend REST API for terminal use. Config is stored in `~/.agent-cli/config.json`. On first login an Ed25519 key pair is generated and the public key is registered with the server.

### Install

**macOS (Apple Silicon)**

```bash
curl -L https://github.com/David200308/rag-agent-system/releases/latest/download/agent-cli_darwin_arm64 \
  -o agent-cli && chmod +x agent-cli && sudo mv agent-cli /usr/local/bin/
```

**macOS (Intel)**

```bash
curl -L https://github.com/David200308/rag-agent-system/releases/latest/download/agent-cli_darwin_amd64 \
  -o agent-cli && chmod +x agent-cli && sudo mv agent-cli /usr/local/bin/
```

**Linux (amd64)**

```bash
curl -L https://github.com/David200308/rag-agent-system/releases/latest/download/agent-cli_linux_amd64 \
  -o agent-cli && chmod +x agent-cli && sudo mv agent-cli /usr/local/bin/
```

**Windows** — download `agent-cli_windows_amd64.exe` from the [Releases](https://github.com/David200308/rag-agent-system/releases) page.

### First-time setup

```bash
agent-cli auth config --url https://api.agent.skyproton.com
agent-cli auth login
```

### Commands

| Command                           | Subcommands                                             | Description                                                  |
| --------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------ |
| `auth`                          | `login` `logout` `status` `config`              | Authenticate via email OTP; manage server URL                |
| `chat`                          | *(interactive REPL)* `ask <question>`               | Chat with the RAG agent;`-c <id>` continues a conversation |
| `conversation` (alias `conv`) | `list` `get` `delete` `archive` `unarchive`   | Manage conversations                                         |
| `workflow` (alias `wf`)       | `list` `get` `delete` `runs` `logs`           | View workflows, run history, and agent logs                  |
| `financial` (alias `fin`)     | `deposits` `stocks` `crypto` `futures` `cards` `prices` | Manage financial portfolio entries (incl. futures positions) |

#### Examples

```bash
# Interactive chat session
agent-cli chat

# Single-shot query, continuing an existing conversation
agent-cli chat ask "Summarise the last earnings call" -c <conversation-id>

# List recent conversations
agent-cli conversation list

# View logs for a workflow run
agent-cli workflow logs <run-id>

# Add a stock position
agent-cli financial stocks add --data '{"symbol":"AAPL","stockAmount":10,"investAmount":1500,"currency":"USD"}'

# Force-refresh live market prices
agent-cli financial prices refresh
```
