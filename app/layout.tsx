import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Our Earth",
  description: "A 3D r/place on a globe. Place one cube every 30 seconds in a virtual world.",
};

/** Root HTML shell for every page. */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
