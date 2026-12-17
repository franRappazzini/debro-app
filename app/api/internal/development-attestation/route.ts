import "server-only";
import { createDevelopmentAttestationHandler, inactiveAttestation } from "@/lib/runtime/development-attestation-request.mts";

export const runtime = "nodejs";
export const maxDuration = 40;

export const POST = createDevelopmentAttestationHandler({ environment: () => process.env });
export const GET = inactiveAttestation;
export const HEAD = inactiveAttestation;
export const OPTIONS = inactiveAttestation;
export const PUT = inactiveAttestation;
export const PATCH = inactiveAttestation;
export const DELETE = inactiveAttestation;
