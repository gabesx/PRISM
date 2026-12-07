-- The login mascot may be a sprite sheet, and its upload limit is an administrator setting (1-16 MB, default 5 MB).
-- Relax the table's size backstop for that one kind; every other image keeps the 1 MB ceiling. Only the CHECK changes:
-- existing rows (all <= 1 MB) satisfy the new one, and no data is touched. The application enforces the actual per-image limit.
ALTER TABLE "brand_assets" DROP CONSTRAINT "brand_assets_size_check";
ALTER TABLE "brand_assets" ADD CONSTRAINT "brand_assets_size_check" CHECK (
  "byte_size" BETWEEN 1 AND (CASE WHEN "kind" = 'login_mascot' THEN 16777216 ELSE 1048576 END)
  AND octet_length("data") = "byte_size"
);
