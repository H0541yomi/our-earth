import type { Metadata, Viewport } from "next";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Our Earth",
  description: "A 3D r/place on a globe. Earn credits and place cubes in a shared virtual world.",
};

/** Fits phones edge to edge (safe-area insets apply) and stops pinch zoom, which would fight the touch controls. */
export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1, userScalable: false, viewportFit: "cover" };

/** Root HTML shell for every page; also mounts Vercel Web Analytics (page views, a no-op outside Vercel). */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
