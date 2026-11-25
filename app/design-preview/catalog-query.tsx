"use client";
import { useQuery } from "@tanstack/react-query";
import { catalogOptions } from "@/lib/data/queries.mts";
import type { Catalog } from "@/lib/xstocks/catalog.mts";
export function useCatalog() { return useQuery(catalogOptions); }
export const unavailableCatalog: Catalog = { status: "error", assets: [], fetchedAt: null, environment: "stage", cluster: "devnet" };
