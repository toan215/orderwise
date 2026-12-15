# Báo cáo quyết định thiết kế Database (2026-12-15)

Báo cáo này ghi lại các thay đổi đã chốt cho schema đích của Orderwise, **vì sao chọn hướng đó** và **code hiện tại phải đổi gì**. Schema đầy đủ nằm ở [DATABASE-SCHEMA.dbml](DATABASE-SCHEMA.dbml) (vẽ trên drawDB: 22 bảng, 17 enum, 45 quan hệ). Lệch giữa code và docs xem [GAP-ANALYSIS-CODE-VS-DOCS.md](GAP-ANALYSIS-CODE-VS-DOCS.md).

> Phạm vi: đây là tài liệu quyết định, **chưa phải migration**. Chưa có dòng code hay migration nào được sửa theo báo cáo này. Doc `03-DATABASE-DESIGN.md` vẫn để trống vì team khác phụ trách; file này và file DBML là đầu vào cho họ.

## 0. Tóm tắt

| # | Hạng mục | Quyết định | Nguồn chọn |
|---|---|---|---|
| 1 | Tên thực thể gốc | `Shop` / `shopId` | Code (710 chỗ), docs đã đổi theo |
| 2 | Mô hình tồn kho | Hai bộ đếm `onHand` + `reserved`, sổ cái bất biến | Docs 01/06, bổ sung 3 điểm |
| 3 | Embedding | `vector(1536)` | Docs 02/04 |
| 4 | Vai trò | `OWNER` / `STAFF` + `VIEW_FULL_PII` | Docs 01/06 |
| 5 | Trạng thái đơn hàng | Tách `status` / `fulfillmentStatus` / `paymentStatus` | Docs 01/06 |
| 6 | Trạng thái hội thoại | Tách `controlMode` + `dialogueStage` | Docs 04/06 |
| 7 | Kho tri thức AI | `KnowledgeChunk` + `AiFeedbackDataset` | Docs 04 |
| 8 | Thời gian giữ hàng | Mặc định 30 phút, cấu hình theo shop | Docs 01/04 |

Nguyên tắc chung: **docs là nguồn sự thật cho nghiệp vụ**, code chỉ thắng khi việc đổi docs rẻ hơn nhiều so với đổi code (trường hợp duy nhất là đặt tên `Shop`). Lý do: docs đã mô tả đúng các luật nghiệp vụ đã chốt (chốt đơn không ma sát, khóa `SHIPPING`, vòng lặp AI tự học), còn code hiện tại là bản trước khi các luật này chốt.

## 1. Tên thực thể: `Shop` / `shopId`

- **Chọn:** giữ `Shop`/`shopId`, không dùng `Store`/`storeId`.
- **Vì sao:** code có khoảng 710 chỗ dùng `shop` trong 46 file, docs chỉ có khoảng 52 chỗ dùng `store`. Đổi docs rẻ và an toàn hơn đổi code. Giữ nguyên cũng tránh phải migrate tên bảng và khóa ngoại.
- **Đã làm:** docs 01, 02, 04, 06, 07 đổi sang shop (route `/shops/settings`, `/shops/channels/:provider/connect`, Socket room `shop:{shopId}`). Giữ nguyên các từ đúng nghĩa: in-store, Redis Session Store, Stored XSS.
- **Tác động code:** không có.

## 2. Mô hình tồn kho: hai bộ đếm + sổ cái

