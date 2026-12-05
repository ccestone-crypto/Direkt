import type { Metadata } from "next";
import { EB_Garamond } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import "./records.css";

const serif = EB_Garamond({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  style: ["normal", "italic"],
  variable: "--font-serif",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Direkt",
  description: "Log tonight's surplus, see the deduction, and route it to the right place.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={serif.variable}>
      <body>
        <header className="site-header">
          <Link href="/" className="wordmark">Direkt</Link>
          <nav aria-label="Main">
            <Link href="/restaurant" className="nav-link">Log surplus</Link>
            <Link href="/dispatch" className="nav-link">Pickup plan</Link>
            <Link href="/record" className="nav-link">Records</Link>
            <Link href="/cfo" className="nav-link">CFO</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
