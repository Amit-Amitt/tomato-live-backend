CREATE UNIQUE INDEX "outbox_one_dispatch_request_per_order"
  ON "public"."outbox_events" ("aggregateId", "eventType")
  WHERE "aggregateType" = 'order' AND "eventType" = 'dispatch_requested';
