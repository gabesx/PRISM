-- Self-registration requests (approval mode). Additive: one new table, no existing row or column is touched.
CREATE TABLE "registration_requests" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "hosted_domain" VARCHAR(255) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "requested_at" TIMESTAMP(3) NOT NULL,
    "decided_by_id" INTEGER,
    "decided_at" TIMESTAMP(3),
    "assigned_role" VARCHAR(64),
    "reject_reason" VARCHAR(500),

    CONSTRAINT "registration_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "registration_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'rejected'))
);

CREATE UNIQUE INDEX "registration_requests_user_id_key" ON "registration_requests"("user_id");
CREATE INDEX "registration_requests_status_requested_at_idx" ON "registration_requests"("status", "requested_at");

ALTER TABLE "registration_requests" ADD CONSTRAINT "registration_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "registration_requests" ADD CONSTRAINT "registration_requests_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
