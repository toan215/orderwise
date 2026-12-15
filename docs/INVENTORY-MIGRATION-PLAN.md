# Kế hoạch migration tồn kho (2026-12-15)

Chuyển tồn kho từ ba bộ đếm (`onHand`, `onHold`, `stockedOut`) sang hai bộ đếm (`onHand`, `reserved`) kèm sổ cái `InventoryLedger` bất biến. Lý do chọn hướng này nằm ở [DATABASE-DECISIONS.md](DATABASE-DECISIONS.md) mục 2; schema đích ở [DATABASE-SCHEMA.dbml](DATABASE-SCHEMA.dbml).

> **Trạng thái: chỉ có tài liệu.** Theo yêu cầu "chưa sửa code, làm tài liệu trước", repo chưa có thay đổi nào về schema, migration hay service. Bản SQL ở mục 8 là bản nháp đã chạy thử trên một Postgres tạm (mục 7), chưa nằm trong `packages/prisma/prisma/migrations/`.

## 1. Phạm vi

**Trong phạm vi:** `InventoryItem`, `StockMovement` -> `InventoryLedger`, `StockHolding.shopId`, `Shop.inventoryHoldTtlMinutes` (thời gian giữ hàng là một phần của việc giữ hàng), khóa dòng theo `variantId`, loại `RESTOCK` khi hủy đơn đã chốt.

**Ngoài phạm vi** (làm ở các migration khác): tách trạng thái đơn hàng, đổi vai trò, `vector(1536)`, trạng thái hội thoại, `KnowledgeChunk`, endpoint bán tại quầy `POST /inventory/movements` và cảnh báo Socket `IN_STORE_CONFLICT`, phần bảo mật P0.

## 2. Thay đổi schema

| Đối tượng | Hiện tại | Sau migration |
|---|---|---|
| `InventoryItem.onHand` | tồn vật lý, **gồm** hàng đã bán chưa giao | tồn vật lý trong shop, `CHECK >= 0` |
| `InventoryItem.onHold` | đang giữ | đổi tên thành `reserved`, `CHECK >= 0` |
| `InventoryItem.stockedOut` | đã bán, chưa rời kho | **bỏ** (gộp vào `onHand`) |
| `StockMovement` | log số lượng "sellable" có dấu | đổi tên `StockMovementLegacy`, chỉ đọc |
| `InventoryLedger` | không có | **mới**, chỉ thêm, không sửa |
| `StockHolding.shopId` | không có | **mới**, `NOT NULL`, backfill từ `InventoryItem` |
| `Shop.inventoryHoldTtlMinutes` | TTL cứng 15 phút trong code | cột mới, mặc định 30 |
| Enum `LedgerType` | không có | `INBOUND, RESERVE, RELEASE, ONLINE_SALE, IN_STORE_SALE, ADJUSTMENT, RESTOCK` |

Enum `StockChangeType` và `MovementSourceType` giữ lại, chỉ phục vụ bảng legacy.

## 3. Ánh xạ dữ liệu

```
onHand mới   = onHand cũ - stockedOut cũ
reserved mới = onHold cũ
ATS          = onHand mới - reserved mới = onHand cũ - onHold cũ - stockedOut cũ
```

ATS của mọi mặt hàng giữ nguyên sau migration. Ví dụ: `onHand=10, onHold=2, stockedOut=3` -> `onHand=7, reserved=2`, ATS 5 trước và sau.

## 4. Thiết kế InventoryLedger

DBML ban đầu có một cột `quantity` "đổi của onHand hoặc reserved", mơ hồ vì `ONLINE_SALE` đổi cả hai. Bản này dùng **hai cột delta** để mỗi dòng tự mô tả đầy đủ:

| Cột | Ý nghĩa |
|---|---|
| `onHandDelta`, `reservedDelta` | thay đổi có dấu của từng bộ đếm |
| `onHandAfter`, `reservedAfter` | giá trị sau thay đổi; luôn bằng giá trị trước cộng delta |
| `type`, `refOrderId`, `actorId`, `reason`, `createdAt` | loại, đơn liên quan, người thực hiện, lý do (bắt buộc với `ADJUSTMENT`) |