- **Hiện tại (code):** ba bộ đếm `onHand` (gồm hàng đã bán chưa giao), `onHold`, `stockedOut`; `sellable = onHand - onHold - stockedOut`. Lịch sử ở bảng `StockMovement`.
- **Chọn:** `onHand` (tồn vật lý) và `reserved` (đang giữ cho đơn). `ATS = onHand - reserved`. Mọi thay đổi ghi vào `InventoryLedger` bất biến (chỉ thêm, không sửa/xóa) kèm `onHandDelta`, `reservedDelta` (hai cột delta vì `ONLINE_SALE` đổi cả hai bộ đếm), `onHandAfter`, `reservedAfter`, `orderId`, `actorId`, `reason`. Chi tiết bảng loại sổ cái, ánh xạ dữ liệu cũ và bản nháp SQL: [INVENTORY-MIGRATION-PLAN.md](INVENTORY-MIGRATION-PLAN.md).
- **Vì sao:**
  - Hai bộ đếm ánh xạ 1-1 với ngôn ngữ nghiệp vụ trong docs (ATS, reserved) nên AI tool và UI dùng chung một khái niệm.
  - Về toán học tương đương code cũ: `onHand_mới = onHand_cũ - stockedOut`, `reserved = onHold`. Không mất thông tin.
  - Sổ cái bất biến cho phép đối soát và truy vết khi chủ shop hỏi "hàng đi đâu", đúng cam kết `AuditLog` của Bên A.
  - Giảm số trạng thái cần giữ đồng bộ, ít chỗ lệch hơn dưới tải đồng thời.
- **Ba điểm bổ sung đã chốt:**
  1. **Bất biến.** DB chỉ CHECK `onHand >= 0` và `reserved >= 0`. Docs 01 ghi `ATS >= 0` nhưng bán tại quầy trừ thẳng kho có thể làm `onHand < reserved`; nếu ép `ATS >= 0` ở DB thì bán tại quầy sẽ bị chặn, mâu thuẫn quyết định nghiệp vụ. Luồng online chặn khi `ATS < qty`. Bán tại quầy được phép vượt, bắn cảnh báo đỏ `IN_STORE_CONFLICT` qua Socket.IO để chủ shop tự xử lý với khách online. UI hiển thị `max(ATS, 0)`.
  2. **Thêm loại `RESTOCK`** vào sổ cái. Doc 06 chỉ có INBOUND, RESERVE, RELEASE, ONLINE_SALE, IN_STORE_SALE, ADJUSTMENT, nhưng hủy đơn đã trừ kho hoặc trả hàng cần cộng lại `onHand`; dùng INBOUND sẽ lẫn với nhập kho thật, dùng ADJUSTMENT thì bắt phải có lý do thủ công.
  3. **Khóa theo thứ tự.** Khi giữ hàng nhiều dòng, khóa `SELECT ... FOR UPDATE` các `InventoryItem` theo `variantId` tăng dần. Hai đơn đặt cùng lúc các SKU giao nhau theo thứ tự khác nhau sẽ không bao giờ khóa chéo.
- **Phương án đã loại:** giữ ba bộ đếm. Dư một trạng thái, khó giải thích, và `stockedOut` thực chất là phần `onHand` đã rời kho.
- **Tác động code:** `inventory.service.ts` đổi `onHold` -> `reserved`, gộp `stockedOut` vào `onHand`, `StockMovement` -> `InventoryLedger`; `hold()` giữ `FOR UPDATE` nhưng thêm sắp xếp. Test đồng thời (Concurrency Stress Test) phải có ca hai đơn giao nhau SKU theo thứ tự ngược.

## 3. Embedding: `vector(1536)`

- **Hiện tại:** `vector(1024)` với `EMBEDDING_DIM=1024`.
- **Chọn:** `vector(1536)`.
- **Vì sao:** `text-embedding-3-small` (mô hình đã chốt) cho 1536 chiều mặc định. Cắt về 1024 cần tham số `dimensions` và làm giảm chất lượng truy hồi một chút, mà không có lợi ích nghiệp vụ nào. Docs 02/04 đã ghi 1536. Với quy mô shop nhỏ, chênh lệch lưu trữ là không đáng kể.
- **Tác động code:** đổi `EMBEDDING_DIM`, migration đổi kiểu cột, **embed lại toàn bộ dữ liệu cũ** (vector khác chiều không so sánh được), xây lại chỉ mục HNSW `vector_cosine_ops`. Cần chạy ngoài giờ cao điểm.

## 4. Vai trò: `OWNER` / `STAFF` + `VIEW_FULL_PII`

