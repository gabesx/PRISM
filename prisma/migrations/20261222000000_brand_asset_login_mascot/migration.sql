-- Allow a fifth branding image: the login-page mascot. Only the kind CHECK changes; existing rows are untouched.
ALTER TABLE "brand_assets" DROP CONSTRAINT "brand_assets_kind_check";
ALTER TABLE "brand_assets" ADD CONSTRAINT "brand_assets_kind_check" CHECK ("kind" IN ('logo_light', 'logo_dark', 'favicon', 'login_background', 'login_mascot'));
