import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/geist";
import "@fontsource-variable/inter";
import "@/components/arc/foundation.css";
import "./globals.css";
import { SidebarRail } from "@/components/arc/blocks/sidebar-rail/sidebar-rail";

export const metadata: Metadata = {
  title: { default: "CodeRuler dashboard", template: "%s · CodeRuler" },
  description: "Inspect CodeRuler rule performance and violations across imported repository reports.",
};

const appearanceScript = `(() => {
  let preference = 'system';
  try {
    const stored = window.localStorage.getItem('coderuler-dashboard-theme');
    if (stored === 'light' || stored === 'dark') preference = stored;
  } catch {}
  const theme = preference === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : preference;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light" data-accent="neutral" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: appearanceScript }} /></head>
      <body>
        <a className="skip-link" href="#main-content">Skip to content</a>
        <SidebarRail>{children}</SidebarRail>
      </body>
    </html>
  );
}
