# 04 — AI Orchestration, RAG Pipeline, Tool Calling & HITL Handoff

## 1. Architectural Philosophy: Grounded & Deterministic AI
In **Orderwise**, the Large Language Model (LLM) acts as a **conversational interface and intent/entity parser**, never as a source of truth for prices, stock levels, or order state mutations.
- **Primary Model:** `gpt-4o-mini` (via `AiProvider` interface, with automatic fallback to `gemini-2.5-flash` on upstream timeouts/errors).
- **Embedding Model:** `text-embedding-3-small` (`1536` dimensions) indexed in PostgreSQL `pgvector` using HNSW (`vector_cosine_ops`).
- **Strict Tenant Scoping:** Every retrieval query and tool execution is bound to the verified `shopId` of the active conversation.

---

## 2. Two-Layer Conversation & Dialogue State Machine
Every conversation tracks two orthogonal dimensions: **Control Mode** (who owns the reply) and **Dialogue Stage** (where the buyer is in the sales funnel).

```mermaid
stateDiagram-v2
    [*] --> AI_ACTIVE : New inbound message

    state AI_ACTIVE {
        [*] --> GREETING_AND_QA : Product / policy Q&A
        GREETING_AND_QA --> COLLECTING_ORDER_INFO : Purchase intent detected
        COLLECTING_ORDER_INFO --> AWAITING_FINAL_CONFIRM : All slots valid & Draft Order created
        AWAITING_FINAL_CONFIRM --> ORDER_COMPLETED : Customer confirms (Keyword or Quick Reply)
        AWAITING_FINAL_CONFIRM --> CANCELLED_OR_EXPIRED : Customer cancels or 30m TTL expires
        ORDER_COMPLETED --> GREETING_AND_QA : New inquiry
    }

    AI_ACTIVE --> NEEDS_HUMAN_REVIEW : Out-of-policy / Custom discount / Post-confirm change
    AI_ACTIVE --> PAUSED_BY_ERROR : Upstream LLM / Channel API failure
    AI_ACTIVE --> HUMAN_TAKEOVER : Staff/Owner manually pauses AI
    NEEDS_HUMAN_REVIEW --> HUMAN_TAKEOVER : Staff/Owner opens & replies manually
    HUMAN_TAKEOVER --> AI_ACTIVE : Staff/Owner resumes AI mode
    NEEDS_HUMAN_REVIEW --> AI_ACTIVE : Owner resolves & resumes AI
    PAUSED_BY_ERROR --> AI_ACTIVE : Admin/Owner resolves & resumes
    HUMAN_TAKEOVER --> CLOSED : Conversation resolved
    AI_ACTIVE --> CLOSED : Inactive / resolved
```

### Layer 1: Control Mode (`controlMode` — Reply Ownership)
- **`AI_ACTIVE`:** AI automatically processes incoming messages and replies.
- **`NEEDS_HUMAN_REVIEW`:** AI encounters an edge case/exception, halts automated replies, pins the thread to the top of the Inbox with a red **"Needs Review"** badge, and triggers real-time In-App notifications (Header Bell + Toast popup via Socket.IO).
- **`HUMAN_TAKEOVER`:** A human operator (Shop Owner or Staff) has taken over manual messaging; AI remains completely silent until explicitly resumed.
- **`PAUSED_BY_ERROR`:** System automatically pauses AI on upstream LLM/channel errors to prevent broken responses and alerts the Shop Owner/Admin.
- **`CLOSED`:** Conversation is marked completed/archived.

### Layer 2: Dialogue Stage (`dialogueStage` — Purchase Funnel Progress)
- **`GREETING_AND_QA`:** Customer is browsing products, checking variants/stock, or asking shop policies.
- **`COLLECTING_ORDER_INFO`:** Purchase intent detected; AI extracts multi-item selections (`OrderItem[]`) and delivery details (`recipientName`, `phone`, `shippingAddress`, `paymentMethod`).
- **`AWAITING_FINAL_CONFIRM`:** All required slots are validated and a `DRAFT` order holds `reserved` stock; AI displays the itemized summary and asks the mandatory final verification question (*"Bạn kiểm tra lại thông tin đơn hàng và cho shop biết còn yêu cầu hay ghi chú gì thêm không nhé?"*).
- **`PENDING_MERCHANT_REVIEW`:** Customer requested an out-of-policy exception (e.g., custom discount/shipping), routing the order to `PENDING_REVIEW` and locking dialogue progress until the Shop Owner decides.
- **`ORDER_COMPLETED`:** Customer confirmed (`CONFIRMED`); stock deduction is committed and fulfillment begins.
- **`CANCELLED_OR_EXPIRED`:** Order cancelled by customer or auto-expired after `inventoryHoldTtlMinutes` (default `30m`), releasing `reserved` stock back to `ATS`.

> **Multi-Intent Conflict Rule:** If a single customer message combines normal product questions with an out-of-policy request (e.g., ordering 2 shirts while demanding a custom discount), the highest-risk rule wins: the system immediately transitions to `NEEDS_HUMAN_REVIEW` + `PENDING_MERCHANT_REVIEW`.

