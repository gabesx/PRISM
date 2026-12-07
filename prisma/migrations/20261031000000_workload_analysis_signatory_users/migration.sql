-- Sign-off authorization moves from "the typed name resembles the viewer's name"
-- to "the box is linked to the viewer's user id". Existing rows stay unlinked
-- (NULL): only an admin can tick them until an admin saves the form, which links
-- every named signatory that resolves to exactly one active user.
-- AlterTable
ALTER TABLE "workload_analysis_profiles" ADD COLUMN     "approver_user_id" INTEGER,
ADD COLUMN     "creator_user_id" INTEGER,
ADD COLUMN     "verifier_user_id" INTEGER;
