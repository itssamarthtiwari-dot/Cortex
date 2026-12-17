import type { Metadata } from "next";
import "./globals.css";
import "./cortex-motion.css";
import "./cortex-portfolio-theme.css";
import "./cortex-principles.css";

export const metadata: Metadata = {
  title: "Cortex — AI-powered WhatsApp conversations",
  description: "Build an AI assistant for WhatsApp Business. Ground replies in your knowledge, manage conversations and step in whenever you need to.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
