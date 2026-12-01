import { requireIdentity } from "@/lib/auth/server";
export default async function VerifiedLayout({ children, destination = "/" }: { children: React.ReactNode; destination?: string }) {
  await requireIdentity(destination);
  return children;
}
