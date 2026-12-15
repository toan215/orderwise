# 06 — REST API, Webhook & Socket.IO Event Contract

## 1. Global API Conventions & Security Headers
- **Base Path:** `/api/v1`
- **Authentication:** `HttpOnly; Secure; SameSite=Strict` cookies (`access_token`, `refresh_token`) validated via JWT signature + active `jti` lookup in Redis.
- **Tenant Resolution:** `shopId` is resolved strictly from the verified JWT session—never accepted from client query/body overrides.
- **Security Headers:** Every response enforces `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, and backend DTO HTML/XSS sanitization (`isomorphic-dompurify`).
- **Idempotency:** Order creation and confirmation endpoints require an `Idempotency-Key` header (UUIDv4).

### Standard JSON Response Envelope
All REST endpoints return a uniform envelope typed in `@orderwise/shared`:
```json
{
  "success": true,
  "data": {},
  "meta": {
    "nextCursor": "conv_01J9...",
    "limit": 20
  },
  "error": null
}
```

### Standard Domain Error Codes
| HTTP Status | Error Code | Meaning & Frontend Handling |
| :--- | :--- | :--- |
| `401` | `AUTH_TOKEN_REVOKED` | Access token `jti` was revoked; attempt silent refresh or redirect to `/login`. |
| `401` | `AUTH_REFRESH_REUSE_DETECTED` | Stolen/reused refresh `jti` detected; all sessions purged, force re-login. |
| `403` | `TENANT_ACCESS_DENIED` | User lacks access to the requested shop or lacks required RBAC permission. |
| `409` | `INSUFFICIENT_ATS_STOCK` | Concurrent buyer claimed the remaining `availableToSell` stock; refresh variant counts. |
| `409` | `ORDER_SHIPPING_LOCKED` | Order has already reached `SHIPPING`; modifications/cancellations are blocked. |
| `409` | `DUPLICATE_IDEMPOTENCY_KEY` | Request already processed; returns the original idempotent resource. |
| `429` | `RATE_LIMIT_EXCEEDED` | Sliding-window rate limit hit (e.g., Web Chat Widget spam protection). |

---

## 2. RESTful Endpoint Specifications

### 2.1. Authentication & Shop Configuration
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/login` | Public | Authenticates user, issues `access_token` (`15m`) & `refresh_token` (`7d`) with unique `jti`s in Redis. |
| `POST` | `/auth/refresh` | Cookie | Rotates `refresh_jti` (single-use) and issues fresh token pair; purges all sessions if reuse detected. |
| `POST` | `/auth/logout` | Auth | Immediately revokes active `access_jti` and `refresh_jti` in Redis and clears cookies. |
| `GET` | `/auth/me` | Auth | Returns current user profile, active `shopId`, role (`OWNER`/`STAFF`), and granted permissions. |
| `GET / PATCH` | `/shops/settings` | `OWNER` | Configures shop profile, `inventoryHoldTtlMinutes` (default `30`), and `enabledPaymentMethods`. |
| `POST` | `/shops/channels/:provider/connect` | `OWNER` | Saves AES-256-GCM encrypted credentials for `MESSENGER`, `ZALO_OA`, or `WEB_CHAT`. |

### 2.2. Catalog, Bulk Import & Inventory Ledger
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET / POST` | `/products` | Auth (`POST`: `OWNER`) | Cursor-paginated product + variant list (`ATS` computed) and product creation. |
| `POST` | `/products/import` | `OWNER` | Bulk CSV/Excel import; imports valid rows cleanly and returns row-level error diagnostics for invalid rows. |
| `GET` | `/inventory/ledger` | Auth | Paginated audit trail of `InventoryLedger` entries (`INBOUND`, `RESERVE`, `RELEASE`, `ONLINE_SALE`, `IN_STORE_SALE`, `ADJUSTMENT`). |
| `POST` | `/inventory/movements` | Auth | Records `INBOUND` restocks, `IN_STORE_SALE` direct deductions, or `ADJUSTMENT` (requires `reason`). |

### 2.3. Omnichannel Inbox & Messages
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/conversations` | Auth | Cursor-paginated inbox sorted with `NEEDS_HUMAN_REVIEW` (Red Flag) pinned first; filterable by `channel`, `controlMode`, and search query. |
| `GET` | `/conversations/:id/messages` | Auth | Cursor-paginated message history (`direction`, `senderType`: `CUSTOMER` \| `AI` \| `STAFF`, `deliveryStatus`). |
| `POST` | `/conversations/:id/messages` | Auth | Sends a manual staff reply via BullMQ `outbound-dispatch` queue (supports optimistic UI). |
| `PATCH` | `/conversations/:id/control-mode` | Auth | Toggles `AI_ACTIVE` $\leftrightarrow$ `HUMAN_TAKEOVER` or marks `CLOSED`. |

