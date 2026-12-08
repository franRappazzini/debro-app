import { createHash } from "node:crypto";
import { PrivyClient, type PrivyClientOptions } from "@privy-io/node";
import { permitsVerifiedIdentity } from "./mainnet-enrollment.mts";

export type Identity = { userId: string; sessionId: string; expiresAt: number };

/** A cache partition derived from verified claims, independent of token rotation. */
export function sessionCacheScope(identity: Identity) {
  return createHash("sha256").update(JSON.stringify([identity.userId, identity.sessionId])).digest("hex");
}

/** A narrow boundary around Privy's official verification, with no app session. */
export function createIdentityVerifier(options: PrivyClientOptions) {
  const sdk = new PrivyClient({ maxRetries: 0, timeout: 10_000, ...options });
  return async (accessToken: string | undefined): Promise<Identity | null> => {
    if (!accessToken || accessToken.length > 16_384) return null;
    try {
      const result = await sdk.utils().auth().verifyAccessToken(accessToken);
      if (!permitsVerifiedIdentity(process.env, result.user_id)) return null;
      return { userId: result.user_id, sessionId: result.session_id, expiresAt: result.expiration };
    } catch {
      // Fail closed. SDK errors can contain tokens/request details: never log them.
      return null;
    }
  };
}
