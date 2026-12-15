# Báo cáo lệch: code hiện tại so với docs 01, 02, 04-07

Ngày khảo sát: 2026-12-15. Nguồn docs: `Document.zip` (đã chép vào `docs/`). **03-DATABASE-DESIGN.md chỉ là file rỗng (tiêu đề), không dùng để đối chiếu.** Báo cáo này chỉ đọc code, chưa sửa gì.

Cách đọc: P0 = lỗ hổng bảo mật hoặc sai hành vi nghiệp vụ, nên làm trước. P1 = lệch hợp đồng/kiến trúc. P2 = hoàn thiện, làm sau.

## 0. Việc cần xác nhận về chính docs (trước khi code)

| # | Vấn đề | Chi tiết |
|---|---|---|
| D1 | Doc 07 bị cắt cụt | Dòng cuối mục 4 dừng ở "Verify single". Thiếu phần còn lại của checklist mobile-first. |
| D2 | Doc 03 rỗng | Schema đích chưa có tài liệu. Phần sửa schema bên dưới chỉ suy ra từ 01/02/04/06. |
| D3 | Số chiều embedding | Doc 02/04 ghi `text-embedding-3-small` 1536 chiều. Code dùng `vector(1024)` (`EMBEDDING_DIM`, schema). **Đã chốt 2026-12-15: 1536**, cần đổi `EMBEDDING_DIM` và migration `vector(1024)` -> `vector(1536)` (embed lại dữ liệu cũ). |
| D4 | TTL giữ hàng | Doc: mặc định 30 phút, cấu hình `inventoryHoldTtlMinutes`. Code: cứng 15 phút (`orders.service.ts`, `inventory.service.ts` 900s). |
| D5 | Tên role | Doc 01/06: `OWNER` / `STAFF` (+ `VIEW_FULL_PII`). Code: `OWNER/MANAGER/SELLER/VIEWER`. **Đã chốt 2026-12-15: theo docs** (OWNER/STAFF + `VIEW_FULL_PII`), cần migrate role và `packages/shared` RBAC. |
| D6 | Shop hay Store | **Đã chốt giữ `Shop`/`shopId`** (2026-12-15). Docs 01, 02, 04, 06, 07 đã đổi theo; code không phải đổi tên. |
| D7 | Tên queue trong doc 01 vs 02 | Doc 01 nhắc "hold expiration", "PII scrubbing" như worker; doc 02 mới là danh sách 4 queue chính thức. Dùng doc 02. |

> Cập nhật 2026-12-15: các quyết định DB (tồn kho, embedding, vai trò, tách trạng thái đơn/hội thoại, kho tri thức AI, TTL) đã chốt theo docs. Lý do và cách migrate: [DATABASE-DECISIONS.md](DATABASE-DECISIONS.md); schema: [DATABASE-SCHEMA.dbml](DATABASE-SCHEMA.dbml).

## 1. Bảo mật và xác thực

