-- CreateEnum
CREATE TYPE "public"."UserRole" AS ENUM ('CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN');

-- CreateEnum
CREATE TYPE "public"."OrderStatus" AS ENUM ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "public"."PaymentStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "public"."OfferStatus" AS ENUM ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED', 'REJECTED');

-- CreateTable
CREATE TABLE "public"."users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "role" "public"."UserRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."restaurants" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "restaurants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."riders" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 2,
    "reservedCapacity" INTEGER NOT NULL DEFAULT 0,
    "assignedCapacity" INTEGER NOT NULL DEFAULT 0,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "riders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."orders" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "restaurantId" UUID NOT NULL,
    "status" "public"."OrderStatus" NOT NULL DEFAULT 'PLACED',
    "totalMinor" BIGINT NOT NULL,
    "deliveryLatitude" DECIMAL(9,6) NOT NULL,
    "deliveryLongitude" DECIMAL(9,6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."order_items" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPriceMinor" BIGINT NOT NULL,
    "lineTotalMinor" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."payments" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "providerPaymentId" TEXT,
    "status" "public"."PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "amountMinor" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."webhook_events" (
    "id" UUID NOT NULL,
    "eventId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "orderId" UUID NOT NULL,
    "paymentId" UUID,
    "amountMinor" BIGINT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."dispatch_offers" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "riderId" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" "public"."OfferStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dispatch_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."assignments" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "riderId" UUID NOT NULL,
    "offerId" UUID NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."idempotency_keys" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "orderId" UUID NOT NULL,
    "response" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."outbox_events" (
    "id" UUID NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."order_status_history" (
    "id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "orderId" UUID NOT NULL,
    "actorId" UUID,
    "fromStatus" "public"."OrderStatus",
    "toStatus" "public"."OrderStatus" NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "public"."users"("email");

-- CreateIndex
CREATE INDEX "users_role_idx" ON "public"."users"("role");

-- CreateIndex
CREATE UNIQUE INDEX "restaurants_userId_key" ON "public"."restaurants"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "riders_userId_key" ON "public"."riders"("userId");

-- CreateIndex
CREATE INDEX "riders_available_idx" ON "public"."riders"("available");

-- CreateIndex
CREATE INDEX "orders_customerId_createdAt_idx" ON "public"."orders"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "orders_restaurantId_status_idx" ON "public"."orders"("restaurantId", "status");

-- CreateIndex
CREATE INDEX "orders_status_createdAt_idx" ON "public"."orders"("status", "createdAt");

-- CreateIndex
CREATE INDEX "order_items_orderId_idx" ON "public"."order_items"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_providerPaymentId_key" ON "public"."payments"("providerPaymentId");

-- CreateIndex
CREATE INDEX "payments_orderId_status_idx" ON "public"."payments"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_eventId_key" ON "public"."webhook_events"("eventId");

-- CreateIndex
CREATE INDEX "webhook_events_orderId_receivedAt_idx" ON "public"."webhook_events"("orderId", "receivedAt");

-- CreateIndex
CREATE INDEX "webhook_events_processedAt_receivedAt_idx" ON "public"."webhook_events"("processedAt", "receivedAt");

-- CreateIndex
CREATE INDEX "dispatch_offers_riderId_status_idx" ON "public"."dispatch_offers"("riderId", "status");

-- CreateIndex
CREATE INDEX "dispatch_offers_status_expiresAt_idx" ON "public"."dispatch_offers"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_offers_orderId_attempt_key" ON "public"."dispatch_offers"("orderId", "attempt");

-- CreateIndex
CREATE UNIQUE INDEX "assignments_orderId_key" ON "public"."assignments"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "assignments_offerId_key" ON "public"."assignments"("offerId");

-- CreateIndex
CREATE INDEX "assignments_riderId_releasedAt_idx" ON "public"."assignments"("riderId", "releasedAt");

-- CreateIndex
CREATE INDEX "idempotency_keys_orderId_idx" ON "public"."idempotency_keys"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_customerId_key_key" ON "public"."idempotency_keys"("customerId", "key");

-- CreateIndex
CREATE INDEX "outbox_events_aggregateType_aggregateId_createdAt_idx" ON "public"."outbox_events"("aggregateType", "aggregateId", "createdAt");

-- CreateIndex
CREATE INDEX "outbox_events_publishedAt_createdAt_idx" ON "public"."outbox_events"("publishedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "order_status_history_sequence_key" ON "public"."order_status_history"("sequence");

-- CreateIndex
CREATE INDEX "order_status_history_orderId_sequence_idx" ON "public"."order_status_history"("orderId", "sequence");

-- CreateIndex
CREATE INDEX "order_status_history_toStatus_occurredAt_idx" ON "public"."order_status_history"("toStatus", "occurredAt");

-- AddForeignKey
ALTER TABLE "public"."restaurants" ADD CONSTRAINT "restaurants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."riders" ADD CONSTRAINT "riders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "public"."restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_items" ADD CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."payments" ADD CONSTRAINT "payments_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."webhook_events" ADD CONSTRAINT "webhook_events_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."webhook_events" ADD CONSTRAINT "webhook_events_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "public"."payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."dispatch_offers" ADD CONSTRAINT "dispatch_offers_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."dispatch_offers" ADD CONSTRAINT "dispatch_offers_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "public"."riders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."assignments" ADD CONSTRAINT "assignments_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."assignments" ADD CONSTRAINT "assignments_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "public"."riders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."assignments" ADD CONSTRAINT "assignments_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "public"."dispatch_offers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."idempotency_keys" ADD CONSTRAINT "idempotency_keys_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."idempotency_keys" ADD CONSTRAINT "idempotency_keys_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_status_history" ADD CONSTRAINT "order_status_history_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_status_history" ADD CONSTRAINT "order_status_history_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Constraints Prisma cannot represent. All amounts are integer minor units.
ALTER TABLE "public"."restaurants" ADD CONSTRAINT "restaurants_coordinates_check"
  CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180);
ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_values_check"
  CHECK ("totalMinor" >= 0 AND "version" >= 0 AND "deliveryLatitude" BETWEEN -90 AND 90 AND "deliveryLongitude" BETWEEN -180 AND 180);
ALTER TABLE "public"."order_items" ADD CONSTRAINT "order_items_values_check"
  CHECK ("quantity" > 0 AND "unitPriceMinor" >= 0 AND "lineTotalMinor" = "quantity"::bigint * "unitPriceMinor");
ALTER TABLE "public"."payments" ADD CONSTRAINT "payments_amount_check" CHECK ("amountMinor" >= 0);
ALTER TABLE "public"."webhook_events" ADD CONSTRAINT "webhook_events_amount_check" CHECK ("amountMinor" >= 0);
ALTER TABLE "public"."dispatch_offers" ADD CONSTRAINT "dispatch_offers_values_check"
  CHECK ("attempt" > 0 AND "expiresAt" > "createdAt");
ALTER TABLE "public"."assignments" ADD CONSTRAINT "assignments_time_check"
  CHECK ("releasedAt" IS NULL OR "releasedAt" >= "assignedAt");
ALTER TABLE "public"."riders" ADD CONSTRAINT "riders_capacity_check"
  CHECK ("capacity" > 0 AND "reservedCapacity" >= 0 AND "assignedCapacity" >= 0
    AND "reservedCapacity" + "assignedCapacity" <= "capacity");
ALTER TABLE "public"."outbox_events" ADD CONSTRAINT "outbox_attempts_check" CHECK ("attempts" >= 0);

-- One live offer per order and one successful payment per order. Historical rows remain.
CREATE UNIQUE INDEX "dispatch_offers_one_pending_per_order" ON "public"."dispatch_offers" ("orderId") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "payments_one_success_per_order" ON "public"."payments" ("orderId") WHERE "status" = 'SUCCEEDED';
CREATE INDEX "outbox_events_unpublished_idx" ON "public"."outbox_events" ("createdAt") WHERE "publishedAt" IS NULL;

-- Counters are maintained by offer/assignment triggers, not application updates.
CREATE FUNCTION "public"."protect_rider_capacity_counters"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."reservedCapacity" <> 0 OR NEW."assignedCapacity" <> 0 THEN
      RAISE EXCEPTION 'New rider capacity counters must be zero' USING ERRCODE = '23514';
    END IF;
  ELSIF pg_trigger_depth() = 1 AND
    (NEW."reservedCapacity" IS DISTINCT FROM OLD."reservedCapacity" OR
     NEW."assignedCapacity" IS DISTINCT FROM OLD."assignedCapacity") THEN
    RAISE EXCEPTION 'Rider capacity counters are maintained by triggers' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "riders_protect_capacity_counters"
  BEFORE INSERT OR UPDATE ON "public"."riders"
  FOR EACH ROW EXECUTE FUNCTION "public"."protect_rider_capacity_counters"();

CREATE FUNCTION "public"."validate_dispatch_offer"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."expiresAt" <= clock_timestamp() THEN
      RAISE EXCEPTION 'Offer must start pending with a future expiration' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."orderId" IS DISTINCT FROM OLD."orderId"
      OR NEW."riderId" IS DISTINCT FROM OLD."riderId" OR NEW."attempt" IS DISTINCT FROM OLD."attempt"
      OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" THEN
      RAISE EXCEPTION 'Offer identity and expiration are immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" <> 'PENDING' AND NEW."status" <> OLD."status" THEN
      RAISE EXCEPTION 'A closed offer cannot change status' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" = 'PENDING' AND NEW."status" = 'ACCEPTED'
      AND clock_timestamp() >= OLD."expiresAt" THEN
      RAISE EXCEPTION 'Expired offer cannot be accepted' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "dispatch_offers_validate"
  BEFORE INSERT OR UPDATE ON "public"."dispatch_offers"
  FOR EACH ROW EXECUTE FUNCTION "public"."validate_dispatch_offer"();

CREATE FUNCTION "public"."adjust_reserved_capacity"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta integer := 0;
  target_rider uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    target_rider := NEW."riderId";
    IF NEW."status" = 'PENDING' THEN delta := 1; END IF;
  ELSIF TG_OP = 'DELETE' THEN
    target_rider := OLD."riderId";
    IF OLD."status" = 'PENDING' THEN delta := -1; END IF;
  ELSE
    target_rider := NEW."riderId";
    IF OLD."status" = 'PENDING' AND NEW."status" <> 'PENDING' THEN delta := -1; END IF;
  END IF;
  IF delta <> 0 THEN
    UPDATE "public"."riders" SET "reservedCapacity" = "reservedCapacity" + delta
      WHERE "id" = target_rider;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "dispatch_offers_adjust_reserved_capacity"
  AFTER INSERT OR UPDATE OR DELETE ON "public"."dispatch_offers"
  FOR EACH ROW EXECUTE FUNCTION "public"."adjust_reserved_capacity"();

CREATE FUNCTION "public"."validate_assignment"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."releasedAt" IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM "public"."dispatch_offers" o JOIN "public"."orders" ord ON ord."id" = o."orderId"
      WHERE o."id" = NEW."offerId" AND o."orderId" = NEW."orderId"
        AND o."riderId" = NEW."riderId" AND o."status" = 'ACCEPTED' AND ord."status" = 'READY'
    ) THEN
      RAISE EXCEPTION 'Assignment requires an accepted matching offer for a READY order' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."orderId" IS DISTINCT FROM OLD."orderId"
      OR NEW."riderId" IS DISTINCT FROM OLD."riderId" OR NEW."offerId" IS DISTINCT FROM OLD."offerId"
      OR NEW."assignedAt" IS DISTINCT FROM OLD."assignedAt" THEN
      RAISE EXCEPTION 'Assignment identity is immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD."releasedAt" IS NOT NULL AND NEW."releasedAt" IS DISTINCT FROM OLD."releasedAt" THEN
      RAISE EXCEPTION 'A released assignment cannot be reopened or changed' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "assignments_validate"
  BEFORE INSERT OR UPDATE ON "public"."assignments"
  FOR EACH ROW EXECUTE FUNCTION "public"."validate_assignment"();

CREATE FUNCTION "public"."adjust_assigned_capacity"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delta integer := 0;
  target_rider uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    target_rider := NEW."riderId";
    IF NEW."releasedAt" IS NULL THEN delta := 1; END IF;
  ELSIF TG_OP = 'DELETE' THEN
    target_rider := OLD."riderId";
    IF OLD."releasedAt" IS NULL THEN delta := -1; END IF;
  ELSE
    target_rider := NEW."riderId";
    IF OLD."releasedAt" IS NULL AND NEW."releasedAt" IS NOT NULL THEN delta := -1; END IF;
  END IF;
  IF delta <> 0 THEN
    UPDATE "public"."riders" SET "assignedCapacity" = "assignedCapacity" + delta
      WHERE "id" = target_rider;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "assignments_adjust_assigned_capacity"
  AFTER INSERT OR UPDATE OR DELETE ON "public"."assignments"
  FOR EACH ROW EXECUTE FUNCTION "public"."adjust_assigned_capacity"();
