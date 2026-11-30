export type SpecimenTheme = "light" | "dark";
export type SpecimenSide = "buy" | "sell";
export type Percent = "25" | "50" | "75" | "max";
export type TicketUnit = "usd" | "units";

export const percents: readonly Percent[] = ["25", "50", "75", "max"];

export function readTheme(value: string | undefined): SpecimenTheme {
  return value === "dark" ? "dark" : "light";
}

export function readSide(value: string | undefined): SpecimenSide {
  return value === "sell" ? "sell" : "buy";
}

export function readPercent(value: string | undefined): Percent {
  return percents.find((percent) => percent === value) ?? "25";
}

export function readUnit(value: string | undefined): TicketUnit {
  return value === "units" ? "units" : "usd";
}
