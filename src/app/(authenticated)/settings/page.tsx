import { redirect } from "next/navigation";

/** The GitHub Docs connection now lives on PRISM Integration. */
export default function SettingsPage() {
  redirect("/settings/prism");
}
