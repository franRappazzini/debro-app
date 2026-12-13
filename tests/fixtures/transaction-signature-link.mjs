import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as runtime from "react/jsx-runtime";
import { getBase58Decoder } from "@solana/kit";
import { getI18n } from "../../lib/i18n/index.mts";
import { transactionExplorerUrl } from "../../lib/portfolio/transfer-preview.mts";

const source = readFileSync(new URL("../../app/broker/transaction-signature-link.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
const compiled = { exports: {} };
vm.runInNewContext(outputText, { exports: compiled.exports, require: id => {
  if (id === "react/jsx-runtime") return runtime;
  if (id === "@/lib/i18n/index.mts") return { getI18n };
  if (id === "@/lib/portfolio/transfer-preview.mts") return { transactionExplorerUrl };
  throw Error(id);
} });

export const signatureLinkModule = { __esModule: true, ...compiled.exports };
export const syntheticSignature = seed => getBase58Decoder().decode(new Uint8Array(64).fill(seed));
export const abbreviated = signature => `${signature.slice(0, 6)}…${signature.slice(-6)}`;