| Loại | `onHandDelta` | `reservedDelta` | Khi nào |
|---|---|---|---|
| `INBOUND` | +q | 0 | nhập kho |
| `RESERVE` | 0 | +q | giữ hàng cho đơn nháp |
| `RELEASE` | 0 | -q | đơn nháp hủy hoặc hết hạn |
| `ONLINE_SALE` | -q | -q | đơn online được chốt (giữ hàng thành bán) |
| `IN_STORE_SALE` | -q | 0 | bán tại quầy, có thể làm `onHand < reserved` |
| `ADJUSTMENT` | tùy | tùy | chỉnh tay, hoặc số dư đầu kỳ |
| `RESTOCK` | +q | 0 | đơn đã chốt bị hủy hoặc trả |

Các ràng buộc đi kèm:
- `CHECK` ở `InventoryItem`: `onHand >= 0` và `reserved >= 0`. Không CHECK hiệu `onHand - reserved >= 0`, vì bán tại quầy được phép vượt (quyết định đã chốt).
- `CHECK` ở sổ cái: các cột `*After` không âm; `ADJUSTMENT` phải có `reason`.
- Trigger `BEFORE UPDATE` chặn sửa dòng sổ cái. Xóa vẫn cho phép để xóa shop hoặc biến thể còn cascade được.
- **Số dư đầu kỳ:** mỗi mặt hàng có đúng một dòng `ADJUSTMENT` (`onHandDelta = onHand`, `reservedDelta = reserved`), để tổng mọi delta luôn bằng bộ đếm hiện tại.
- **Vì sao không chuyển lịch sử cũ vào sổ cái:** `StockMovement` cũ ghi số lượng theo "sellable" và không bao giờ ghi việc chuyển giữ hàng thành bán (`convertHold` không tạo dòng nào), nên không thể phát lại thành delta đúng. Giữ nguyên làm `StockMovementLegacy` để không mất dữ liệu; có thể xóa sau khi shop đã đối soát xong.

## 5. Hành vi `InventoryService` sau migration

| Thao tác | Bộ đếm | Dòng sổ cái | Ghi chú |
|---|---|---|---|
| `holdMany` | `reserved += q` | `RESERVE` | tất cả hoặc không dòng nào; gộp biến thể trùng; tạo `StockHolding` hết hạn theo TTL của shop; chặn khi `ATS < q` |
| `releaseOrderHolds` | `reserved -= q` | `RELEASE` | giữ hàng chuyển `RELEASED`, hoặc `EXPIRED` khi worker hết hạn |
| `convertOrderHolds` | `onHand -= q`, `reserved -= q` | `ONLINE_SALE` | trả `INSUFFICIENT_ON_HAND` nếu bán tại quầy đã lấy mất hàng; luồng gọi phải báo lỗi để chủ shop xử lý với khách |
| `restockOrder` | `onHand += q` | `RESTOCK` | thay logic cũ chỉ hoàn khi `stockedOut >= q` |
| `reduceOnHand` | bỏ | bỏ | hàng đã trừ ở `ONLINE_SALE`, không còn bước "rời kho" riêng |

Quy tắc đồng thời:
1. Mọi lần khóa dùng một câu `SELECT ... WHERE ... ORDER BY "variantId" FOR UPDATE`, nên hai đơn đặt các SKU giao nhau theo thứ tự khác nhau không bao giờ khóa chéo.
2. Thứ tự lấy khóa nhất quán: dòng tồn kho trước, sau đó mới sang `StockHolding`.
3. Chuyển trạng thái giữ hàng bằng `updateMany(where: { id, status: from })` để hai worker chạy song song không áp dụng một thay đổi hai lần.
4. Service nhận transaction của nơi gọi, không tự mở transaction; khi trả `ok: false` nơi gọi phải `throw` để hoàn tác phần đã làm.

