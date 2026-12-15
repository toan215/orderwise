# Orderwise — Project Context

Context nền cho mọi session làm việc trong repo này. Ưu tiên: file này (quyết định đã chốt) > README.md (trạng thái code hiện tại) > `.hermes.md` (quy tắc cho Hermes/Conductor).

## 1. Dự án

**Orderwise** — hệ thống trợ lý AI bán hàng và quản lý tồn kho đa kênh (Facebook Messenger, Zalo OA, Web Chat) cho chủ shop nhỏ/hộ kinh doanh. Ngành khởi điểm: Thời trang & Phụ kiện. Bài toán: shop có lượng khách ổn định nhưng quá tải tin nhắn giờ cao điểm / ngoài giờ hành chính.

Đây là **đồ án tốt nghiệp** của nhóm 4 người: Nghiêm Hoàng Phúc (Leader), Trương Công Toàn, Nguyễn Xuân Thịnh, Thành Anh Huân. Người đang làm việc với Claude là thành viên nhóm (Full-stack: Next.js, NestJS, PostgreSQL + pgvector, Redis + BullMQ, Socket.IO, AI RAG + Tool Calling).

Bộ tài liệu kiến trúc nằm trong `docs/`: 01-BUSINESS-CONTEXT, 02-SYSTEM-ARCHITECTURE, 04-AI-ORCHESTRATION, 05-UI-UX-DESIGN-SYSTEM, 06-API-SOCKET-CONTRACT, 07-QA-REGRESSION-CHECKLIST (còn thiếu 03). Báo cáo lệch code so với docs: `docs/GAP-ANALYSIS-CODE-VS-DOCS.md`. **03-DATABASE-DESIGN.md đã giao cho team khác — bỏ qua, chỉ tập trung 04, 05, 06, 07.**

## 2. Quyết định nghiệp vụ & kỹ thuật đã chốt

**Nghiệp vụ**
- **Chốt đơn không ma sát**: AI thu thập đủ giỏ hàng nhiều món + địa chỉ, hỏi câu xác nhận cuối ("còn yêu cầu gì không?"), rồi tự chốt khi khách nhắn từ khóa xác nhận hoặc bấm Quick Reply.
- **Luật giao vận chuẩn TMĐT**: khóa cứng hủy/sửa đơn khi đã sang `SHIPPING`; khách chỉ đổi/trả sau khi nhận hàng.
- **Vòng lặp AI tự học**: trường hợp ngoài chính sách giữa Bên A (nền tảng) và Bên B (chủ shop) → `PENDING_REVIEW` / `NEEDS_HUMAN_REVIEW`; cách chủ shop xử lý được tự động làm sạch PII rồi nhúng vào pgvector **của riêng shop đó**.
- **Bán tại quầy** trừ thẳng tồn kho; nếu làm hụt hàng đang giữ online thì bắn cảnh báo đỏ trên web (In-App Notification qua Socket.IO) để chủ shop tự xử lý với khách online.
- **Thanh toán** (COD, chuyển khoản...) cấu hình linh hoạt theo từng shop.
- **Import CSV/Excel**: nhập các dòng hợp lệ, báo lỗi từng dòng sai, kèm hỗ trợ từ tư vấn viên.

**Kỹ thuật**
- Monorepo pnpm workspace. LLM chính **OpenAI** (`gpt-4o-mini` + `text-embedding-3-small`), fallback **Gemini**. Sẵn sàng trả thêm phí nếu benchmark/độ ổn định tốt hơn.
- **JWT lưu trong HttpOnly Cookie**, có `jti` revocation trên Redis.
- **4 hàng đợi BullMQ** tách riêng để chống deadlock.
- Bắt buộc có **Unit Test + Integration Test + Concurrency Stress Test**.
- Cô lập dữ liệu đa cửa hàng (shop isolation) là yêu cầu cứng.
- **Thuật ngữ: dùng `Shop`/`shopId` (không dùng `Store`/`storeId`)** trong code và docs. Đã chốt 2026-12-15 vì code có ~710 chỗ dùng `shop`; docs 01, 02, 04, 06, 07 đã được đổi theo, route `/shops/settings`, `/shops/channels/:provider/connect`, Socket room `shop:{shopId}`.
- **Mô hình tồn kho (chốt 2026-12-15)**: hai bộ đếm `onHand` (tồn vật lý) và `reserved` (đang giữ), `ATS = onHand - reserved`, kèm sổ cái bất biến `InventoryLedger` (INBOUND, RESERVE, RELEASE, ONLINE_SALE, IN_STORE_SALE, ADJUSTMENT, RESTOCK cho hủy/trả hàng). DB chỉ CHECK `onHand >= 0` và `reserved >= 0`; luồng online chặn khi `ATS < qty`; bán tại quầy được phép làm `onHand < reserved` và bắn cảnh báo `IN_STORE_CONFLICT`; UI hiển thị ATS tối thiểu 0; khóa các dòng tồn kho theo thứ tự `variantId` để tránh deadlock. Code hiện tại (`onHold`, `stockedOut`, `StockMovement`) cần migrate theo; sơ đồ đề xuất ở `docs/DATABASE-SCHEMA.dbml`.
- **Embedding (chốt 2026-12-15)**: `vector(1536)` theo `text-embedding-3-small`; code đang `vector(1024)` nên cần đổi `EMBEDDING_DIM` + migration và embed lại.
- **Vai trò (chốt 2026-12-15)**: `OWNER` / `STAFF` kèm quyền `VIEW_FULL_PII`; thay 4 role `OWNER/MANAGER/SELLER/VIEWER` trong code và `packages/shared`.
- **Trạng thái đơn (chốt 2026-12-15, theo docs)**: tách `status` (`DRAFT, PENDING_REVIEW, CONFIRMED, CANCELLED`), `fulfillmentStatus` (`UNFULFILLED, PACKING, SHIPPING, DELIVERED, RETURN_REQUESTED, RETURNED, CANCELLED`), `paymentStatus` (`UNPAID, PAID, REFUNDED`, bỏ `PARTIAL`). **Hội thoại**: `controlMode` + `dialogueStage` thay `status`/`aiEnabled`. **Tri thức AI**: một bảng `KnowledgeChunk` + `AiFeedbackDataset`. TTL giữ hàng mặc định 30 phút, cấu hình theo shop.
- Lý do từng quyết định, bảng ánh xạ dữ liệu cũ sang mới và thứ tự migration: xem `docs/DATABASE-DECISIONS.md`.