| Hạng mục | Doc | Code | Mức |
|---|---|---|---|
| Socket.IO auth | Handshake bằng cookie, xác thực JWT + jti, join `shop:{shopId}` (06 mục 3) | `socket.gateway.ts`: lấy `shopId` từ **query string**, không xác thực. Ai biết shopId đều nghe được tin nhắn/đơn của shop khác | **P0** |
| Lưu JWT | HttpOnly + Secure + SameSite=Strict cookie (02 mục 6.1, 06) | Trả token trong body, web giữ ở `localStorage` (`apps/web/lib/auth.tsx`) | **P0** |
| jti revocation | Redis lưu access/refresh jti, logout thu hồi ngay, phát hiện dùng lại refresh | Refresh token lưu bảng `RefreshToken` trong Postgres; không có jti, không có Redis revoke, không có `/auth/logout` | **P0** |
| Sanitize XSS | `isomorphic-dompurify` ở lớp DTO (04 mục 5, 06) | Không có thư viện nào trong `apps/api` | **P0** |
| CSP và header | CSP, `X-Content-Type-Options` trên mọi response (06 mục 1) | `main.ts` chỉ bật CORS `origin: true` + credentials, không helmet. CORS mở rộng kết hợp credentials là rủi ro khi chuyển sang cookie | **P0** |
| Tenant từ session | `shopId` lấy từ JWT, không nhận từ client (06) | Route dạng `shops/:shopId/...`, kiểm bằng `ShopGuard`. Cần xem lại guard có buộc shop thuộc user, và web-chat public có cô lập token theo shop | P1 |
| Rate limit | Web chat 20 tin/phút/phiên (Redis sliding window), `429 RATE_LIMIT_EXCEEDED` | Không có | P1 |
| Idempotency-Key | Bắt buộc ở tạo/xác nhận đơn, `409 DUPLICATE_IDEMPOTENCY_KEY` | Không có | P1 |
| PII masking | Staff không có `VIEW_FULL_PII` thấy SĐT/địa chỉ đã che, cả REST lẫn Socket | Không có logic che | P1 |
| Mã hóa credential kênh | AES-256-GCM cho token kênh | Cần kiểm tra `channels.service.ts` (chưa đối chiếu chi tiết) | P1 |
| Hash mật khẩu | Argon2 hoặc Bcrypt | bcryptjs, đạt | OK |
| Lint chặn pattern nguy hiểm | `$queryRawUnsafe`, `dangerouslySetInnerHTML`, hex cứng | Chưa có rule. Hiện web không dùng `dangerouslySetInnerHTML` và không hex cứng trong tsx | P2 |

## 2. Hợp đồng API (doc 06)

| Hạng mục | Doc | Code |
|---|---|---|
| Base path | `/api/v1` | `/api` |
| Envelope | `{ success, data, meta, error }` cho mọi response | Trả dữ liệu trần |
| Mã lỗi miền | `AUTH_TOKEN_REVOKED`, `TENANT_ACCESS_DENIED`, `INSUFFICIENT_ATS_STOCK`, `ORDER_SHIPPING_LOCKED`... | Không có hệ mã lỗi |
| Phân trang | Cursor (`cursor` + `take 20`) | Cần kiểm tra từng list; chưa thấy cursor |
| Route | `/conversations`, `/orders`, `/products`, `/shops/settings`... | `shops/:shopId/...`, có route khác tên: `take-over`, `pause-ai`, `request-confirm`, `customer-confirm` |
| Route chưa có | `/auth/logout`, `/shops/settings`, `/shops/channels/:provider/connect`, `/products/import`, `/inventory/ledger`, `/inventory/movements`, `PATCH /conversations/:id/control-mode`, `POST /orders/:id/approve`, `PATCH /orders/:id/status`, `/webhooks/meta`, `/webhooks/zalo`, `/webhooks/simulator`, `/audit-logs` | Chưa có (bảng `AuditLog` có trong schema nhưng chưa thấy dùng ở service) |
| Socket events | `message:created`, `conversation:updated`, `order:updated`, `inventory:alert`, `channel:alert` | Chỉ `message:new` và `ai:order-draft` |

## 3. Nghiệp vụ và dữ liệu (doc 01, 04)