## 6. Thay đổi hợp đồng API và giao diện

| Nơi | Thay đổi |
|---|---|
| `GET /shops/:id/inventory` | `onHold` -> `reserved`; bỏ `stockedOut`; `sellable` -> `ats` (không âm); giữ `onHand`, `lowStockAlert` |
| `GET /shops/:id/inventory/sellable` | trả `{ variantId, onHand, reserved, ats }` |
| Web: `lib/types.ts`, `lib/i18n.ts`, trang kho, trang dashboard | đổi tên trường, bỏ cột "Đã bán", đổi khóa dịch `inv.onHold` -> `inv.reserved` |
| AI: `intent.resolver.ts`, `rag.service.ts` | công thức khả bán thành `GREATEST(onHand - reserved, 0)` |
| `ai.workers.ts` (hết hạn giữ hàng) | gọi `releaseOrderHolds(..., 'EXPIRED')` thay vì tự cập nhật bộ đếm |
| `orders.service.ts` | TTL đọc từ `Shop.inventoryHoldTtlMinutes` thay vì 15 phút cứng; hủy đơn gọi `releaseOrderHolds` rồi `restockOrder` |
| Script `ai-e2e.js`, `research/*.js` | đổi tên trường theo schema mới |
| Docs 06 | `/inventory/ledger` và `/inventory/movements` dùng các loại ở mục 4 |

## 7. Đã kiểm chứng gì, chưa kiểm chứng gì

Đã chạy trên một Postgres 16 + pgvector tạm (đã xóa sau khi xong), áp migration `init` rồi dữ liệu cũ rồi bản nháp ở mục 8:

- Chuyển đổi đúng: mặt hàng `10/2/3` -> `onHand 7, reserved 2`; mặt hàng `5/0/0` giữ nguyên; mỗi mặt hàng có một dòng số dư đầu kỳ khớp bộ đếm.
- `StockHolding.shopId` được backfill đúng; `StockMovement` cũ còn nguyên trong `StockMovementLegacy`; `Shop.inventoryHoldTtlMinutes = 30`.
- CHECK từ chối `onHand < 0` và `reserved < 0`; vẫn cho `onHand < reserved` (ca bán tại quầy).
- Sổ cái từ chối `UPDATE`, và từ chối `ADJUSTMENT` không có `reason`.
- Dữ liệu xấu (`stockedOut > onHand`) làm migration dừng ngay với thông báo nêu id cần sửa, DB không đổi gì.
- `prisma migrate diff` giữa DB đã migrate và `schema.prisma` mới báo không lệch (có bản `schema.prisma` tương ứng, nay đã hoàn tác).

**Chưa kiểm chứng** (vì chưa viết code): `InventoryService` mới, `pnpm typecheck` cho api và web, test đơn vị, test đồng thời (hai đơn giao SKU theo thứ tự ngược), thao tác trên giao diện.

## 8. Bản nháp migration SQL

Tên đề xuất: `packages/prisma/prisma/migrations/20261215000000_inventory_two_counters/migration.sql`. Prisma chạy cả file trong một transaction. Chỉ tiến, không có bước lùi: backup bằng `pg_dump` trước khi áp, muốn quay lại thì khôi phục bản dump.

