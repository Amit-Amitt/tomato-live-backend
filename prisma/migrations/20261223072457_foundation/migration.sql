-- CreateTable
CREATE TABLE "public"."service_metadata" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_metadata_pkey" PRIMARY KEY ("key")
);
