import { Suspense } from "react";
import { notFound } from "next/navigation";
import { specimenAvailable } from "@/lib/design-system/specimen.mts";
import Specimen from "./specimen";
import { readPercent, readSide, readTheme, readUnit } from "./specimen-data.mts";

type SearchValue = string | string[] | undefined;
type SpecimenSearch = {
  theme?: SearchValue;
  trade?: SearchValue;
  pct?: SearchValue;
  unit?: SearchValue;
  focus?: SearchValue;
};

function first(value: SearchValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function DesignSystemPage({ searchParams }: { searchParams: Promise<SpecimenSearch> }) {
  if (!specimenAvailable()) notFound();

  return (
    <Suspense fallback={<div className="ds-specimen" aria-busy="true" />}>
      <SpecimenRoute searchParams={searchParams} />
    </Suspense>
  );
}

async function SpecimenRoute({ searchParams }: { searchParams: Promise<SpecimenSearch> }) {
  const params = await searchParams;
  return (
    <Specimen
      initialTheme={readTheme(first(params.theme))}
      initialSide={readSide(first(params.trade))}
      initialPercent={readPercent(first(params.pct))}
      initialUnit={readUnit(first(params.unit))}
      focusTarget={first(params.focus) ?? null}
    />
  );
}
