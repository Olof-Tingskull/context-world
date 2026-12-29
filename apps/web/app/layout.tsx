import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "context-world",
  description: "A shared file tree for people and AI agents",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icons/icon.svg", apple: "/icons/icon-180.png" },
  appleWebApp: { capable: true, title: "Context World" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
