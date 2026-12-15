# 02 — System Architecture, Queueing & Security Design

## 1. High-Level Architecture Overview (C4 Container View)
Orderwise follows a **Modular Monolith** architecture inside a `pnpm` workspace (`apps/web`, `apps/api`, `packages/shared`), backed by PostgreSQL (`pgvector`) for relational + vector persistence, Redis + BullMQ for asynchronous queueing and distributed locks, and Socket.IO for sub-second dashboard updates.

```mermaid
flowchart TB
    subgraph Channels["External & Embedded Channels"]
        FB["Facebook Messenger Platform"]
        ZALO["Zalo Official Account (OA)"]
        WIDGET["Native Web Chat Widget"]
        SIM["Built-in Webhook Simulator (Dev/Staging)"]
    end

    subgraph Client["Frontend (apps/web - Next.js)"]
        DASH["Merchant Dashboard (Light/Dark Mode)"]
        SIO_C["Socket.IO Client"]
    end

    subgraph Backend["Backend (apps/api - NestJS)"]
        GW["API & Webhook Gateway (Guards, Rate Limit, HMAC Verify)"]
        AUTH["Auth & RBAC Module (JWT + jti Redis Store)"]
        ADAPTER["Omnichannel Adapter Layer"]
        QUEUE["BullMQ Orchestrator (4 Dedicated Queues)"]
        AI["AI Orchestrator (RAG + Tool Calling + HITL)"]
        CORE["Deterministic Core Services (Order, Inventory, Catalog, Audit)"]
        SIO_S["Socket.IO Gateway (Tenant Rooms)"]
    end

    subgraph Infra["Data & External Services"]
        PG[("PostgreSQL 16 + pgvector")]
        REDIS[("Redis (Cache, Locks, jti, BullMQ)")]
        LLM["LLM Provider (Primary: OpenAI / Fallback: Gemini)"]
        CDN["Cloudinary (Media Storage)"]
    end

    FB & ZALO & WIDGET & SIM -->|HTTPS Webhooks / REST| GW
    DASH <-->|REST API + HttpOnly Cookies| GW
    SIO_C <-->|WebSocket (Tenant-Scoped)| SIO_S

    GW --> AUTH
    GW --> ADAPTER
    ADAPTER -->|Deduplicate & Enqueue| QUEUE
    QUEUE <--> REDIS
    QUEUE --> AI
    AI <-->|Embeddings & Function Calling| LLM
    AI -->|Validated Tool Execution| CORE
    CORE <-->|Prisma Parameterized Queries & Row Locks| PG
    CORE -->|Emit Real-time Events| SIO_S
    DASH -->|Direct Image Upload| CDN
```

---

## 2. Asynchronous Queueing & Message Coalescing Architecture
To guarantee zero deadlocks, fast webhook acknowledgments (`< 200ms` HTTP 200 response to Meta/Zalo), and sequential accuracy when customers send rapid burst messages, Orderwise uses **4 isolated BullMQ queues**:

| Queue Name | Responsibility | Concurrency & Retry Policy |
| :--- | :--- | :--- |
| **`inbound-messages`** | Normalizes incoming messages, checks HITL state, runs AI Orchestrator, and triggers tool calls. | **Per-conversation sequential lock** (`lock:conv:{conversationId}`); `attempts: 3`, exponential backoff (`2s, 4s, 8s`). |
| **`outbound-dispatch`** | Sends AI or human replies back to Meta Messenger, Zalo OA, or Web Chat via Channel Adapters. | Concurrency: `10`; `attempts: 3` with bounded timeout (`5s`). Failed jobs move to DLQ and trigger admin/owner alerts. |
| **`inventory-holds`** | Delayed jobs scheduled for `inventoryHoldTtlMinutes` (default `30m`) to auto-cancel unconfirmed `DRAFT` orders (`HOLD_EXPIRED`) and release `reserved` stock. | Exact delayed execution; idempotent state check before releasing stock. |
| **`ai-learning-pipeline`** | Strips customer PII from resolved `PENDING_REVIEW` cases, generates vector embeddings, and upserts into `pgvector`. | Concurrency: `3`; isolated from live chat latency. |

### Handling Rapid Customer Burst Messages (Debounce + Per-Conversation Lock)
When a customer sends multiple consecutive messages within seconds (e.g., *"Shop ơi"* $\rightarrow$ *"còn áo trắng size M không"* $\rightarrow$ *"lấy 1 cái nhé"*):
1. Each webhook is deduplicated via `externalMessageId` and persisted to the `Message` table immediately.
2. A short debounce window (`1.5s`) + Redis distributed lock (`lock:conv:{conversationId}`) ensures only **one** AI worker processes the accumulated unread messages for that conversation at a time, preventing duplicate draft orders or conflicting replies.

---

