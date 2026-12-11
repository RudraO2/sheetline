"use client";
// STUB. Owner: Engine. Replace the bodies; keep the exported names and signatures (see src/lib/contracts.ts).
import type { PdfClientContracts } from "../contracts";

const todo = (name: string) => () => {
  throw new Error(`${name} not implemented yet`);
};

export const loadPdf: PdfClientContracts["loadPdf"] = todo("loadPdf");
export const extractPagesText: PdfClientContracts["extractPagesText"] = todo("extractPagesText");
export const renderPagePng: PdfClientContracts["renderPagePng"] = todo("renderPagePng");
export const diffSheets: PdfClientContracts["diffSheets"] = todo("diffSheets");
