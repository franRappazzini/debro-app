import type { AssetClass } from "./contract.mts";
export type VerifiedAsset = {
  assetId: string; symbol: string; name: string; classification: AssetClass;
  mint: string; coinGeckoId: string; underlyingIsin: string; identitySource: string;
  classificationSource: string; decimals: 8;
};
const issuer="https://api.xstocks.fi/api/v2/public/assets/";
export const verifiedAssets: readonly VerifiedAsset[] = [
  {assetId:"aaplx",symbol:"AAPLx",name:"Apple xStock",classification:"stock",mint:"XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",coinGeckoId:"apple-xstock",underlyingIsin:"US0378331005",identitySource:issuer+"AAPLx",classificationSource:"https://www.apple.com/investor/",decimals:8},
  {assetId:"nvdax",symbol:"NVDAx",name:"NVIDIA xStock",classification:"stock",mint:"Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",coinGeckoId:"nvidia-xstock",underlyingIsin:"US67066G1040",identitySource:issuer+"NVDAx",classificationSource:"https://investor.nvidia.com/",decimals:8},
  {assetId:"tslax",symbol:"TSLAx",name:"Tesla xStock",classification:"stock",mint:"XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",coinGeckoId:"tesla-xstock",underlyingIsin:"US88160R1014",identitySource:issuer+"TSLAx",classificationSource:"https://ir.tesla.com/",decimals:8},
  {assetId:"spyx",symbol:"SPYx",name:"SP500 xStock",classification:"etf",mint:"XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",coinGeckoId:"sp500-xstock",underlyingIsin:"US78462F1030",identitySource:issuer+"SPYx",classificationSource:"https://www.ssga.com/us/en/intermediary/etfs/state-street-spdr-sp-500-etf-trust-spy",decimals:8},
  {assetId:"qqqx",symbol:"QQQx",name:"Nasdaq xStock",classification:"etf",mint:"Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ",coinGeckoId:"nasdaq-xstock",underlyingIsin:"US46090E1038",identitySource:issuer+"QQQx",classificationSource:"https://www.invesco.com/qqq-etf/en/home.html",decimals:8},
  {assetId:"vtix",symbol:"VTIx",name:"Vanguard xStock",classification:"etf",mint:"XsssYEQjzxBCFgvYFFNuhJFBeHNdLWYeUSP8F45cDr9",coinGeckoId:"vanguard-xstock",underlyingIsin:"US9229087690",identitySource:issuer+"VTIx",classificationSource:"https://investor.vanguard.com/investment-products/etfs/profile/vti",decimals:8},
];
