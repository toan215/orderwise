# 01 — Business Context, Domain Rules & Operational Governance

## 1. Target Customers & Core Value Proposition
- **Primary Target Segment:** Established small retail shops and household businesses (initially focusing on **Fashion & Accessories**—apparel, footwear, bags) with steady daily customer message volume across multiple channels.
- **Pain Points Solved:**
  - **Peak-Hour & Off-Hour Revenue Loss:** High message volume during peak hours or late evenings overwhelms small teams, causing delayed replies and lost buyers.
  - **Repetitive Inquiries:** Staff spend excessive time answering recurring questions on sizes, colors, pricing, stock availability, and shipping/return policies.
  - **Manual Transcription Errors & Overselling:** Manually copying chat details into orders risks typos, duplicate orders, and selling the last remaining item to multiple concurrent buyers.

## 2. Roles, Permissions (RBAC) & PII Governance
| Role | Description | Core Capabilities & Access Boundaries |
| :--- | :--- | :--- |
| **Shop Owner** | Shop administrator | Full tenant access: configure shop profile, payment methods, shipping/return policies, connect Facebook Messenger / Zalo OA / Web Chat, set `inventoryHoldTtlMinutes`, manage staff accounts & RBAC permissions, approve `PENDING_REVIEW` orders, view unmasked customer PII, and inspect `AuditLog` & analytics. |
| **Staff (Seller)** | Sales & shop operator | Handle unified inbox, toggle AI mode (`AI_ACTIVE` $\leftrightarrow$ `HUMAN_TAKEOVER`), create/edit draft orders, update fulfillment/payment statuses, record inbound stock and in-store sales. **Restricted:** Customer phone numbers and street addresses are masked (e.g., `0905***548`) unless explicitly granted `VIEW_FULL_PII`; cannot edit shop policies or approve out-of-policy exceptions. |
| **Customer** | End buyer | Interacts via Facebook Messenger, Zalo OA, or Web Chat Widget; queries products/policies, selects multiple items, reviews final order summary, and confirms/cancels orders via Quick Replies or natural-language responses. |
| **AI Assistant** | Automated sales agent | Retrieves grounded catalog/policy data (RAG), checks real-time `ATS` inventory, collects multi-item order details, prompts for final confirmation & extra notes, creates/confirms orders, and escalates out-of-policy cases. |
| **Platform Support / Admin** | System support & ops | Monitors system health, assists merchants with bulk catalog import issues, and receives critical third-party API/network alerts. |
| **System Worker** | BullMQ async processor | Deduplicates webhooks, retries failed outbound messages without blocking DB locks, expires timed-out inventory holds, and runs PII scrubbing + auto-embedding for the continuous learning dataset. |

## 3. Domain Glossary & Inventory Invariants
- **On-Hand Stock (`onHand`):** Physical stock currently present in the shop.
- **Reserved Stock (`reserved`):** Stock temporarily locked for unconfirmed online `DRAFT` or `PENDING_REVIEW` orders.
- **Available-to-Sell (`ATS`):** Stock available for new orders (`ATS = onHand - reserved`, invariant: `ATS >= 0`).
- **In-Store Sale (POS Entry):** Direct physical sale at the shop; immediately deducts both `onHand` and `ATS` without creating a temporary `reserved` hold. If an in-store sale reduces `onHand` below `reserved`, the system raises a dashboard alert so the Shop Owner can manually notify and resolve the conflict with their online customer.
- **Inventory Hold TTL:** Configurable per shop (`inventoryHoldTtlMinutes`, **default: `30` minutes**). Unconfirmed draft orders exceeding TTL are automatically cancelled (`HOLD_EXPIRED`), releasing `reserved` stock back to `ATS`.

## 4. Core Business Rules & Lifecycles

### 4.1. Multi-Item Conversational Order Flow & Final Verification
1. **Multi-Item Extraction & Validation:** Customers can order multiple products, variants, and quantities (`OrderItem[]`) in a single session. The AI extracts all requested items and delivery slots (`recipientName`, `phone`, `shippingAddress`, `paymentMethod`) and validates prices and `ATS` stock via deterministic backend tools.
2. **Draft & Stock Hold:** While delivery details or final confirmation are pending, the order stays in `DRAFT` with `reserved` stock held for `inventoryHoldTtlMinutes`.
3. **Mandatory Final Check Before Confirmation:** Once all required fields are collected, the assistant presents a complete itemized **Order Summary** and explicitly asks a final verification question (e.g., *"Vui lòng kiểm tra lại thông tin đơn hàng và cho shop biết bạn còn yêu cầu hay ghi chú gì thêm không nhé?"*).
4. **Zero-Friction Confirmation:** When the customer replies affirmatively—via **Quick Reply buttons** or **natural-language confirmation keywords** (e.g., *"chốt đơn"*, *"xác nhận"*, *"không còn yêu cầu gì, lên đơn đi"*)—and adds no out-of-policy requests, the system transitions the order to `CONFIRMED`, commits inventory deduction, and dispatches fulfillment notifications.