| Hạng mục | Doc | Code | Mức |
|---|---|---|---|
| Khóa SHIPPING | Hủy/sửa bị chặn khi `SHIPPING`, trả `409 ORDER_SHIPPING_LOCKED`; trước đó cancel/modify đi `NEEDS_HUMAN_REVIEW` | `OrderStatus` có `SHIPPING` nhưng chưa xác minh `cancel` chặn đúng; chưa có `NEEDS_HUMAN_REVIEW` cho yêu cầu hủy | **P0** |
| Mô hình tồn kho | `onHand`, `reserved`, `ATS = onHand - reserved`; xác nhận đơn trừ `onHand`; bán tại quầy trừ thẳng | `onHand` (gồm hàng đã bán chưa giao), `onHold`, `stockedOut`; sellable = `onHand - onHold - stockedOut`. Ngữ nghĩa khác, cần ánh xạ hoặc đổi | **P0** |
| Cảnh báo bán tại quầy | `inventory:alert` `IN_STORE_CONFLICT` khi `onHand < reserved` | Có `MovementSourceType.STORE_SALE`, chưa thấy cảnh báo | P1 |
| Trạng thái đơn | `status`: DRAFT, PENDING_REVIEW, CONFIRMED, CANCELLED; `fulfillmentStatus`: UNFULFILLED, PACKING, SHIPPING, DELIVERED, RETURN_REQUESTED, RETURNED, CANCELLED; `paymentStatus`: UNPAID, PAID, REFUNDED | `status` có AWAITING_CUSTOMER_CONFIRM, AWAITING_SELLER_CONFIRM, SHIPPING, COMPLETED; `deliveryStatus` NOT_SHIPPED/SHIPPING/DELIVERED/RETURNED; `paymentStatus` thêm PARTIAL | P1 |
| Luồng chốt đơn | AI hỏi xác nhận cuối, khách nhắn từ khóa hoặc Quick Reply thì tự `CONFIRMED` | Code đi qua `AWAITING_CUSTOMER_CONFIRM` rồi `AWAITING_SELLER_CONFIRM` (chủ shop xác nhận thêm lần nữa). Trái "không ma sát" | **P0** |
| Hội thoại 2 lớp | `controlMode` (AI_ACTIVE, NEEDS_HUMAN_REVIEW, HUMAN_TAKEOVER, PAUSED_BY_ERROR, CLOSED) + `dialogueStage` | `status` (OPEN, HANDED_OVER, PAUSED, CLOSED) + `aiEnabled`; không có `dialogueStage` | P1 |
| Vòng lặp tự học | `AiFeedbackDataset`, worker xóa PII rồi embed vào `KnowledgeChunk` theo shop (queue `ai-learning-pipeline`) | Chưa có bảng/worker. Embedding đang là 4 bảng riêng (product/variant/policy/FAQ) | P1 |
| Tool calling | `search_products`, `check_variant_stock`, `get_shop_policies`, `upsert_draft_order`, `confirm_order`, `escalate_to_human`, validate bằng Zod trong `@orderwise/shared` | `search_catalog`, `create_order_draft`, `request_customer_confirm`, `lookup_policy`, `hand_to_seller`; `packages/shared` chỉ có RBAC, chưa có Zod | P1 |
| RAG hybrid | Rewrite câu hỏi bằng 6 tin gần nhất; vector top-5, ngưỡng cosine 0.72; tra SKU chính xác song song; HNSW | Vector cosine + ILIKE fallback; chưa thấy rewrite, ngưỡng, HNSW | P1 |
| Chống prompt injection | Bọc `<customer_message>`, chỉ thị chống ghi đè | Cần kiểm tra prompt trong `ai.service.ts` (chưa đối chiếu) | P1 |
| LLM fallback | OpenAI chính, Gemini `gemini-2.5-flash` dự phòng khi timeout/5xx | Chỉ `OpenAiProvider` (tương thích OpenAI) + Mock | P1 |
| Hàng đợi | 4 queue: `inbound-messages`, `outbound-dispatch`, `inventory-holds`, `ai-learning-pipeline`; lock `lock:conv:{id}`, debounce 1.5s | 5 queue `ow-ai-*` (intent, hold-timeout, hold-timeout-scan, delivery-retry, embedding); không có lock theo hội thoại, không debounce | P1 |
| Webhook kênh | Meta HMAC, Zalo MAC, dedup `externalMessageId`, trả 200 dưới 200ms | Chưa có webhook, chỉ web-chat | P1 |
| Import CSV/Excel | Nhập dòng hợp lệ, báo lỗi từng dòng | Chưa có | P2 |
| Phương thức thanh toán theo shop | `enabledPaymentMethods` cấu hình | Chưa có | P2 |
| Truy vấn N+1 | Cấm query trong vòng lặp, index bắt đầu bằng `shopId` | Cần rà từng service; một số index có `shopId` đứng đầu | P2 |

## 4. UI/UX (doc 05)