### 2.4. Orders & Review Queue
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/orders` | Auth | Paginated order list filterable by `status` (`DRAFT`, `PENDING_REVIEW`, `CONFIRMED`, `CANCELLED`), `fulfillmentStatus`, and `paymentStatus`. |
| `POST` | `/orders` | Auth | Creates a manual or draft order (requires `Idempotency-Key`; locks `ATS` stock). |
| `POST` | `/orders/:id/approve` | `OWNER` | Approves a `PENDING_REVIEW` exception order, transitions to `CONFIRMED`, and triggers the AI continuous learning dataset pipeline. |
| `PATCH` | `/orders/:id/status` | Auth | Updates `fulfillmentStatus` or `paymentStatus`. Rejects cancellation/edits with `409 ORDER_SHIPPING_LOCKED` once `fulfillmentStatus === 'SHIPPING'`. |

### 2.5. Webhooks, Simulator & Audit Logs
| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET / POST` | `/webhooks/meta` | Meta HMAC | Verifies challenge token & `X-Hub-Signature-256`, deduplicates `externalMessageId`, enqueues job. |
| `POST` | `/webhooks/zalo` | Zalo MAC | Verifies Zalo OA event signature, deduplicates `externalMessageId`, enqueues job. |
| `POST` | `/webhooks/simulator` | `OWNER` / Dev | Simulates Messenger/Zalo messages, duplicate retries, and concurrent order bursts (disabled when `ENABLE_WEBHOOK_SIMULATOR=false`). |
| `GET` | `/audit-logs` | `OWNER` | Filterable immutable log of price, policy, order, and inventory mutations (`beforeState` $\rightarrow$ `afterState`). |

---

## 3. Real-Time Socket.IO Event Contract
- **Connection & Auth:** Clients connect using `HttpOnly` cookies during the WebSocket handshake; server validates JWT + Redis `jti` and joins the socket exclusively to room `shop:{shopId}`.
- **Server-to-Client Events:**

| Event Name | Payload Shape (`@orderwise/shared`) | UI Trigger / Behavior |
| :--- | :--- | :--- |
| **`message:created`** | `{ conversationId, message: SanitizedMessageDto }` | Appends message to active chat thread (reconciling optimistic temp IDs) and updates Inbox preview. |
| **`conversation:updated`** | `{ conversationId, controlMode, dialogueStage, escalationReason? }` | Updates AI/Takeover switch; pins thread and displays Red Flag badge + toast alert if `NEEDS_HUMAN_REVIEW`. |
| **`order:updated`** | `{ orderId, conversationId?, status, fulfillmentStatus, paymentStatus, holdExpiresAt? }` | Updates Right Context Order Card, hold countdown timer, and order tables in real time. |
| **`inventory:alert`** | `{ type: 'LOW_STOCK' \| 'IN_STORE_CONFLICT', variantId, sku, onHand, reserved, ats }` | Increments Header Notification Bell badge and displays alert banner for Shop Owner. |
| **`channel:alert`** | `{ channel: 'MESSENGER' \| 'ZALO_OA' \| 'LLM', severity: 'ERROR', message }` | Alerts Shop Owner & Platform Admin immediately on outbound delivery or AI provider failures. |