```sql
-- Inventory: three counters (onHand, onHold, stockedOut) -> two counters (onHand, reserved)
-- plus an append-only InventoryLedger. See docs/DATABASE-DECISIONS.md section 2.
--
-- Data mapping (ATS is unchanged for every item):
--   new onHand   = old onHand - old stockedOut   (sold goods are no longer counted as in stock)
--   new reserved = old onHold
--   ATS          = onHand - reserved = old onHand - old onHold - old stockedOut
--
-- Forward-only. Take a pg_dump before applying; rollback means restoring that dump.
-- Prisma applies this file in one transaction, so a failing precheck leaves the DB untouched.

-- 1. Precheck: refuse to run on data the new CHECK constraints would reject.
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg("id", ', ') INTO bad
  FROM "InventoryItem"
  WHERE "onHold" < 0 OR "stockedOut" < 0 OR "onHand" - "stockedOut" < 0;

  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'inventory migration aborted: fix these InventoryItem ids first (negative counter, or stockedOut greater than onHand): %', bad;
  END IF;
END $$;

-- 2. Shop: per-shop hold TTL (was hardcoded to 15 minutes in code).
ALTER TABLE "Shop" ADD COLUMN "inventoryHoldTtlMinutes" INTEGER NOT NULL DEFAULT 30;

-- 3. InventoryItem: convert counters, then drop the old ones.
ALTER TABLE "InventoryItem" ADD COLUMN "reserved" INTEGER NOT NULL DEFAULT 0;

UPDATE "InventoryItem"
SET "reserved" = "onHold",
    "onHand"   = "onHand" - "stockedOut";

ALTER TABLE "InventoryItem" DROP COLUMN "onHold";
ALTER TABLE "InventoryItem" DROP COLUMN "stockedOut";

-- ATS may go below zero only through an in-store sale (onHand < reserved), so the DB
-- constrains each counter on its own, not their difference.
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_onHand_nonneg" CHECK ("onHand" >= 0);
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_reserved_nonneg" CHECK ("reserved" >= 0);

-- 4. InventoryLedger.
CREATE TYPE "LedgerType" AS ENUM ('INBOUND', 'RESERVE', 'RELEASE', 'ONLINE_SALE', 'IN_STORE_SALE', 'ADJUSTMENT', 'RESTOCK');

CREATE TABLE "InventoryLedger" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "inventoryId" TEXT NOT NULL,
    "type" "LedgerType" NOT NULL,
    "onHandDelta" INTEGER NOT NULL,
    "reservedDelta" INTEGER NOT NULL,
    "onHandAfter" INTEGER NOT NULL,
    "reservedAfter" INTEGER NOT NULL,
    "refOrderId" TEXT,
    "actorId" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryLedger_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InventoryLedger_after_nonneg" CHECK ("onHandAfter" >= 0 AND "reservedAfter" >= 0),
    CONSTRAINT "InventoryLedger_adjustment_reason" CHECK ("type" <> 'ADJUSTMENT' OR "reason" IS NOT NULL)
);

CREATE INDEX "InventoryLedger_shopId_createdAt_idx" ON "InventoryLedger"("shopId", "createdAt");
CREATE INDEX "InventoryLedger_inventoryId_createdAt_idx" ON "InventoryLedger"("inventoryId", "createdAt");

ALTER TABLE "InventoryLedger" ADD CONSTRAINT "InventoryLedger_inventoryId_fkey" FOREIGN KEY ("inventoryId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InventoryLedger" ADD CONSTRAINT "InventoryLedger_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only: rows can be inserted, never changed. (Deletes stay possible so that
-- deleting a shop or variant can still cascade.)
CREATE FUNCTION "inventory_ledger_block_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'InventoryLedger is append-only: UPDATE is not allowed';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "InventoryLedger_no_update"
BEFORE UPDATE ON "InventoryLedger"
FOR EACH ROW EXECUTE FUNCTION "inventory_ledger_block_update"();

-- One opening-balance row per item, so the sum of all deltas equals the counters from day one.
INSERT INTO "InventoryLedger"
  ("id", "shopId", "inventoryId", "type", "onHandDelta", "reservedDelta", "onHandAfter", "reservedAfter", "reason", "createdAt")
SELECT gen_random_uuid()::text, "shopId", "id", 'ADJUSTMENT', "onHand", "reserved", "onHand", "reserved",
       'Opening balance at migration to the two-counter model (old history kept in StockMovementLegacy)',
       CURRENT_TIMESTAMP
FROM "InventoryItem";

-- 5. Keep the old movement log as a read-only archive. Its quantities were sellable deltas
--    and it never recorded hold conversions, so it cannot be replayed into the ledger.
ALTER TABLE "StockMovement" RENAME TO "StockMovementLegacy";
ALTER TABLE "StockMovementLegacy" RENAME CONSTRAINT "StockMovement_pkey" TO "StockMovementLegacy_pkey";
ALTER TABLE "StockMovementLegacy" RENAME CONSTRAINT "StockMovement_inventoryId_fkey" TO "StockMovementLegacy_inventoryId_fkey";
ALTER TABLE "StockMovementLegacy" RENAME CONSTRAINT "StockMovement_shopId_fkey" TO "StockMovementLegacy_shopId_fkey";
ALTER INDEX "StockMovement_inventoryId_createdAt_idx" RENAME TO "StockMovementLegacy_inventoryId_createdAt_idx";

-- 6. StockHolding: carry shopId so holds can be isolated per shop.
ALTER TABLE "StockHolding" ADD COLUMN "shopId" TEXT;

UPDATE "StockHolding" h
SET "shopId" = i."shopId"
FROM "InventoryItem" i
WHERE i."id" = h."inventoryId";

ALTER TABLE "StockHolding" ALTER COLUMN "shopId" SET NOT NULL;
ALTER TABLE "StockHolding" ADD CONSTRAINT "StockHolding_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
```

