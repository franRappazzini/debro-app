import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requireIdentity } from "@/lib/auth/server";
import { readCanaryConfiguration } from "@/lib/transactions/mainnet-canary.mts";
import SigningHarness from "@/app/broker/signing-harness";
import AuthStatus from "@/app/auth/status";

export default function SigningHarnessPage() {
  return <Suspense fallback={<AuthStatus />}><Harness /></Suspense>;
}

async function Harness() {
  if (!readCanaryConfiguration(process.env)?.capabilities.harness) notFound();
  const identity = await requireIdentity("/signing-harness");
  return <SigningHarness userId={identity.userId} />;
}
