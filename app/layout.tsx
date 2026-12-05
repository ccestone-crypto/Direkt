import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import "./records.css";

const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-archivo",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Direkt",
  description: "Log tonight's surplus, see the deduction, and route it to the right place.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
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