## 9. Kế hoạch khi được duyệt viết code

Thứ tự và phạm vi file:

1. `packages/prisma/prisma/schema.prisma` + thư mục migration ở mục 8, rồi `prisma generate` (client sinh sẵn được commit, diff khá lớn do khác phiên bản sinh).
2. `apps/api/src/inventory/inventory.service.ts` và `inventory.controller.ts` theo mục 5, 6.
3. Nơi gọi: `orders.service.ts`, `ai.workers.ts` + `ai.module.ts` (tiêm `InventoryService`), `intent.resolver.ts`, `rag.service.ts`.
4. Web, script, `seed.ts`, README và `.hermes.md` (nhắc `onHold` / `stockedOut`).
5. Kiểm thử bắt buộc theo CLAUDE.md: unit test cho `InventoryService` (đúng dòng sổ cái cho từng thao tác, chặn giữ quá ATS, `INSUFFICIENT_ON_HAND`), test tích hợp trên DB thật, test đồng thời hai đơn giao SKU theo thứ tự ngược (không deadlock, không bán vượt, tổng delta sổ cái bằng bộ đếm).

Phụ thuộc và điều kiện trước khi áp lên DB thật: `pg_dump`; kiểm tra mặt hàng có `stockedOut > onHand` (migration tự dừng và báo id); đảm bảo không có đơn đang ở trạng thái giữa chừng khi chạy, hoặc chạy ngoài giờ cao điểm.

## 10. Rủi ro và điểm còn mở

- **Thay đổi API không tương thích:** `onHold`, `stockedOut`, `sellable` biến mất; web và mọi client phải cập nhật cùng lúc.
- **Hủy đơn đã chốt luôn hoàn kho** (`RESTOCK`). Điều kiện "không hủy sau `SHIPPING`" thuộc migration tách trạng thái đơn; cho tới khi đó `cancel()` vẫn chưa chặn đơn đã giao.
- **`convertOrderHolds` thất bại** khi bán tại quầy đã lấy mất hàng: cần màn hình cho chủ shop xử lý (thuộc phần cảnh báo `IN_STORE_CONFLICT`, ngoài phạm vi).
- **Lịch sử cũ không vào sổ cái:** chỉ có số dư đầu kỳ; truy vết trước thời điểm migrate phải xem bảng legacy.
- **Trigger chặn `UPDATE` sổ cái** không ngăn `DELETE`/`TRUNCATE`; nếu cần bất biến mạnh hơn, tách quyền DB hoặc dùng role chỉ `INSERT`/`SELECT`.
