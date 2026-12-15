# 05 — UI/UX Design System, Performance Loading & Mobile-First Blueprint

## 1. Design Philosophy & Enterprise B2B Direction
- **Visual Direction:** Minimalist, clean B2B SaaS interface (inspired by Linear and Stripe) engineered for fast, distraction-free daily business operations.
- **Iconography (`lucide-react` Only):** Use **`lucide-react`** vector icons consistently across all navigation items, status badges, buttons, and alerts (`strokeWidth={1.75}`, standard sizes `16px` inline / `20px` header). **Strictly forbid Unicode emojis** in all UI chrome, labels, and system notifications (emojis are only rendered as escaped plain text when present inside incoming customer chat messages).
- **Component & Theme Foundation:** Built strictly on **`shadcn/ui`** primitives + **Tailwind CSS** semantic CSS variables (`next-themes` for Light Mode and Dark Mode). Never hardcode raw hex values inside feature components.

---

## 2. Color System (Light Mode & Dark Mode)

### 2.1. Core Surface & Brand Tokens
| Token Role | CSS Variable / Tailwind Class | Light Mode Value | Dark Mode Value | Usage |
| :--- | :--- | :--- | :--- | :--- |
| **Primary Brand** | `--primary` (`bg-primary`) | `#4F46E5` *(Indigo 600)* | `#6366F1` *(Indigo 500)* | Primary CTAs, active tabs, send buttons, AI active indicators. |
| **App Background** | `--background` (`bg-background`) | `#F8FAFC` *(Slate 50)* | `#09090B` *(Zinc 950)* | Main application canvas. |
| **Card / Panel Surface** | `--card` (`bg-card`) | `#FFFFFF` *(White)* | `#0F172A` *(Slate 900)* | Inbox columns, order cards, drawers, data tables. |
| **Muted / Secondary Surface** | `--muted` (`bg-muted`) | `#F1F5F9` *(Slate 100)* | `#1E293B` *(Slate 800)* | Customer chat bubbles, table headers, subtle hover states. |
| **Primary Text** | `--foreground` (`text-foreground`) | `#0F172A` *(Slate 900)* | `#F8FAFC` *(Slate 50)* | Headings, primary data values, message copy. |
| **Muted Text** | `--muted-foreground` (`text-muted-foreground`) | `#64748B` *(Slate 500)* | `#94A3B8` *(Slate 400)* | Timestamps, secondary metadata, masked PII strings. |
| **Border & Divider** | `--border` (`border-border`) | `#E2E8F0` *(Slate 200)* | `#1E293B` *(Slate 800)* | Crisp `1px` structural borders between panels and rows. |

### 2.2. Semantic Status Badges & Lucide Icons
| Semantic State | Color Family | Light Badge (`bg / text / border`) | Dark Badge (`bg / text / border`) | Paired Lucide Icon | Applicable Statuses |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Success / Active** | **Emerald** | `bg-emerald-50 text-emerald-700 border-emerald-200` | `bg-emerald-950/60 text-emerald-300 border-emerald-800` | `Bot`, `CheckCircle2` | `AI_ACTIVE`, `CONFIRMED`, `DELIVERED`, `PAID`, `In Stock` |
| **Warning / Pending** | **Amber** | `bg-amber-50 text-amber-700 border-amber-200` | `bg-amber-950/60 text-amber-300 border-amber-800` | `Clock`, `AlertTriangle` | `DRAFT`, `PENDING_REVIEW`, `PACKING`, `Low Stock` |
| **Urgent / Red Flag** | **Rose** | `bg-rose-50 text-rose-700 border-rose-200` | `bg-rose-950/60 text-rose-300 border-rose-800` | `Flag`, `AlertCircle`, `XCircle` | `NEEDS_HUMAN_REVIEW` (Red Flag), `PAUSED_BY_ERROR`, `CANCELLED`, `Out of Stock` |
| **Info / In-Progress** | **Sky / Blue** | `bg-sky-50 text-sky-700 border-sky-200` | `bg-sky-950/60 text-sky-300 border-sky-800` | `UserCheck`, `Truck` | `HUMAN_TAKEOVER`, `SHIPPING`, `Web Chat` |
| **Neutral / Archived** | **Slate** | `bg-slate-100 text-slate-700 border-slate-200` | `bg-slate-800 text-slate-300 border-slate-700` | `Archive`, `MinusCircle` | `CLOSED`, `UNFULFILLED`, `UNPAID`, `RETURNED` |

---

