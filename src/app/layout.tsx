import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Both schemes are supported (dark is the `dark` class, see globals.css): tells the browser before any CSS has loaded, so native controls and the canvas match.
export const viewport: Viewport = { colorScheme: "light dark" };

export const metadata: Metadata = {
  // One title per page: a page sets its own, and the template appends the product name (WCAG 2.4.2).
  title: { default: "PRISM", template: "%s · PRISM" },
  description: "Pull Request Integration & Review Management",
  icons: { icon: "/default-favicon.ico" },
};

// Runs before the first paint (see Next's "preventing flash before hydration"): the saved theme (otherwise the system preference) and the saved sidebar width/collapse.
const THEME_SCRIPT = `try{var s=JSON.parse(localStorage.getItem("prism-sidebar")||"{}");if(typeof s.w==="number")document.documentElement.style.setProperty("--sb-w",Math.min(420,Math.max(200,s.w))+"px");if(s.c===true)document.documentElement.dataset.sb="collapsed"}catch(e){}try{var t=localStorage.getItem("prism-theme");if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.classList.toggle("dark",t==="dark")}catch(e){}`;

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // src/proxy.ts issues a nonce per request (SEC-01); the inline script below must carry it to run under the script policy.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        {/* Browsers hide the nonce attribute from the DOM after parsing, so React sees a mismatch on hydration: expected. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        {children}
      </body>
    </html>
  );
}