## 3. Omnichannel Adapter Pattern & Webhook Simulator
All incoming and outgoing channel traffic is normalized through a unified `ChannelAdapter` interface so core business and AI logic remain completely channel-agnostic:
- **`MetaMessengerAdapter`:** Verifies `X-Hub-Signature-256` HMAC headers, translates Messenger payloads into `NormalizedInboundMessage`, and maps structured Order Summaries to Messenger templates/Quick Replies.
- **`ZaloOaAdapter`:** Verifies Zalo webhook signatures, handles OA access token auto-refresh in Redis, and normalizes Zalo text/attachment events.
- **`WebChatAdapter`:** Serves the embeddable widget over REST + Socket.IO, protected by Redis sliding-window rate limiting (`20 messages / minute / session`).
- **`WebhookSimulatorAdapter`:** Active only when `ENABLE_WEBHOOK_SIMULATOR=true` (non-production or `Shop Owner` sandbox mode). Simulates Facebook/Zalo payloads, duplicate webhook retries, and concurrent buyer bursts for development and live demonstrations.

---

## 4. AI Provider Abstraction & Fallback Strategy
- **Primary Provider:** **OpenAI API** (`gpt-4o-mini` for low-latency, high-precision structured Tool Calling; `text-embedding-3-small` with `1536` dimensions for `pgvector`).
- **Secondary Fallback:** **Google Gemini API** (`gemini-2.5-flash`) wrapped behind a common `AiProvider` interface, automatically engaged on primary provider timeouts or `5xx` outages (with embedding dimension alignment enforced per shop index).

---

## 5. Database Query Optimization & Zero N+1 Policy
To maintain sub-150ms API response times on high-density views (Omnichannel Inbox, Order Management, Inventory Ledger):
1. **Strict Prohibition of Queries Inside Loops:** Calling `prisma.*` inside `Array.map()`, `for...of`, or `forEach()` is strictly forbidden.
2. **Eager Relational Loading (`include` / `select`):**
   - **Inbox List API:** Fetches conversations, latest message preview, customer profile (with PII projection), and active draft order in a single batched query using cursor-based pagination (`cursor` + `take: 20`).
   - **Order & Catalog APIs:** Uses nested `select` projections to fetch `Order` + `OrderItem[]` + `ProductVariant` details in a single SQL join/batch.
3. **Composite Indexes:** All multi-tenant tables enforce composite indexes leading with `shopId` (e.g., `@@index([shopId, updatedAt(sort: Desc)])`, `@@index([shopId, status])`) to guarantee index-only or index-scan execution plans.

---

## 6. Multi-Layered Security Architecture

### 6.1. Authentication & JWT `jti` Revocation Flow
```mermaid
sequenceDiagram
    actor User
    participant Web as Next.js (apps/web)
    participant API as NestJS Auth Guard
    participant Redis as Redis Session Store
    participant DB as PostgreSQL

    User->>Web: Submit Login Credentials
    Web->>API: POST /api/auth/login
    API->>DB: Verify credentials (Argon2/Bcrypt)
    API->>Redis: Shop Access jti (15m TTL) & Refresh jti (7d TTL)
    API-->>Web: Set HttpOnly; Secure; SameSite=Strict Cookies

    Web->>API: Authenticated Request (Cookies)
    API->>API: Verify JWT Signature & Expiration
    API->>Redis: Check if Access jti is active & not revoked
    alt jti Valid
        API-->>Web: 200 OK (Scoped to verified shopId)
    else jti Revoked / Missing
        API-->>Web: 401 Unauthorized (Force re-auth)
    end
```

- **Token Storage:** Both Access Token (`15m` TTL) and Refresh Token (`7d` TTL) are delivered exclusively via **`HttpOnly; Secure; SameSite=Strict`** cookies—never stored in `localStorage` or `sessionStorage`.
- **Refresh Token Rotation & Reuse Detection:** Rotating a refresh token immediately revokes the old `refresh_jti` in Redis. If a previously used `refresh_jti` is presented again (indicating token theft), the backend immediately purges all active `jti` sessions for that `userId` and logs a security alert.

### 6.2. Query Hardening & Data Protection
- **SQL Injection Defense:** All dynamic queries use Prisma's parameterized API. Raw SQL (for `SELECT ... FOR UPDATE` row locks and `pgvector` `<=>` cosine distance queries) must use `Prisma.sql` tagged templates (`$queryRaw\`...\``).
- **Column-Level Allowlisting:** Sensitive credentials (`passwordHash`, `channelAccessToken`, `webhookSecret`) are never selected in standard API queries.
- **Tenant & PII Enforcement:** A global Prisma middleware / service wrapper injects `shopId` filtering on tenant models, while a response interceptor masks customer phone numbers and addresses unless the caller holds `VIEW_FULL_PII`.