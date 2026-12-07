import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { getShellBranding } from "@/lib/branding/shell";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Built-in naming unless an admin has saved branding (Settings → Branding & Appearance): then the saved application
// name titles the tabs; the favicon is the saved one, else the built-in default.
export async function generateMetadata(): Promise<Metadata> {
  const brand = await getShellBranding();
  return {
    title: brand.name ?? "Apollo - Performance Dashboard",
    description: brand.name ? `${brand.name}` : "Apollo - Performance dashboard",
    // Always exactly one icon link: the saved favicon, or the built-in one (public/default-favicon.ico). The built-in icon
    // is deliberately not app/favicon.ico: that file convention adds its own link beside this one, leaving which icon wins
    // up to each browser's tie-break.
    icons: { icon: brand.faviconUrl ?? "/default-favicon.ico" },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {children}
      </body>
    </html>
  );
}
