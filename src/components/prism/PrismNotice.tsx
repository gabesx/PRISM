/** A notice in the PRISM shell. */
export function PrismNotice({ title, body }: { title: string; body: string }) {
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center">
      <div className="bg-white rounded-xl shadow-sm p-8">
        <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
        <p className="text-sm text-slate-500 mt-2">{body}</p>
      </div>
    </div>
  );
}
