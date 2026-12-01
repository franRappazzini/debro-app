import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";
import AllocationBar from "../home/allocation-bar";
import type { AllocationSegment } from "../home/home-view.mts";

export default function AllocationPanel({ segments }: { segments: readonly AllocationSegment[] }) {
  const { t } = getI18n();
  return (
    <Surface as="section" padding="md" className="portfolio-panel portfolio-allocation" aria-labelledby="portfolio-allocation-title">
      <h2 id="portfolio-allocation-title" className="portfolio-panel__title">
        {t("portfolio.allocation.title")}
      </h2>
      <AllocationBar segments={segments} />
    </Surface>
  );
}
