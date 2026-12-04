import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk, JetBrains_Mono, Space_Mono, Syncopate } from "next/font/google";
import { content } from "@/lib/content";
import "./globals.css";

// Syncopate: wide, futuristic Y2K display face, filled with chrome in CSS.
const display = Syncopate({ subsets: ["latin"], weight: ["400", "700"], variable: "--f-display", display: "swap" });
// Space Mono for labels, chips and buttons: the monospace voice of the Y2K pack's presentation.
const label = Space_Mono({ subsets: ["latin"], weight: ["400", "700"], variable: "--f-label", display: "swap" });
const body = Hanken_Grotesk({ subsets: ["latin"], weight: ["400", "500", "700"], variable: "--f-body", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "700"], variable: "--f-mono", display: "swap" });

export const metadata: Metadata = {
  title: content.meta.title,
  description: content.meta.description,
};

export const viewport: Viewport = { themeColor: "#121212", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${label.variable} ${body.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
