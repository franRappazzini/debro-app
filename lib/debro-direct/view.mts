/** Pure display helpers shared by the integration page and its tests. */

export function formatAtomsDisplay(atoms: string, decimals = 6): string {
  if (!/^-?\d+$/u.test(atoms)) return "—";
  const negative = atoms.startsWith("-");
  const digits = negative ? atoms.slice(1) : atoms;
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, padded.length - decimals);
  const fraction = decimals === 0 ? "" : padded.slice(padded.length - decimals).replace(/0+$/u, "");
  return `${negative ? "-" : ""}${whole}${fraction.length > 0 ? `.${fraction}` : ""}`;
}

export function shortenAddress(address: string, head = 4, tail = 4): string {
  return address.length <= head + tail + 1 ? address : `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export function lifecycleLabel(lifecycle: string): string {
  return lifecycle.replaceAll("-", " ");
}
