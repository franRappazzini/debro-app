// Scope-specific US GAAP concepts. Productive-assets and consolidated-equity
// alternatives are deliberately excluded where equivalence is not established.
export type MetricDefinition = { tags: readonly string[]; unit: 'USD' | 'USD/shares' | 'shares'; kind: 'duration' | 'instant'; additive: boolean; scope: 'consolidated' | 'parent' | 'per-share' };
export const methodologyVersion = '1.0.0';
export const metrics = {
  revenue: { tags: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  grossProfit: { tags: ['GrossProfit'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  operatingIncome: { tags: ['OperatingIncomeLoss'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  consolidatedNetIncome: { tags: ['ProfitLoss'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  netIncome: { tags: ['NetIncomeLoss'], unit: 'USD', kind: 'duration', additive: true, scope: 'parent' },
  dilutedEps: { tags: ['EarningsPerShareDiluted'], unit: 'USD/shares', kind: 'duration', additive: false, scope: 'per-share' },
  assets: { tags: ['Assets'], unit: 'USD', kind: 'instant', additive: false, scope: 'consolidated' },
  liabilities: { tags: ['Liabilities'], unit: 'USD', kind: 'instant', additive: false, scope: 'consolidated' },
  equity: { tags: ['StockholdersEquity'], unit: 'USD', kind: 'instant', additive: false, scope: 'parent' },
  currentAssets: { tags: ['AssetsCurrent'], unit: 'USD', kind: 'instant', additive: false, scope: 'consolidated' },
  currentLiabilities: { tags: ['LiabilitiesCurrent'], unit: 'USD', kind: 'instant', additive: false, scope: 'consolidated' },
  cash: { tags: ['CashAndCashEquivalentsAtCarryingValue'], unit: 'USD', kind: 'instant', additive: false, scope: 'consolidated' },
  operatingCashFlow: { tags: ['NetCashProvidedByUsedInOperatingActivities'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  capexPpe: { tags: ['PaymentsToAcquirePropertyPlantAndEquipment'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  capitalizedSoftware: { tags: ['PaymentsToDevelopSoftware'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  capitalizedIntangibles: { tags: ['PaymentsToAcquireIntangibleAssets'], unit: 'USD', kind: 'duration', additive: true, scope: 'consolidated' },
  dilutedShares: { tags: ['WeightedAverageNumberOfDilutedSharesOutstanding'], unit: 'shares', kind: 'duration', additive: false, scope: 'per-share' },
  sharesOutstanding: { tags: ['CommonStockSharesOutstanding'], unit: 'shares', kind: 'instant', additive: false, scope: 'consolidated' },
} as const satisfies Record<string, MetricDefinition>;
export type Metric = keyof typeof metrics;
