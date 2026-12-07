-- Auth foundation (phase 1). Additive except one relaxation: users.password_hash may now be NULL.
--
-- ROLLBACK FLOOR: no row is NULL after this migration and nothing in phase 1 creates one. Once a later phase
-- creates an SSO-only or pending user (NULL hash), the application build must be this phase's or newer —
-- the previous build calls bcrypt.compare(..., null) and fails for that user. See docs/auth-foundation.md.

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;
ALTER TABLE "users" ADD COLUMN "status" VARCHAR(16) NOT NULL DEFAULT 'active';
ALTER TABLE "users" ADD CONSTRAINT "users_status_check" CHECK ("status" IN ('active', 'pending', 'rejected'));

-- AlterTable: one audit trail. Existing rows keep category 'general' and are never rewritten.
ALTER TABLE "audit_logs" ADD COLUMN "category" VARCHAR(24) NOT NULL DEFAULT 'general',
ADD COLUMN "resource_type" VARCHAR(40),
ADD COLUMN "resource_id" VARCHAR(64),
ADD COLUMN "before_state" TEXT,
ADD COLUMN "after_state" TEXT;

-- CreateIndex
CREATE INDEX "audit_logs_category_created_at_idx" ON "audit_logs"("category", "created_at");

-- CreateTable
CREATE TABLE "legal_documents" (
    "id" SERIAL NOT NULL,
    "type" VARCHAR(24) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "legal_documents_type_check" CHECK ("type" IN ('terms', 'privacy'))
);