- **Hiện tại:** `OWNER / MANAGER / SELLER / VIEWER` trong code và `packages/shared` RBAC.
- **Chọn:** hai vai trò `OWNER`, `STAFF`; quyền xem đầy đủ PII là cờ riêng `canViewFullPii` trên `ShopMember`.
- **Vì sao:** khách hàng mục tiêu là chủ shop nhỏ/hộ kinh doanh, thường chỉ có chủ và vài nhân viên; bốn bậc vai trò là thừa và làm UI phân quyền phức tạp. Tách PII thành cờ độc lập giúp che số điện thoại/địa chỉ cho nhân viên mới mà không cần tạo thêm vai trò, phù hợp yêu cầu bảo mật dữ liệu.
- **Đánh đổi:** mất mức "chỉ xem" (VIEWER) và "quản lý" (MANAGER). Nếu sau này cần, thêm giá trị enum là thay đổi cộng thêm, không phá dữ liệu.
- **Tác động code:** migrate dữ liệu (`MANAGER`, `SELLER` -> `STAFF`; `VIEWER` -> `STAFF` với quyền ghi bị tắt hoặc xem xét từng trường hợp), sửa RBAC trong `packages/shared`, guard, seed và UI.

## 5. Trạng thái đơn hàng: tách thành ba trường

- **Hiện tại:** một enum `OrderStatus` gồm `DRAFT, AWAITING_CUSTOMER_CONFIRM, AWAITING_SELLER_CONFIRM, CONFIRMED, SHIPPING, COMPLETED, CANCELLED`, cộng `deliveryStatus` (`NOT_SHIPPED, SHIPPING, DELIVERED, RETURNED`) và `paymentStatus` có `PARTIAL`. `SHIPPING` nằm ở hai nơi.
- **Chọn:**
  - `status`: `DRAFT, PENDING_REVIEW, CONFIRMED, CANCELLED` (vòng đời chốt đơn).
  - `fulfillmentStatus`: `UNFULFILLED, PACKING, SHIPPING, DELIVERED, RETURN_REQUESTED, RETURNED, CANCELLED` (giao vận).
  - `paymentStatus`: `UNPAID, PAID, REFUNDED`.
- **Vì sao:**
  - Chuẩn thương mại điện tử: giao hàng và thanh toán chạy độc lập (COD giao xong mới trả tiền; chuyển khoản trả trước khi giao). Một enum gộp không biểu diễn được tổ hợp "đã giao, chưa thu tiền".
  - Khóa cứng "đã sang `SHIPPING` thì không hủy/sửa" thành một điều kiện duy nhất trên `fulfillmentStatus` (`409 ORDER_SHIPPING_LOCKED`), thay vì rải ở hai enum.
  - Chốt đơn không ma sát bỏ bước `AWAITING_SELLER_CONFIRM`: AI tự chuyển `DRAFT -> CONFIRMED` khi khách xác nhận; chủ shop chỉ can thiệp khi ngoài chính sách, qua `PENDING_REVIEW`. Bước chờ duyệt thường trực không còn cần.
  - Mở đường cho đổi/trả sau khi nhận hàng (`RETURN_REQUESTED`, `RETURNED`) theo luật đã chốt.
- **Đánh đổi:** bỏ `PARTIAL` (thanh toán một phần). Các phương thức đã chốt (COD, chuyển khoản/QR, tại quầy) đều thanh toán đủ một lần; cọc/trả góp chưa nằm trong phạm vi. Nếu cần sau này, thêm `PARTIALLY_PAID` là thay đổi cộng thêm.
- **Ánh xạ dữ liệu cũ:**