## 3. Quy tắc khi viết code & tài liệu

**Bảo mật (chống Stored XSS, SQL Injection)**
- Sanitize khi ánh xạ dữ liệu từ DB sang backend DTO bằng `sanitize-html` hoặc `isomorphic-dompurify`.
- Đặt CSP header (backend và Next.js).
- **Cấm `dangerouslySetInnerHTML`** ở frontend.
- Truy vấn qua Prisma/parameterized; raw SQL (pgvector) luôn dùng tham số, không nối chuỗi.

**UI/UX**
- **Không dùng emoji trong giao diện.** Chỉ dùng icon vector `lucide-react`. Emoji chỉ được hiển thị khi nó nằm trong nội dung tin nhắn khách gửi.
- Đơn giản, tối ưu B2B SaaS. **Mobile-first**.
- Optimistic UI **có chọn lọc** (chỉ thao tác nhẹ, dễ rollback).
- Skeleton/shimmer, lazy loading, inline button spinner: dùng **đúng ngữ cảnh**, không chồng chéo (skeleton cho tải dữ liệu lần đầu của vùng nội dung; spinner trong nút cho hành động submit; lazy loading cho thành phần nặng/ngoài viewport).

**Cách làm việc**
- Khi tạo/chỉnh tài liệu: **giải thích rõ từng phần trước khi xuất nội dung file chi tiết**.
- Ưu tiên trải nghiệm thực tế, tự động hóa tối đa thay vì bắt người dùng thao tác thủ công.
- Coi trọng kiểm thử tự động và bảo mật dữ liệu khi đề xuất thiết kế.

## 4. Khoảng cách giữa code hiện tại và quyết định đã chốt (kiểm tra 2026-12-15)

| Hạng mục | Code hiện tại | Đích đã chốt |
|---|---|---|
| Lưu JWT | `localStorage` (`apps/web/lib/auth.tsx`, README) | HttpOnly Cookie + `jti` revocation Redis |
| Sanitize XSS ở DTO | Chưa có lib (`sanitize-html`/`isomorphic-dompurify`) trong `apps/api` | Bắt buộc ở lớp DTO |
| CSP / helmet | Chưa có | Có CSP header |
| `dangerouslySetInnerHTML` | Không dùng (đạt) | Cấm |
| Emoji trong UI | Có ở `apps/web/app/chat/[slug]/page.tsx` | Thay bằng lucide-react |
| LLM | `OpenAiProvider` + `MockLlmProvider`, chưa có Gemini fallback | OpenAI primary + Gemini fallback |
| BullMQ | Queue `HOLD_TIMEOUT`, `HOLD_TIMEOUT_SCAN`, `DELIVERY_RETRY`, `EMBEDDING` | 4 hàng đợi chống deadlock (đối chiếu lại với 02/04 khi triển khai) |
| Kênh | Chỉ Web Chat; Messenger/Zalo chưa gắn webhook | 3 kênh |

Đây là danh sách việc cần làm dần, **không tự sửa hàng loạt** khi chưa được yêu cầu.

## 5. Lệnh & ràng buộc hay dùng

- Verify: `pnpm typecheck` (api, web); web thêm `pnpm --filter web build`.
- Cổng: API 4010, Web 3000, Postgres 5434, Redis 6379. Extension pgvector tên `vector`, `EMBEDDING_DIM` khớp `vector(1024)`.
- Giữ hàng: `hold()` dùng `SELECT ... FOR UPDATE` trong transaction của caller; trả `detail()` sau khi commit. Chi tiết xem `.hermes.md` và README.
- Không commit `.env`; chỉ dùng `.env.example`.