-- CreateTable
CREATE TABLE "legal_document_versions" (
    "id" SERIAL NOT NULL,
    "document_id" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'draft',
    "title" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "effective_at" TIMESTAMP(3),
    "published_at" TIMESTAMP(3),
    "published_by" INTEGER,
    "content_sha256" CHAR(64),
    "withdrawn_at" TIMESTAMP(3),
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_document_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "legal_document_versions_status_check" CHECK ("status" IN ('draft', 'published', 'withdrawn')),
    CONSTRAINT "legal_document_versions_version_check" CHECK ("version" >= 1),
    CONSTRAINT "legal_document_versions_published_complete_check" CHECK (
        "status" = 'draft'
        OR ("effective_at" IS NOT NULL AND "published_at" IS NOT NULL AND "published_by" IS NOT NULL AND "content_sha256" IS NOT NULL)
    ),
    CONSTRAINT "legal_document_versions_withdrawn_check" CHECK (("status" = 'withdrawn') = ("withdrawn_at" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "policy_acknowledgments" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "version_id" INTEGER NOT NULL,
    "kind" VARCHAR(80) NOT NULL,
    "source" VARCHAR(24) NOT NULL,
    "acknowledged_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_acknowledgments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_assets" (
    "kind" VARCHAR(24) NOT NULL,
    "mime" VARCHAR(24) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "data" BYTEA NOT NULL,
    "updated_by" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brand_assets_pkey" PRIMARY KEY ("kind"),
    CONSTRAINT "brand_assets_kind_check" CHECK ("kind" IN ('logo_light', 'logo_dark', 'favicon', 'login_background')),
    CONSTRAINT "brand_assets_mime_check" CHECK ("mime" IN ('image/png', 'image/jpeg', 'image/webp', 'image/x-icon')),
    CONSTRAINT "brand_assets_dimensions_check" CHECK ("width" BETWEEN 1 AND 4096 AND "height" BETWEEN 1 AND 4096),
    CONSTRAINT "brand_assets_size_check" CHECK ("byte_size" BETWEEN 1 AND 1048576 AND octet_length("data") = "byte_size")
);

-- CreateIndex
CREATE UNIQUE INDEX "legal_documents_type_key" ON "legal_documents"("type");

-- CreateIndex
CREATE INDEX "legal_document_versions_document_id_status_effective_at_idx" ON "legal_document_versions"("document_id", "status", "effective_at");

-- CreateIndex
CREATE UNIQUE INDEX "legal_document_versions_document_id_version_key" ON "legal_document_versions"("document_id", "version");

-- CreateIndex
CREATE INDEX "policy_acknowledgments_version_id_idx" ON "policy_acknowledgments"("version_id");

-- CreateIndex
CREATE UNIQUE INDEX "policy_acknowledgments_user_id_version_id_kind_key" ON "policy_acknowledgments"("user_id", "version_id", "kind");

-- AddForeignKey
ALTER TABLE "legal_document_versions" ADD CONSTRAINT "legal_document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_acknowledgments" ADD CONSTRAINT "policy_acknowledgments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_acknowledgments" ADD CONSTRAINT "policy_acknowledgments_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "legal_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------
-- Legal version lifecycle, enforced in the database so no code path (including a future bug or a manual
-- UPDATE) can silently alter what users agreed to.
--
--   insert        only as 'draft'
--   draft  -> draft      title/body/effective_at may change; document_id and version may not
--   draft  -> published  the only way in. The trigger stamps published_at (the clock is the database's),
--                        computes content_sha256 from title+body, requires effective_at (a FUTURE date is
--                        allowed; a past one is not, beyond 1 minute of clock slack, so a version cannot be
--                        back-dated) and requires it to be later than every other live version's effective_at,
--                        so "which version is in force" never becomes ambiguous.
--   published -> withdrawn   only while effective_at is still in the future, with every content column
--                        unchanged. A version that has taken effect can never be withdrawn or edited;
--                        it is superseded by a newer version.
--   anything else, and any DELETE of a non-draft  -> error
-- ---------------------------------------------------------------------------------------------------------
CREATE FUNCTION legal_version_guard() RETURNS trigger AS $$
DECLARE
    utc_now TIMESTAMP := (now() AT TIME ZONE 'UTC');
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'draft' THEN
            RAISE EXCEPTION 'legal versions are created as drafts and published via update' USING ERRCODE = '23514';
        END IF;
        NEW.published_at := NULL;
        NEW.published_by := NULL;
        NEW.content_sha256 := NULL;
        NEW.withdrawn_at := NULL;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF OLD.status <> 'draft' THEN
            RAISE EXCEPTION 'a published or withdrawn legal version cannot be removed' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
    END IF;

    -- UPDATE
    IF OLD.status = 'withdrawn' THEN
        RAISE EXCEPTION 'a withdrawn legal version is final' USING ERRCODE = '23514';
    END IF;

    IF OLD.status = 'published' THEN
        IF NEW.status = 'withdrawn'
           AND OLD.effective_at > utc_now
           AND NEW.id = OLD.id AND NEW.document_id = OLD.document_id AND NEW.version = OLD.version
           AND NEW.title = OLD.title AND NEW.body = OLD.body
           AND NEW.effective_at IS NOT DISTINCT FROM OLD.effective_at
           AND NEW.published_at IS NOT DISTINCT FROM OLD.published_at
           AND NEW.published_by IS NOT DISTINCT FROM OLD.published_by
           AND NEW.content_sha256 IS NOT DISTINCT FROM OLD.content_sha256
           AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by
           AND NEW.created_at = OLD.created_at THEN
            NEW.withdrawn_at := utc_now;
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'a published legal version is immutable (publish a new version instead)' USING ERRCODE = '23514';
    END IF;

    -- OLD.status = 'draft'
    IF NEW.id <> OLD.id OR NEW.document_id <> OLD.document_id OR NEW.version <> OLD.version THEN
        RAISE EXCEPTION 'a draft cannot change its document or version number' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'withdrawn' THEN
        RAISE EXCEPTION 'only a published version can be withdrawn' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'published' THEN
        NEW.published_at := utc_now;
        IF NEW.effective_at IS NULL OR NEW.effective_at < utc_now - interval '1 minute' THEN
            RAISE EXCEPTION 'effective_at is required and cannot be in the past' USING ERRCODE = '23514';
        END IF;
        IF NEW.published_by IS NULL THEN
            RAISE EXCEPTION 'published_by is required to publish' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
            SELECT 1 FROM legal_document_versions v
            WHERE v.document_id = NEW.document_id AND v.id <> NEW.id
              AND v.status = 'published' AND v.effective_at >= NEW.effective_at
        ) THEN
            RAISE EXCEPTION 'effective_at must be later than every other published version of this document' USING ERRCODE = '23514';
        END IF;
        NEW.content_sha256 := encode(sha256(convert_to(NEW.title || E'\n' || NEW.body, 'UTF8')), 'hex');
    ELSE
        -- still a draft: nothing the application sends may pre-fill publication fields
        NEW.published_at := NULL;
        NEW.published_by := NULL;
        NEW.content_sha256 := NULL;
        NEW.withdrawn_at := NULL;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER legal_version_guard
    BEFORE INSERT OR UPDATE OR DELETE ON "legal_document_versions"
    FOR EACH ROW EXECUTE FUNCTION legal_version_guard();

-- ---------------------------------------------------------------------------------------------------------
-- Acknowledgments are an append-only record: never updated or deleted, and only against a published
-- (not withdrawn) version. A user cannot be hard-deleted while they have any (FK RESTRICT) — accounts here
-- are soft-deleted.
-- ---------------------------------------------------------------------------------------------------------
CREATE FUNCTION policy_acknowledgment_guard() RETURNS trigger AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'policy acknowledgments are append-only' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM legal_document_versions v WHERE v.id = NEW.version_id AND v.status = 'published') THEN
        RAISE EXCEPTION 'a policy can only be acknowledged at a published version' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER policy_acknowledgment_guard
    BEFORE INSERT OR UPDATE OR DELETE ON "policy_acknowledgments"
    FOR EACH ROW EXECUTE FUNCTION policy_acknowledgment_guard();