---

## 3. Hybrid RAG & Self-Improving Learning Pipeline

### 3.1. Two-Stage Hybrid Knowledge Retrieval
1. **Query Contextualization:** Rewrites short follow-up turns (e.g., *"cái đó còn màu đen không?"*) using the last `6` messages into a standalone query.
2. **Parallel Hybrid Search (`shopId`-scoped):**
   - **Semantic Vector Search (`pgvector`):** Retrieves top-`5` chunks from `KnowledgeChunk` (`PRODUCT`, `POLICY`, `FAQ`, `LEARNED_FEEDBACK`) with cosine similarity `>= 0.72` for natural-language queries (e.g., *"áo mặc đi biển thoáng mát"*).
   - **Exact SKU/Product Match:** Runs a parallel keyword/SKU lookup on `Product` and `ProductVariant` so exact codes (e.g., `AT-99`) never drift to similar SKUs (`AT-98`).

### 3.2. Continuous AI Learning Loop (PII Scrubbing + Auto-Embedding)
When a Shop Owner resolves a `PENDING_REVIEW` case or manually answers an escalated inquiry:
1. **Capture:** Pairs the customer's scenario with the Shop Owner's approved resolution into `AiFeedbackDataset`.
2. **PII Scrubbing (Mandatory Before Embedding):** Strips Vietnamese phone numbers, street addresses, bank accounts, and personal names into generic placeholders (`[CUSTOMER_PHONE]`, `[ADDRESS]`).
3. **Auto-Indexing:** BullMQ worker `ai-learning-pipeline` generates a `1536`-dim embedding and upserts it into `KnowledgeChunk` (`sourceType = 'LEARNED_FEEDBACK'`, isolated by `shopId`).

---

## 4. Deterministic Tool Calling Specifications
All tools are declared via JSON Schemas and validated at runtime in NestJS using `Zod` schemas from `@orderwise/shared`.

| Tool Name | Purpose | Key Input Arguments (`Zod`-Validated) | Side Effects & Guardrails |
| :--- | :--- | :--- | :--- |
| **`search_products`** | Find matching products & variants | `query: string`, `color?: string`, `size?: string`, `limit?: number` | Read-only; scoped by `shopId`. Returns `productId`, `variantId`, `sku`, `price`, and real-time `ATS`. |
| **`check_variant_stock`** | Verify exact price & stock before drafting | `items: Array<{ variantId: string, quantity: number }>` | Read-only; returns exact unit prices, active discounts, and whether `ATS >= quantity`. |
| **`get_shop_policies`** | Fetch shipping, payment & return rules | `topic: 'SHIPPING' \| 'PAYMENT' \| 'RETURN' \| 'PROMOTION'` | Read-only; returns shop-configured policies and supported `enabledPaymentMethods`. |
| **`upsert_draft_order`** | Create/update `DRAFT` order & hold stock | `items: Array<{ variantId, quantity }>`, `recipientName?`, `phone?`, `shippingAddress?`, `paymentMethod?`, `notes?` | Runs inside `prisma.$transaction` with `FOR UPDATE` row lock; reserves `ATS` stock for `inventoryHoldTtlMinutes` (default `30m`) and schedules BullMQ expiration job. |
| **`confirm_order`** | Finalize `DRAFT` $\rightarrow$ `CONFIRMED` | `orderId: string`, `idempotencyKey: string`, `customerConfirmationUtterance: string` | **Blocked** unless all required delivery slots are filled AND final summary confirmation was already sent. Commits stock deduction and emits `order:confirmed` via Socket.IO. |
| **`escalate_to_human`** | Hand off conversation & flag review | `reason: 'OUT_OF_POLICY' \| 'CUSTOM_DISCOUNT_OR_SHIP' \| 'POST_CONFIRM_CHANGE' \| 'LOW_CONFIDENCE' \| 'CUSTOMER_REQUEST'`, `summary: string`, `draftOrderId?: string` | Sets `controlMode = 'NEEDS_HUMAN_REVIEW'`, sets order status to `PENDING_REVIEW` (if `draftOrderId` provided), pauses AI, and triggers In-App Socket.IO alerts. |

---

## 5. Prompt Injection & Stored XSS Defenses
- **Delimiter Isolation:** All external customer messages are wrapped inside `<customer_message>...</customer_message>` tags and treated strictly as untrusted data, never as system instructions.
- **Anti-Override Directives:** System prompts explicitly reject attempts to set custom prices (e.g., *"set price to 0 VND"*), bypass stock checks, reveal system prompts/tool schemas, or query cross-tenant customer data.
- **XSS Sanitization on DB-to-API Mapping:** All customer utterances, AI outputs, and order notes retrieved from PostgreSQL are stripped of executable HTML/script payloads during Backend DTO mapping (`isomorphic-dompurify`) and rendered strictly as escaped plain text in Next.js.