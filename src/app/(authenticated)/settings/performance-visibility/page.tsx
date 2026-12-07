import { redirect } from "next/navigation";

export default function PerformanceVisibilityPage() {
  redirect("/settings/users?tab=visibility");
}
