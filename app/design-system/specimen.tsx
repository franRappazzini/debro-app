"use client";

import { useEffect, useState, type ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import {
  Button,
  BuySellSelector,
  CompactControl,
  CompactControlGroup,
  FinancialText,
  Icon,
  IconButton,
  Input,
  SegmentedControl,
  Skeleton,
  StateMessage,
  Surface,
} from "@/components/ui";
import InvestmentTicket from "./InvestmentTicket";
import OrderStatusTicket from "@/components/ui/InvestmentTicket";
import { percents, type Percent, type SpecimenSide, type SpecimenTheme, type TicketUnit } from "./specimen-data.mts";

type Period = "1D" | "1W" | "1M" | "1Y" | "1H";

const swatches = [
  "--ds-color-bg",
  "--ds-color-surface",
  "--ds-color-surface-secondary",
  "--ds-color-brand",
  "--ds-color-text",
  "--ds-color-text-muted",
  "--ds-color-action-bg",
  "--ds-color-buy-bg",
  "--ds-color-buy-fg",
  "--ds-color-sell-bg",
  "--ds-color-sell-fg",
  "--ds-color-border",
  "--ds-color-border-strong",
  "--ds-color-focus",
  "--ds-color-positive",
  "--ds-color-negative",
  "--ds-color-warning",
  "--ds-color-selected-bg",
  "--ds-color-skeleton",
] as const;

export interface SpecimenProps {
  initialTheme: SpecimenTheme;
  initialSide: SpecimenSide;
  initialPercent: Percent;
  initialUnit: TicketUnit;
  focusTarget: string | null;
}

export default function Specimen({ initialTheme, initialSide, initialPercent, initialUnit, focusTarget }: SpecimenProps) {
  const { t, currency, number } = getI18n();
  const [theme, setTheme] = useState<SpecimenTheme>(initialTheme);
  const [period, setPeriod] = useState<Period>("1M");
  const [side, setSide] = useState<SpecimenSide>(initialSide);
  const [percent, setPercent] = useState<Percent>(initialPercent);
  const [accountName, setAccountName] = useState("");
  const [email, setEmail] = useState("");
  const [filledSearch, setFilledSearch] = useState("");
  const [filledAmount, setFilledAmount] = useState(() => number(1000, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const [loadingDemo, setLoadingDemo] = useState(false);

  useEffect(() => {
    if (!focusTarget) return;
    document.getElementById(focusTarget)?.focus();
  }, [focusTarget]);

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (!hash) return;
    document.getElementById(hash)?.scrollIntoView({ block: "start" });
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.colorScheme;
    root.style.colorScheme = theme === "dark" ? "dark" : "light";
    return () => {
      root.style.colorScheme = previous;
    };
  }, [theme]);

  return (
    <div className="ds-specimen" data-theme={theme}>
      <div className="ds-specimen__inner">
        <header className="ds-specimen__header">
          <div className="ds-specimen__identity">
            <span className="ds-brand-mark" role="img" aria-label={t("brand.name")} />
            <p className="ds-eyebrow">{t("designSystem.eyebrow")}</p>
            <h1 className="ds-h1 ds-specimen__title">{t("designSystem.title")}</h1>
          </div>
          <div className="ds-theme-switch">
            <SegmentedControl<SpecimenTheme>
              label={t("designSystem.theme.label")}
              value={theme}
              onChange={setTheme}
              options={[
                { value: "light", label: t("designSystem.theme.light") },
                { value: "dark", label: t("designSystem.theme.dark") },
              ]}
            />
          </div>
        </header>

        <p className="ds-specimen__notice" role="note">
          {t("designSystem.notice")}
        </p>

        <Section title={t("designSystem.section.colors.title")} description={t("designSystem.section.colors.description")}>
          <div className="ds-grid ds-grid--swatches">
            {swatches.map((token) => (
              <div className="ds-swatch" key={token}>
                <span className="ds-swatch__chip" style={{ background: `var(${token})` }} />
                <span className="ds-swatch__name">{token}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section title={t("designSystem.section.typography.title")} description={t("designSystem.section.typography.description")}>
          <Surface padding="md" className="ds-type-specimen">
            <p className="ds-h1">{t("designSystem.type.heading1")}</p>
            <p className="ds-h2">{t("designSystem.type.heading2")}</p>
            <p className="ds-h3">{t("designSystem.type.heading3")}</p>
            <p className="ds-body">{t("designSystem.type.body")}</p>
            <p className="ds-secondary-text">{t("designSystem.type.secondary")}</p>
            <p className="ds-aux-text">{t("designSystem.type.auxiliary")}</p>
            <p className="ds-table-heading">{t("designSystem.type.tableHeading")}</p>
            <FinancialText variant="headline">{currency(12500)}</FinancialText>
          </Surface>
        </Section>

        <Section title={t("designSystem.section.surfaces.title")} description={t("designSystem.section.surfaces.description")}>
          <div className="ds-grid ds-grid--surfaces">
            <Surface padding="md">
              <h3 className="ds-h3">{t("designSystem.primary")}</h3>
              <p className="ds-secondary-text">{t("designSystem.surfaces.primaryNote")}</p>
            </Surface>
            <Surface variant="secondary" padding="md">
              <h3 className="ds-h3">{t("designSystem.secondary")}</h3>
              <p className="ds-secondary-text">{t("designSystem.surfaces.secondaryNote")}</p>
            </Surface>
            <Surface padding="md" bordered>
              <h3 className="ds-h3">{t("designSystem.surfaces.bordered")}</h3>
              <p className="ds-secondary-text">{t("designSystem.surfaces.borderedNote")}</p>
            </Surface>
          </div>
        </Section>

        <Section id="buttons" title={t("designSystem.section.buttons.title")} description={t("designSystem.section.buttons.description")}>
          <div className="ds-row">
            <Button id="ds-focus-primary">{t("designSystem.primary")}</Button>
            <Button variant="secondary">{t("designSystem.secondary")}</Button>
            <Button variant="ghost">{t("designSystem.ghost")}</Button>
            <Button variant="outline">{t("designSystem.outline")}</Button>
            <Button variant="destructive">{t("designSystem.destructive")}</Button>
          </div>
          <div className="ds-row">
            <Button size="sm">{t("designSystem.small")}</Button>
            <Button size="md">{t("designSystem.medium")}</Button>
            <Button size="lg">{t("designSystem.large")}</Button>
          </div>
          <div className="ds-row">
            <Button leadingIcon="plus">{t("designSystem.withIcons")}</Button>
            <Button variant="outline" trailingIcon="arrow-right">
              {t("designSystem.next")}
            </Button>
            <Button variant="secondary" disabled>
              {t("designSystem.disabled")}
            </Button>
            <Button loading>{t("designSystem.loading")}</Button>
          </div>
          <div className="ds-row">
            <Button variant="ghost" onClick={() => setLoadingDemo((value) => !value)}>
              {t("designSystem.toggleLoading")}
            </Button>
            <Button loading={loadingDemo}>{t("designSystem.submit")}</Button>
          </div>
        </Section>

        <Section title={t("designSystem.section.iconButtons.title")} description={t("designSystem.section.iconButtons.description")}>
          <div className="ds-row">
            <IconButton id="ds-focus-icon" label={t("designSystem.search")} icon="search" />
            <IconButton label={t("designSystem.notifications")} icon="bell" variant="neutral" />
            <IconButton label={t("designSystem.add")} icon="plus" size="lg" variant="neutral" />
            <IconButton label={t("designSystem.close")} icon="close" disabled />
          </div>
        </Section>

        <Section id="inputs" title={t("designSystem.section.inputs.title")} description={t("designSystem.section.inputs.description")}>
          <div className="ds-grid ds-grid--inputs">
            <Input
              id="ds-specimen-name"
              label={t("designSystem.input.label")}
              placeholder={t("designSystem.input.placeholder")}
              value={accountName}
              onChange={(event) => setAccountName(event.target.value)}
              hint={t("designSystem.input.hint")}
              leading={<Icon name="search" />}
            />
            <Input
              id="ds-specimen-email"
              label={t("designSystem.input.errorLabel")}
              type="email"
              placeholder={t("designSystem.input.errorPlaceholder")}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              error={t("designSystem.input.error")}
            />
            <Input
              id="ds-specimen-disabled"
              label={t("designSystem.input.disabledLabel")}
              value={t("designSystem.input.disabledValue")}
              disabled
              readOnly
              hint={t("designSystem.input.disabledHint")}
            />
            <Input
              id="ds-specimen-filled-search"
              variant="filled"
              label={t("designSystem.input.filledLabel")}
              placeholder={t("designSystem.input.filledPlaceholder")}
              value={filledSearch}
              onChange={(event) => setFilledSearch(event.target.value)}
              leading={<Icon name="search" />}
              hint={t("designSystem.input.filledHint")}
            />
            <Input
              id="ds-specimen-filled-amount"
              variant="filled"
              label={t("designSystem.input.filledAmountLabel")}
              inputMode="decimal"
              value={filledAmount}
              onChange={(event) => setFilledAmount(event.target.value)}
              trailing={t("designSystem.ticket.denomination")}
              hint={t("designSystem.input.filledAmountHint")}
            />
          </div>
        </Section>

        <Section id="segmented" title={t("designSystem.section.segmented.title")} description={t("designSystem.section.segmented.description")}>
          <div className="ds-specimen__narrow">
            <SegmentedControl<Period>
              label={t("designSystem.segmented.label")}
              value={period}
              onChange={setPeriod}
              options={[
                { value: "1D", label: t("designSystem.segmented.day") },
                { value: "1W", label: t("designSystem.segmented.week") },
                { value: "1M", label: t("designSystem.segmented.month") },
                { value: "1Y", label: t("designSystem.segmented.year") },
                { value: "1H", label: t("designSystem.segmented.disabled"), disabled: true },
              ]}
            />
          </div>
        </Section>

        <Section id="buy-sell" title={t("designSystem.section.buySell.title")} description={t("designSystem.section.buySell.description")}>
          <div className="ds-specimen__narrow">
            <BuySellSelector
              value={side}
              onChange={setSide}
              buyLabel={t("designSystem.buy")}
              sellLabel={t("designSystem.sell")}
              label={t("designSystem.buySell.label")}
            />
          </div>
        </Section>

        <Section id="compact" title={t("designSystem.section.compact.title")} description={t("designSystem.section.compact.description")}>
          <div className="ds-grid ds-grid--compact">
            <div>
              <p className="ds-aux-text">{t("designSystem.compact.layoutCompact")}</p>
              <CompactControlGroup label={t("designSystem.compact.compactLabel")} layout="compact">
                {percents.map((value) => (
                  <CompactControl key={value} selected={percent === value} onClick={() => setPercent(value)}>
                    {value === "max" ? t("designSystem.percent.max") : `${value}%`}
                  </CompactControl>
                ))}
              </CompactControlGroup>
            </div>
            <div>
              <p className="ds-aux-text">{t("designSystem.compact.layoutFullWidth")}</p>
              <CompactControlGroup label={t("designSystem.compact.fullWidthLabel")} layout="fullWidth">
                {percents.map((value) => (
                  <CompactControl key={value} selected={percent === value} onClick={() => setPercent(value)}>
                    {value === "max" ? t("designSystem.percent.max") : `${value}%`}
                  </CompactControl>
                ))}
              </CompactControlGroup>
            </div>
          </div>
        </Section>

        <Section title={t("designSystem.section.financial.title")} description={t("designSystem.section.financial.description")}>
          <div className="ds-grid ds-grid--financial">
            <div>
              <p className="ds-aux-text">{t("designSystem.financial.neutral")}</p>
              <FinancialText>{currency(1234.56)}</FinancialText>
            </div>
            <div>
              <p className="ds-aux-text">{t("designSystem.financial.positive")}</p>
              <FinancialText tone="positive" trendLabel={t("designSystem.financial.trendUp")}>
                {number(0.0423, { style: "percent", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </FinancialText>
            </div>
            <div>
              <p className="ds-aux-text">{t("designSystem.financial.negative")}</p>
              <FinancialText tone="negative" trendLabel={t("designSystem.financial.trendDown")}>
                {number(-0.0187, { style: "percent", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </FinancialText>
            </div>
            <div>
              <p className="ds-aux-text">{t("designSystem.financial.headline")}</p>
              <FinancialText variant="headline">{currency(12500)}</FinancialText>
            </div>
            <div>
              <p className="ds-aux-text">{t("designSystem.financial.secondary")}</p>
              <FinancialText variant="secondary">{currency(12.34)}</FinancialText>
            </div>
          </div>
        </Section>

        <Section id="states" title={t("designSystem.section.states.title")} description={t("designSystem.section.states.description")}>
          <div className="ds-grid ds-grid--states">
            <Surface padding="md">
              <p className="ds-aux-text">{t("designSystem.skeleton.label")}</p>
              <div className="ds-skeleton-stack">
                <Skeleton width="45%" height={14} />
                <Skeleton width="72%" height={28} />
                <Skeleton width="90%" height={14} />
              </div>
            </Surface>
            <StateMessage kind="loading" title={t("designSystem.state.loading.title")} description={t("designSystem.state.loading.description")} />
            <StateMessage kind="empty" title={t("designSystem.state.empty.title")} description={t("designSystem.state.empty.description")} />
            <StateMessage
              kind="error"
              title={t("designSystem.state.error.title")}
              description={t("designSystem.state.error.description")}
              action={
                <Button size="sm" variant="outline">
                  {t("designSystem.retry")}
                </Button>
              }
            />
            <StateMessage kind="unavailable" title={t("designSystem.state.unavailable.title")} description={t("designSystem.state.unavailable.description")} />
            <StateMessage kind="stale" title={t("designSystem.state.stale.title")} description={t("designSystem.state.stale.description")} />
          </div>
        </Section>

        <Section id="ticket" title={t("designSystem.section.ticket.title")} description={t("designSystem.section.ticket.description")}>
          <Surface padding="md" className="ds-ticket-panel">
            <InvestmentTicket
              side={side}
              onSideChange={setSide}
              percent={percent}
              onPercentChange={setPercent}
              initialUnit={initialUnit}
            />
          </Surface>
          <div className="ds-grid">
            {([
              { state: "processing", title: t("investment.orderProcessing"), description: t("investment.processingDescription") },
              { state: "checking", title: t("investment.checkingTitle"), description: t("investment.checkingDescription") },
              { state: "success", title: t("investment.successTitle"), description: undefined },
              { state: "notice", title: t("investment.expiredTitle"), description: t("investment.expiredUnsubmitted") },
            ] as const).map(status => <OrderStatusTicket key={status.state} kind="status" {...status}
              logo={null} ticker="AAPLx" name="Apple xStock"
              rows={status.state === "notice" ? undefined : [
                { label: t(status.state === "success" ? "investment.spent" : "investment.buyAmount"), value: "1.00 USDC" },
                { label: t(status.state === "success" ? "investment.purchased" : "investment.estimatedShares"), value: "0.003 AAPLx" },
              ]}
              actions={<Button fullWidth disabled={status.state === "processing"}>
                {t(status.state === "processing" ? "investment.processingAction" :
                  status.state === "notice" ? "investment.backToOrder" : "broker.portfolio.link")}
              </Button>} />)}
          </div>
        </Section>
      </div>
    </div>
  );
}

function Section({ id, title, description, children }: { id?: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} className="ds-section">
      <div className="ds-section__heading">
        <h2 className="ds-h2">{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {children}
    </section>
  );
}
