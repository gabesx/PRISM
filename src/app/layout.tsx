import type { Metadata } from "next";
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

export const metadata: Metadata = {
  title: "PRISM",
  description: "Pull Request Integration & Review Management",
  icons: { icon: "/default-favicon.ico" },
};

// Runs before the first paint (see Next's "preventing flash before hydration"): the saved theme (otherwise the system preference) and the saved sidebar width/collapse.
const THEME_SCRIPT = `try{var s=JSON.parse(localStorage.getItem("prism-sidebar")||"{}");if(typeof s.w==="number")document.documentElement.style.setProperty("--sb-w",Math.min(420,Math.max(200,s.w))+"px");if(s.c===true)document.documentElement.dataset.sb="collapsed"}catch(e){}try{var t=localStorage.getItem("prism-theme");if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.classList.toggle("dark",t==="dark")}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        {children}
      </body>
    </html>
  );
}