### 4.2. Order Fulfillment, Cancellation & Return Rules (E-Commerce Standard)
- **Independent Status Tracking:** Order `fulfillmentStatus` (`UNFULFILLED`, `PACKING`, `SHIPPING`, `DELIVERED`, `RETURN_REQUESTED`, `RETURNED`, `CANCELLED`) and `paymentStatus` (`UNPAID`, `PAID`, `REFUNDED`) are tracked separately.
- **Shop-Configured Payment Methods:** Payment options (e.g., COD, Bank Transfer / QR, In-Store) are explicitly configured per shop—never hardcoded. The AI guides payment strictly according to each shop's enabled settings.
- **Strict Shipping Cutoff (Marketplace Rule):**
  - While an order is `UNFULFILLED` or `PACKING`, cancellation or modification requests are routed to `NEEDS_HUMAN_REVIEW` for staff/owner handling.
  - Once an order transitions to **`SHIPPING`** (handed over to carrier), **cancellation and order modifications are strictly locked**. Customers wishing to exchange or return items must wait until the order reaches **`DELIVERED`** to initiate a standard return/exchange workflow under the shop's policy.

### 4.3. Out-of-Policy Escalation (`PENDING_REVIEW`) & Governance Boundaries
- **Agreement Scope (Party A — Orderwise Platform vs. Party B — Shop Owner):**
  - **Party A (Orderwise):** Provides deterministic price/stock validation based on shop-configured data, atomic concurrency locking to prevent overselling, and immutable `AuditLog` records.
  - **Party B (Shop Owner):** Retains sole authority and legal responsibility for catalog accuracy, physical fulfillment, resolving in-store vs. online stock conflicts, and approving commercial exceptions outside standard policies.
- **Exception Handling:** Any request falling outside pre-agreed shop rules (e.g., custom discounts, special shipping fee waivers, or extra notes requiring manual review) routes the order to `PENDING_REVIEW` and switches the conversation to `NEEDS_HUMAN_REVIEW` for the Shop Owner to resolve.

### 4.4. Continuous AI Learning Loop (Self-Improving RAG Dataset)
- When a Shop Owner resolves a `PENDING_REVIEW` case or manually answers an out-of-policy customer inquiry, the resolution pair `(Customer Inquiry + Context -> Owner-Approved Resolution)` is captured into `AiFeedbackDataset`.
- A background worker automatically strips customer PII (names, phone numbers, addresses), generates vector embeddings, and indexes the sanitized knowledge into that specific shop's `pgvector` namespace (`shopId`-isolated) for autonomous future handling.

### 4.5. Bulk Catalog Import & Resilience Guarantees
- **User-Optimized CSV/Excel Import:** Bulk product imports validate rows cleanly, allow valid rows to be imported smoothly (or provide clear row-by-row error diagnostics without losing valid work), and offer direct platform consultant support when merchants encounter complex catalog formatting issues.
- **Deadlock Prevention & Outbound Resilience:** External channel API calls (Meta Messenger, Zalo OA, LLM) execute asynchronously via BullMQ outside database transactions to prevent lock contention and deadlocks. Network or API failures trigger bounded retries and immediate dashboard alerts to Shop Owners and Platform Admins.

## 5. Team Ownership & Module Boundaries
| Member | Primary Ownership | Key Deliverables |
| :--- | :--- | :--- |
| **Nghiêm Hoàng Phúc** *(Leader)* | System Architecture, AI Orchestration & HITL | RAG pipeline, `pgvector` continuous learning loop, Tool Calling handlers, HITL handoff state machine, overall integration. |
| **Trương Công Toàn** | Core Backend, Database & Concurrency | Monorepo setup, PostgreSQL/Prisma schema, row-level inventory locking, BullMQ hold expiration jobs, Socket.IO real-time sync. |
| **Nguyễn Xuân Thịnh** | Omnichannel Integrations & Order Engine | Meta Messenger & Zalo OA webhooks, Web Chat Widget, Webhook Simulator, Order lifecycle & `PENDING_REVIEW` workflow. |
| **Thành Anh Huân** | Frontend Lead, Design System & QA/Security | Next.js UI consistency (Light/Dark Mode), RBAC & PII masking enforcement, Audit Logs, concurrency stress tests & regression suite. |