"use client";

import { createContext, useContext } from "react";

export const DevelopmentMainnetReads = createContext(false);
export const useDevelopmentMainnetReads = () => useContext(DevelopmentMainnetReads);
