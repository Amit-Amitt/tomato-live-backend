ALTER TABLE "orders" ADD COLUMN "dispatchRound" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "orders" ADD COLUMN "dispatchNextAttemptAt" TIMESTAMP(3);
ALTER TABLE "dispatch_offers" ADD COLUMN "round" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "orders" ADD CONSTRAINT "orders_dispatch_round_check" CHECK ("dispatchRound" > 0);
ALTER TABLE "dispatch_offers" ADD CONSTRAINT "dispatch_offers_round_check" CHECK ("round" > 0);
CREATE INDEX "orders_status_dispatchNextAttemptAt_createdAt_idx" ON "orders"("status", "dispatchNextAttemptAt", "createdAt");
CREATE INDEX "dispatch_offers_orderId_round_riderId_idx" ON "dispatch_offers"("orderId", "round", "riderId");
