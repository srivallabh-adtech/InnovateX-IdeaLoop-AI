import type { Metadata } from "next";
import "./globals.css";
import Providers from "./providers";
import Shell from "@/components/Shell";
import { THEME_SCRIPT } from "@/lib/theme-script";

export const metadata: Metadata = {
  title: "Nexus · IdeaLoop AI",
  description: "AI-powered innovation management: evaluate, refine, review, approve, execute and measure.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        {/* light / dark before the first paint, so the page never flashes the other theme */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Providers>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