| Hạng mục | Doc | Code | Mức |
|---|---|---|---|
| Emoji | Cấm trong giao diện | Có trong `apps/web/app/chat/[slug]/page.tsx` | P1 |
| Dark/Light | `next-themes`, token CSS | Tailwind `darkMode: 'class'` và biến CSS có, nhưng không có `next-themes`, chưa có công tắc | P1 |
| Màu | Token Indigo/Slate như bảng 2.1, badge ngữ nghĩa 2.2 | Dùng bộ biến shadcn mặc định; cần đối chiếu giá trị và thêm badge theo trạng thái | P2 |
| Phông | Inter + JetBrains Mono | Có nhắc Inter/JetBrains ở 1 file, cần xác nhận cấu hình `next/font` | P2 |
| Skeleton | `<Skeleton />` cho lần tải đầu | Không có component Skeleton; chỉ có spinner toàn trang `FullPageLoader` | P1 |
| Lazy loading | `next/dynamic`, `IntersectionObserver` | Không dùng | P2 |
| Spinner nút | `Loader2` trong nút giao dịch, khóa nút khi đang gửi | `Loader2` chỉ ở `full-page-loader.tsx`; nút chưa có trạng thái loading | P1 |
| Optimistic UI | Chỉ gửi tin nhắn nhân viên, đổi chế độ, đánh dấu đã đọc | Chỉ có bong bóng tin nhắn khách ở widget chat | P2 |
| Mobile-first | Tab 3 ngăn trên mobile, bảng thành thẻ, 2 cột tablet, 3 cột desktop, `h-dvh`, nút cao tối thiểu 40px | Không dùng `h-dvh`; layout inbox cần đối chiếu | P1 |
| Thời gian thực | Socket.IO client | `apps/web` không có `socket.io-client`, web chưa nhận realtime | P1 |
| Trạng thái rỗng | Icon + mô tả + CTA | Cần rà từng trang | P2 |
| i18n vi/en | Có | Có (`lib/i18n.ts`, `locale.tsx`), đạt | OK |

## 5. Kiểm thử và chất lượng (doc 07)

| Hạng mục | Doc | Code |
|---|---|---|
| Unit test | `pnpm test` phủ giá, tồn kho, PII mask, Zod, tool handler | `apps/api` khai báo `jest` nhưng không có file `*.spec.ts` nào được commit |
| E2E/concurrency | `pnpm test:e2e` trên Postgres+Redis; 10 xác nhận đồng thời cho 1 tồn thì đúng 1 thành công | Chỉ có `apps/api/scripts/ai-e2e.js` (kịch bản AI), không có stress test |
| Script `test:e2e` | Có | Chưa khai báo |
| Lint | Cấm `$queryRawUnsafe`, `dangerouslySetInnerHTML`, hex cứng | `lint` có, chưa có rule tùy chỉnh |
| Benchmark AI | 7 kịch bản AI-01..07 | Có `scripts/research/rq*-eval.js` (nghiên cứu), chưa khớp 7 kịch bản này |
| Webhook Simulator | `ENABLE_WEBHOOK_SIMULATOR` | Chưa có |

## 6. Thứ tự đề xuất

1. **Lớp bảo mật (P0)**: Socket.IO xác thực, HttpOnly cookie + jti Redis + `/auth/logout`, helmet/CSP, sanitize DTO, siết CORS.
2. **Nghiệp vụ lõi (P0)**: chốt đơn không ma sát (bỏ bước seller confirm), khóa `SHIPPING`, thống nhất mô hình tồn kho và TTL cấu hình được. Phụ thuộc quyết định D3, D4, D6 và phần 03 của team khác.
3. **Test nền (P1)**: unit + stress test 10 yêu cầu đồng thời, viết trước khi đổi logic tồn kho để có lưới an toàn.
4. **Hợp đồng API (P1)**: `/api/v1`, envelope, mã lỗi, cursor, Idempotency-Key, rate limit, PII masking.
5. **AI (P1)**: tool calling theo doc 04, Gemini fallback, vòng lặp tự học, queue theo doc 02.
6. **UI (P1)**: bỏ emoji, Skeleton + spinner nút, `next-themes`, mobile-first inbox, Socket.IO client.
7. **Kênh và nâng cao (P1-P2)**: webhook Meta/Zalo, simulator, import CSV, audit-logs.
