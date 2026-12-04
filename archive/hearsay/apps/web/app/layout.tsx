import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk, JetBrains_Mono, Pixelify_Sans, Unbounded } from "next/font/google";
import "./globals.css";

const display = Unbounded({ subsets: ["latin"], weight: ["500", "700", "900"], variable: "--f-display", display: "swap" });
const pixel = Pixelify_Sans({ subsets: ["latin"], weight: ["500", "700"], variable: "--f-pixel", display: "swap" });
const body = Hanken_Grotesk({ subsets: ["latin"], weight: ["400", "500", "700"], variable: "--f-body", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "700"], variable: "--f-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Hearsay: your AI agent hears everything, obeys only you",
  description:
    "An AI agent that manages your crypto on Hedera. It reads what other agents and people say, but takes orders only from you. Rules on your ENS name, every decision on Hedera, a brake anyone can hit.",
};

export const viewport: Viewport = { themeColor: "#eceaf3", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${pixel.variable} ${body.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