## 3. Typography & Spacing Scale
- **Font Family:** `Inter` (Vietnamese diacritic support) for UI prose; `JetBrains Mono` (`font-mono`) for SKUs, Order Numbers (`#ORD-2027-001`), stock counters, and hold countdown timers.
- **Type Scale:**
  - Page Title: `text-lg xl:text-xl font-semibold tracking-tight`
  - Panel / Card Title: `text-sm font-semibold`
  - Body / Message Copy: `text-sm leading-relaxed`
  - Metadata / Badges / Timestamps: `text-xs font-medium`
- **Spacing & Touch Targets:** Base `4px` grid. Interactive buttons and mobile tab triggers must maintain a minimum `40px` (`h-10`) touch target height on mobile viewports.

---

## 4. Interaction Patterns: Optimistic UI & Contextual Loading Matrix

### 4.1. Optimistic UI Policy (Where to Apply vs. Where to Block)
- **Allowed (Instant UI Update + Automatic Rollback on Error):**
  - Sending a manual staff chat message (immediately appears in thread with a subtle `Sending` clock icon, transitions to `Sent` check icon on ACK, or shows `Retry` on failure).
  - Toggling conversation control mode (`AI_ACTIVE` $\leftrightarrow$ `HUMAN_TAKEOVER`).
  - Marking conversations or notifications as read.
- **Strictly Forbidden (Must Wait for Server Transaction Confirmation):**
  - Confirming orders (`CONFIRMED`), approving `PENDING_REVIEW` exceptions, or mutating inventory (`INBOUND`, `IN_STORE_SALE`, `ADJUSTMENT`), because concurrent stock locks (`ATS`) must be validated atomically on the server first.

### 4.2. Contextual Loading Rules (Never Mix or Misapply)
Developers must choose **strictly one** loading strategy per scenario—never stack full-screen spinners on top of skeletons:

| Loading Strategy | When to Use | When NOT to Use |
| :--- | :--- | :--- |
| **Skeleton / Shimmer (`<Skeleton />`)** | **Initial cold load** of structural views before first data arrives (Inbox conversation list, initial chat thread, Products/Orders/Ledger tables). Must match exact row/card dimensions to prevent Cumulative Layout Shift (CLS). | Never re-trigger skeletons during background refetches, pagination, or tab switches when cached data already exists (use silent background revalidation instead). |
| **Lazy Loading (`next/dynamic` & `IntersectionObserver`)** | Heavy below-the-fold or secondary components (Analytics charts, CSV Bulk Import modal, Audit Log diff viewer), infinite upward scroll for older chat messages, and off-screen product thumbnails. | Never lazy-load above-the-fold primary navigation, active chat composer, or critical order action buttons. |
| **Inline Button Spinner (`Loader2` icon)** | Action buttons executing transactional mutations (`[Xác nhận đơn]`, `[Duyệt ngoại lệ]`, `[Lưu sản phẩm]`). Disables the button during flight to prevent duplicate submissions. | Never use button spinners for read-only page navigation or initial data fetching. |

---

## 5. Mobile-First Responsive Layout Blueprint
All layouts are authored **mobile-first** (base Tailwind classes target `< 768px`, progressively enhanced via `md:` and `xl:` breakpoints):

1. **Base Mobile (`< 768px` — Default):**
   - Single-pane viewport (`h-dvh`) with a sticky bottom/top segmented tab switcher for the Omnichannel Inbox: `[Hội thoại]` | `[Khung chat]` | `[Đơn hàng]`.
   - Data tables (Products, Orders, Inventory) collapse into compact stacked cards with primary status badges and slide-over action drawers.
2. **Tablet (`md: 768px – 1279px`):**
   - Two-column Inbox (`w-80` Conversation List + `flex-1` Active Chat Thread).
   - Customer PII & Active Order panel opens on demand via a right-side `Sheet` drawer triggered from the chat header.
3. **Desktop (`xl: >= 1280px`):**
   - Full **3-column Omnichannel Inbox** (`320px` Conversation List | `flex-1` Chat Thread | `360px` Customer & Active Order Panel) with independent column scrolling (`overflow-y-auto`).

---

## 6. Empty States, Localization & XSS-Safe Rendering
- **Actionable Empty States:** Every list/table with zero records displays a centered `lucide-react` icon, concise explanation, and primary CTA button (never a blank white box).
- **Bilingual Support (`vi` / `en`):** All static labels, status badges, and error alerts use dictionary keys supporting Vietnamese (default) and English.
- **XSS-Safe Rendering:** Never use `dangerouslySetInnerHTML`. Render all backend-sanitized strings strictly as escaped JSX text nodes.