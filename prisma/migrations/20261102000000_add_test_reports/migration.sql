-- CreateTable
CREATE TABLE "test_reports" (
    "id" SERIAL NOT NULL,
    "release" VARCHAR(120) NOT NULL,
    "source_url" VARCHAR(500),
    "in_scope" JSONB NOT NULL DEFAULT '[]',
    "out_of_scope" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "test_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "test_reports_release_key" ON "test_reports"("release");
