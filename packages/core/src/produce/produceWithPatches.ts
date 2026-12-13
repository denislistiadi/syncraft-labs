import { assertNoCycles, isDevMode, validateStateShape } from "../guards/index.js";
import { createDraftContext } from "./context.js";
import type { DraftContext } from "./context.js";
import { getDraft } from "./handlers/object.js";
import type { Patch } from "./types.js";

function isDraftProxy(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && (value as Record<string, unknown>).__isProxy === true;
}

function unwrapDraftProxy<T>(value: T, ctx: DraftContext): T {
  if (!isDraftProxy(value)) return value;
  const target = value.__target as object;
  return (ctx.copies.get(target) ?? target) as T;
}

export function produceWithPatches<T>(baseState: T, updater: (draft: T) => void | T): [T, Patch[], Patch[]] {
  const devMode = isDevMode();
  if (devMode && baseState !== null && typeof baseState === "object") assertNoCycles(baseState);
  const ctx = createDraftContext(devMode);
  const draft = getDraft(baseState, [], new Set(), ctx);
  const result = updater(draft as T);
  const returnedRootDraft = result === draft;
  const nextState =
    result === undefined || returnedRootDraft
      ? ctx.copies.get(baseState) ?? baseState
      : unwrapDraftProxy(result, ctx);
  if (devMode && nextState !== null && typeof nextState === "object") {
    assertNoCycles(nextState);
    validateStateShape(nextState, "produce nextState");
  }
  if (!ctx.isDirty.value && (result === undefined || returnedRootDraft)) return [baseState, [], []];
  if (result !== undefined && !returnedRootDraft && nextState !== baseState) {
    return [nextState as T, [{ op: "replace", path: [], value: nextState }], [{ op: "replace", path: [], value: baseState }]];
  }
  return [nextState as T, ctx.patches, [...ctx.inversePatches].reverse()];
}
