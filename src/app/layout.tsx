import type { Metadata } from "next";
import { AuthGate } from "@/components/auth-gate";
import "./globals.css";
import "./cortex-motion.css";
import "./cortex-portfolio-theme.css";
import "./cortex-principles.css";

export const metadata: Metadata = {
  title: "Cortex — Your AI, on every conversation",
  description: "Build and manage an AI agent that responds to your WhatsApp Business conversations.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><AuthGate>{children}</AuthGate></body></html>;
}
