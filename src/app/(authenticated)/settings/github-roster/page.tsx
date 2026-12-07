import { redirect } from "next/navigation";

export default function GithubRosterPage() {
  redirect("/settings/squad?tab=github");
}
