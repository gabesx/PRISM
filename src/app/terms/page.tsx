import Link from "next/link";
import { ACTIVITY_NOTICE } from "@/lib/activity/notice";

export default function TermsPage() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 px-4 py-8">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-2xl shadow-lg p-8">
          <h1 className="text-2xl font-semibold text-slate-900">Terms &amp; Conditions</h1>
          <h2 className="mt-6 text-sm font-semibold text-slate-900">Activity tracking</h2>
          <div className="mt-2 space-y-3 text-sm text-slate-600">
            {ACTIVITY_NOTICE.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
          <Link href="/login" className="mt-6 inline-block text-sm font-medium text-emerald-700 hover:text-emerald-800">
            Back to sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