| Cũ | Mới |
|---|---|
| `status = DRAFT` | `status = DRAFT` |
| `AWAITING_CUSTOMER_CONFIRM` | `status = DRAFT` (giai đoạn hội thoại `AWAITING_FINAL_CONFIRM`) |
| `AWAITING_SELLER_CONFIRM` | `status = PENDING_REVIEW` |
| `CONFIRMED` | `status = CONFIRMED` |
| `SHIPPING` | `status = CONFIRMED`, `fulfillmentStatus = SHIPPING` |
| `COMPLETED` | `status = CONFIRMED`, `fulfillmentStatus = DELIVERED` |
| `CANCELLED` | `status = CANCELLED`, `fulfillmentStatus = CANCELLED` |
| `deliveryStatus` `NOT_SHIPPED / SHIPPING / DELIVERED / RETURNED` | `UNFULFILLED / SHIPPING / DELIVERED / RETURNED` (khi `status` đã `CONFIRMED`, `deliveryStatus` cũ thắng nếu mâu thuẫn với `OrderStatus` cũ) |
| `paymentStatus = PARTIAL` | `UNPAID`, **gắn cờ rà soát tay** (mất thông tin số tiền đã thu) |

- **Tác động code:** `orders.service.ts`, controller, DTO, web (bảng đơn, thẻ đơn), Socket `order:updated` gửi đủ ba trường, bộ lọc `/orders` theo ba trường; thêm bất biến `ORDER_SHIPPING_LOCKED`.

## 6. Trạng thái hội thoại: `controlMode` + `dialogueStage`

- **Hiện tại:** `status` (`OPEN, HANDED_OVER, PAUSED, CLOSED`) và `aiEnabled: boolean`; `IntentStatus` riêng cho ý định.
- **Chọn:** hai tầng độc lập.
  - `controlMode` (ai đang trả lời): `AI_ACTIVE, NEEDS_HUMAN_REVIEW, HUMAN_TAKEOVER, PAUSED_BY_ERROR, CLOSED`.
  - `dialogueStage` (tiến độ phễu mua): `GREETING_AND_QA, COLLECTING_ORDER_INFO, AWAITING_FINAL_CONFIRM, PENDING_MERCHANT_REVIEW, ORDER_COMPLETED, CANCELLED_OR_EXPIRED`.
  - Thêm `escalationReason` và `assignedToId`.
- **Vì sao:**
  - Hai câu hỏi khác nhau ("ai đang cầm lái?" và "khách đang ở bước nào?") bị gộp trong `status`/`aiEnabled`, nên không biểu diễn được "AI đã dừng vì ngoại lệ, và khách đang chờ chốt đơn".
  - Quy tắc xung đột nhiều ý định (khách vừa đặt hàng vừa đòi giảm giá riêng) cần đặt cả hai tầng cùng lúc: `NEEDS_HUMAN_REVIEW` + `PENDING_MERCHANT_REVIEW`.
  - `aiEnabled` trở thành giá trị suy ra (`controlMode = AI_ACTIVE`), hết nguy cơ hai nguồn sự thật lệch nhau.
  - Hộp thư ghim hội thoại `NEEDS_HUMAN_REVIEW` lên đầu kèm huy hiệu đỏ, truy vấn gọn trên một cột có chỉ mục `(shopId, controlMode, lastMessageAt)`.
- **Ánh xạ dữ liệu cũ:** `OPEN` -> `AI_ACTIVE`; `HANDED_OVER` -> `HUMAN_TAKEOVER` (hoặc `NEEDS_HUMAN_REVIEW` nếu chưa ai nhận); `PAUSED` -> `PAUSED_BY_ERROR`; `CLOSED` -> `CLOSED`. `dialogueStage` khởi tạo `GREETING_AND_QA`, hoặc suy từ đơn gần nhất. `IntentStatus` cũ không ánh xạ tự động 1-1, cần xem lại cách pipeline AI đang dùng nó.
- **Tác động code:** pipeline AI (`ai.queues.ts` và các worker), tool `escalate_to_human`, gateway Socket (`conversation:updated`), UI hộp thư.

## 7. Kho tri thức AI: `KnowledgeChunk` + `AiFeedbackDataset`

- **Hiện tại:** bốn bảng embedding riêng.
- **Chọn:**
  - `KnowledgeChunk`: một bảng chứa mọi đoạn tri thức, phân loại bằng `sourceType` (`PRODUCT, POLICY, FAQ, LEARNED_FEEDBACK`), mọi dòng có `shopId`, một cột `embedding vector(1536)`.
  - `AiFeedbackDataset`: lưu cặp `(câu hỏi khách + ngữ cảnh -> cách chủ shop xử lý)`, trạng thái `PENDING_SCRUB -> PENDING_EMBED -> EMBEDDED / FAILED`, trỏ tới `KnowledgeChunk` đã sinh ra.
