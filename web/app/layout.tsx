import type { Metadata } from "next";
import "./globals.css";
import Providers from "./providers";
import Shell from "@/components/Shell";

export const metadata: Metadata = {
  title: "Nexus · IdeaLoop AI",
  description: "AI-powered innovation management: evaluate, refine, review, approve, execute and measure.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
