import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "context-world", description: "A shared file tree for people and AI agents" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
