import { requireIdentity } from "@/lib/auth/server";
import HomeOverview from "@/app/design-preview/home-overview";

export default async function Home() {
  await requireIdentity("/design-preview");
  return (
    <main id="main-content" tabIndex={-1} className="broker-main">
      <HomeOverview />
    </main>
  );
}
