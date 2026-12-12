import { getAddressDecoder, type createSolanaRpc } from "@solana/kit";
import { LOOKUP_TABLE_PROGRAM, type LookupTableSnapshot, type decodeV0Transaction } from "./wire.mts";

const metadataBytes = 56;
const maxAddresses = 256;
const activeDeactivationSlot = BigInt("18446744073709551615");

export function readLookupTable(value: unknown, slot: bigint): LookupTableSnapshot {
  if (!value || typeof value !== "object" || !("owner" in value) || value.owner !== LOOKUP_TABLE_PROGRAM ||
      !("executable" in value) || value.executable !== false || !("data" in value) ||
      !Array.isArray(value.data) || value.data.length !== 2 || value.data[1] !== "base64" ||
      typeof value.data[0] !== "string" || value.data[0].length > 11_000) throw new Error("invalid-lookup-account");
  const encoded = value.data[0];
  const binary = atob(encoded);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  const count = (bytes.length - metadataBytes) / 32;
  if (btoa(binary) !== encoded || !Number.isInteger(count) || count < 0 || count > maxAddresses) {
    throw new Error("invalid-lookup-data");
  }
  const metadata = new DataView(bytes.buffer, 0, metadataBytes);
  const extendedAt = metadata.getBigUint64(12, true);
  const startIndex = metadata.getUint8(20);
  const hasAuthority = metadata.getUint8(21);
  // The program zeroes padding before serializing its bincode state.
  if (metadata.getUint32(0, true) !== 1 || hasAuthority > 1 || extendedAt > slot || startIndex > count ||
      bytes.subarray(hasAuthority ? 54 : 22, metadataBytes).some(Boolean)) throw new Error("invalid-lookup-meta");
  // Reject deactivating tables as well as deactivated tables. This narrower
  // diagnostic policy never treats a SlotHashes grace period as firm validity.
  if (metadata.getBigUint64(4, true) !== activeDeactivationSlot) throw new Error("deactivating-lookup-table");
  const decoder = getAddressDecoder();
  const addresses = Array.from({ length: count }, (_, index) => decoder.decode(bytes, metadataBytes + index * 32));
  return { owner: LOOKUP_TABLE_PROGRAM, active: true, activeAddressCount: slot === extendedAt ? startIndex : count, addresses };
}

export async function readReferencedLookupTables(
  rpc: Pick<ReturnType<typeof createSolanaRpc>, "getMultipleAccounts">,
  decoded: ReturnType<typeof decodeV0Transaction>,
  abortSignal: AbortSignal,
  returned?: ReturnType<typeof decodeV0Transaction>,
) {
  function references(packet: typeof decoded) {
    const keys = (packet.message.addressTableLookups ?? []).map(lookup => lookup.lookupTableAddress);
    if (keys.length > 32 || new Set(keys).size !== keys.length) throw new Error("invalid-lookup-references");
    return keys;
  }
  // Resolve a recompiled wallet packet and its approved original at one slot.
  const keys = [...new Set([...references(decoded), ...(returned ? references(returned) : [])])];
  const tables = new Map<string, LookupTableSnapshot>();
  if (!keys.length) return { tables, slot: undefined };
  const response = await rpc.getMultipleAccounts(keys, { commitment: "confirmed", encoding: "base64" }).send({ abortSignal });
  if (response.value.length !== keys.length) throw new Error("incomplete-lookup-tables");
  keys.forEach((key, index) => tables.set(key, readLookupTable(response.value[index], response.context.slot)));
  return { tables, slot: response.context.slot };
}
