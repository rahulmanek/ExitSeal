import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ExitSeal — Zero-Trust Employee Offboarding Automation",
  description:
    "Enterprise employee exit orchestration, OAuth/Shadow SaaS revocation, MDM custody, legal holds, and tamper-evident compliance audits.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#090d16] text-slate-100 antialiased selection:bg-emerald-500/30">
        {children}
      </body>
    </html>
  );
}
