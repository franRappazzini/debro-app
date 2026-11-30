import type { Metadata } from "next";
import "@/app/design-system/specimen.css";

export const metadata: Metadata = {
  title: "DeBro Design System | Local specimen",
  description: "Development-only interactive specimen for the DeBro design system.",
  robots: { index: false, follow: false },
};

export default function DesignSystemLayout({ children }: { children: React.ReactNode }) {
  return children;
}
