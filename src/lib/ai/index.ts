// STUB. Owner: Engine. Replace the bodies; keep the exported names and signatures (see src/lib/contracts.ts).
import "server-only";
import type { AiContracts } from "../contracts";

const todo = (name: string) => () => {
  throw new Error(`${name} not implemented yet`);
};

export const aiSheetIndex: AiContracts["aiSheetIndex"] = todo("aiSheetIndex");
export const aiAddendumParse: AiContracts["aiAddendumParse"] = todo("aiAddendumParse");
export const aiChangeSummary: AiContracts["aiChangeSummary"] = todo("aiChangeSummary");
export const aiTakeoffAssist: AiContracts["aiTakeoffAssist"] = todo("aiTakeoffAssist");
