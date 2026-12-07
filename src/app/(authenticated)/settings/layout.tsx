/** Settings pages sit in a centred column under the header. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-[1100px] px-4 py-6 sm:px-6 sm:py-8">{children}</div>;
}