- **Vì sao:**
  - Một lần truy vấn ngữ nghĩa top-5 trên một bảng đạt ngưỡng cosine `>= 0.72` thay vì hợp nhất kết quả từ bốn bảng; một chỉ mục HNSW, một nơi đổi chiều vector (liên quan mục 3).
  - Cô lập dữ liệu giữa các shop là yêu cầu cứng: lọc `shopId` trong mọi truy vấn, kèm chỉ mục `(shopId, sourceType)`.
  - Tách dataset khỏi chunk để vòng lặp tự học có điểm kiểm soát: làm sạch PII bắt buộc **trước khi** nhúng, có trạng thái và truy vết (`resolvedByUserId`, liên kết tới chunk), có thể thử lại khi lỗi.
- **Lưu ý bảo mật:** `AiFeedbackDataset` giữ văn bản gốc chứa PII cho tới khi làm sạch xong. Khuyến nghị đặt chính sách lưu giữ (xóa hoặc che văn bản gốc sau khi `EMBEDDED`); chưa chốt, cần quyết định riêng.
- **Tác động code:** gộp bốn bảng embedding vào `KnowledgeChunk` (migration dữ liệu kèm embed lại vì đổi chiều), worker `ai-learning-pipeline`, truy vấn raw SQL pgvector phải dùng tham số.

## 8. Thời gian giữ hàng

- **Hiện tại:** cứng 15 phút (`orders.service.ts`, `inventory.service.ts` 900 giây).
- **Chọn:** `Shop.inventoryHoldTtlMinutes`, mặc định 30, cấu hình theo shop; `StockHolding.expiresAt = createdAt + TTL của shop`.
- **Vì sao:** khách chốt qua tin nhắn thường phản hồi chậm (đang đi làm, chuyển khoản); 15 phút làm hết hạn giữ hàng quá sớm. Mỗi shop có nhịp bán khác nhau nên cần cấu hình, không hardcode.
- **Ghi chú:** mục này đã đưa vào schema theo docs nhưng chưa được xác nhận riêng; coi là chốt nếu không có phản đối.
- **Tác động code:** đọc TTL từ shop thay cho hằng số; quét hết hạn theo `(status, expiresAt)`.

## 9. Việc phải làm theo thứ tự đề xuất

1. Team phụ trách doc 03 rà schema DBML này và điền `03-DATABASE-DESIGN.md`.
2. Viết migration Prisma theo từng nhóm, mỗi nhóm kèm script ánh xạ dữ liệu cũ ở các mục 5, 6, 7:
   - Tồn kho (mục 2) trước, vì đơn hàng và AI phụ thuộc vào nó.
   - Trạng thái đơn và hội thoại (mục 5, 6).
   - Vai trò (mục 4) cùng RBAC.
   - Embedding + `KnowledgeChunk` (mục 3, 7) làm cuối vì cần embed lại.
3. Cập nhật code dịch vụ, DTO, Socket, UI theo từng nhóm.
4. Viết test cho mỗi nhóm (đơn vị + tích hợp), riêng tồn kho thêm ca đồng thời có thứ tự khóa ngược.

## 10. Rủi ro và điểm còn mở

- **Mất thông tin `PARTIAL`:** dữ liệu cũ có `PARTIAL` sẽ về `UNPAID`, cần rà tay trước khi migrate.
- **Embed lại dữ liệu:** tốn chi phí gọi API theo số chunk hiện có; nên ước lượng trước.
- **`IntentStatus` cũ:** chưa có ánh xạ chắc chắn sang `dialogueStage`, cần đọc pipeline AI trước khi migrate.
- **Lưu giữ PII thô** trong `AiFeedbackDataset`: chưa có chính sách.
- **Doc 07 bị cắt cụt** ở cuối mục 4, vẫn cần phần còn lại từ bạn.
