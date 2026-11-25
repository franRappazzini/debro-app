import AuthProvider from "@/app/auth/provider";

export default function ApplicationLayout({ children }: { children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
