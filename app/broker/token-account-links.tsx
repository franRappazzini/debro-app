"use client";
import { getI18n } from "@/lib/i18n/index.mts";
import { tokenAccountExplorerUrl, tokenProgramKind, type ExplorerAccount } from "@/lib/portfolio/explorer.mts";

function shortAddress(address: string) {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/**
 * One discreet external link per verified token account. Every link is a
 * separate anchor so it can never nest inside a row link. An ATA is labelled
 * as such, and other accounts stay listed alongside it.
 */
export default function TokenAccountLinks({ accounts, cluster }: { accounts: readonly ExplorerAccount[] | undefined; cluster: "mainnet" | "devnet" }) {
  const { t } = getI18n();
  const links = (accounts ?? []).flatMap((account, index, all) => {
    const url = tokenAccountExplorerUrl(account.address, cluster);
    if (!url) return [];
    const program = tokenProgramKind(account.program) === "spl-token" ? "SPL Token"
      : tokenProgramKind(account.program) === "token-2022" ? "Token-2022" : t("portfolio.unknownProgram");
    const label = [program, account.isAta === true ? "ATA" : null, shortAddress(account.address),
      all.length > 1 ? `${index + 1}/${all.length}` : null].filter(Boolean).join(" · ");
    return [<a key={account.address} className="portfolio-explorer-link" href={url}
      target="_blank" rel="noopener noreferrer" title={label}
      aria-label={`${t("portfolio.viewOnExplorer")}: ${label}`}>
      <span aria-hidden="true">↗</span>
    </a>];
  });
  if (!links.length) {
    return <span className="portfolio-muted">
      <span aria-hidden="true">—</span>
      <span className="ds-visually-hidden">{t("portfolio.noAccount")}</span>
    </span>;
  }
  return <span className="token-account-links">{links}</span>;
}
