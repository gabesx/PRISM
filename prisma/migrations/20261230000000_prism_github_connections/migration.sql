-- CreateTable: per-person GitHub App user authorization for PRISM GitHub Docs. Additive; nothing existing is touched.
CREATE TABLE "prism_github_connections" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "github_user_id" BIGINT NOT NULL,
    "github_login" VARCHAR(100) NOT NULL,
    "access_token_enc" TEXT NOT NULL,
    "refresh_token_enc" TEXT,
    "access_expires_at" TIMESTAMPTZ(3),
    "refresh_expires_at" TIMESTAMPTZ(3),
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "last_ok_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_github_connections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "prism_github_connections_user_id_key" ON "prism_github_connections"("user_id");
CREATE UNIQUE INDEX "prism_github_connections_github_user_id_key" ON "prism_github_connections"("github_user_id");

ALTER TABLE "prism_github_connections" ADD CONSTRAINT "prism_github_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
