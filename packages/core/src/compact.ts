/**
 * @module @syncraft-labs/core/compact
 *
 * Pure function utility for outbox compaction.
 * Merges consecutive mutations touching the same path into a single outbox entry.
 */

import { applyPatches } from "./produce/index.js";
import type { Patch } from "./produce/index.js";
import type { OutboxEntry } from "./types/index.js";

/**
 * Result of compacting an array of outbox entries.
 */
export interface CompactResult<T = unknown> {
  /** The single compacted outbox entry containing deduplicated patches. */
  readonly compacted: OutboxEntry<T>;
  /** Array of original outbox entry IDs that were merged. */
  readonly originalIds: readonly string[];
}

interface CompactItem {
  readonly pathKey: string;
  readonly positional: boolean;
  readonly arrayVersion: number;
  order: number;
  patch: Patch;
  baseInverse: Patch;
}

function normalizeSegment(segment: string | number): string | number {
  if (typeof segment === "number") return segment;
  if (!/^(0|[1-9]\d*)$/.test(segment)) return segment;
  const index = Number(segment);
  return Number.isSafeInteger(index) ? index : segment;
}

function toPathKey(path: Patch["path"]): string {
  return JSON.stringify(path.map(normalizeSegment));
}

function pathStartsWith(
  path: Patch["path"],
  prefix: Patch["path"],
): boolean {
  if (path.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (normalizeSegment(path[i]!) !== normalizeSegment(prefix[i]!)) return false;
  }
  return true;
}

function isDescendantPath(path: Patch["path"], ancestor: Patch["path"]): boolean {
  return path.length > ancestor.length && pathStartsWith(path, ancestor);
}

function isArrayIndexMutation(patch: Patch): boolean {
  if (patch.op !== "add" && patch.op !== "remove") return false;
  const last = patch.path[patch.path.length - 1];
  return last !== undefined && typeof normalizeSegment(last) === "number";
}

function deriveInverse(patch: Patch, baseInverse: Patch): Patch {
  const baseHadPath = baseInverse.op !== "remove";

  if (patch.op === "remove") {
    return baseHadPath
      ? { op: "add", path: [...patch.path], value: baseInverse.value }
      : { op: "remove", path: [...patch.path] };
  }

  return baseHadPath
    ? { op: "replace", path: [...patch.path], value: baseInverse.value }
    : { op: "remove", path: [...patch.path] };
}

function foldDroppedInverses(
  parentInverse: Patch,
  parentPath: Patch["path"],
  dropped: readonly CompactItem[],
): Patch {
  if (parentInverse.op === "remove" || dropped.length === 0) {
    return { ...parentInverse };
  }

  let value = parentInverse.value;
  for (let i = dropped.length - 1; i >= 0; i--) {
    const inverse = deriveInverse(dropped[i]!.patch, dropped[i]!.baseInverse);
    const relativePath = inverse.path.slice(parentPath.length);
    const relativeInverse: Patch =
      inverse.op === "remove"
        ? { op: "remove", path: relativePath }
        : { op: inverse.op, path: relativePath, value: inverse.value };
    value = applyPatches(value, [relativeInverse]);
  }

  return { ...parentInverse, value };
}

function hashOriginalIds(source: string): string {
  let first = 0x811c9dc5;
  let second = 0x01000193;

  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ (code + i), 0x01000193) >>> 0;
  }

  return `${first.toString(16).padStart(8, "0")}${second
    .toString(16)
    .padStart(8, "0")}`;
}

/**
 * Compact an array of outbox entries by merging consecutive mutations to the same path.
 *
 * Algorithm (Last-Write-Wins per path):
 * - Iterates chronologically over entries and patches.
 * - Deduplicates patches by JSON path (e.g. `["todos", 0, "text"]`).
 * - Keeps the latest patch value for each path.
 * - Preserves the initial inverse patch for rollback back to the pre-compaction state.
 * - Cancels out additions followed by removals on the same path.
 * - A root replacement (`path: []`) resets all prior path entries.
 * - Parent replacements supersede and fold prior child patches.
 * - Consecutive array `add`/`remove` operations at the same index are kept in order.
 * - Multi-entry results use a deterministic ID derived from the original entry IDs.
 *
 * @template T - The state shape.
 * @param entries - Array of outbox entries to compact.
 * @return Compacted entry and original IDs, or `null` if the input is empty.
 *
 * @example
 * ```ts
 * const result = compactOutbox(outbox);
 * if (result) {
 *   await pusher([result.compacted]);
 *   await store.clearOutbox(result.originalIds);
 * }
 * ```
 */
export function compactOutbox<T = unknown>(
  entries: readonly OutboxEntry<T>[],
): CompactResult<T> | null {
  if (entries.length === 0) {
    return null;
  }

  const originalIds = entries.map((e) => e.id);

  if (entries.length === 1) {
    return {
      compacted: entries[0]!,
      originalIds,
    };
  }

  const items: CompactItem[] = [];
  const pathMap = new Map<string, CompactItem>();
  const positionalByPath = new Map<string, CompactItem>();
  const arrayVersions = new Map<string, number>();
  const arrayContainers = new Map<string, Patch["path"]>();
  const boundaryOrder = new Map<string, number>();
  let sequence = 0;

  const removeItem = (item: CompactItem): void => {
    const index = items.indexOf(item);
    if (index !== -1) items.splice(index, 1);
    if (pathMap.get(item.pathKey) === item) pathMap.delete(item.pathKey);
    if (positionalByPath.get(item.pathKey) === item) {
      positionalByPath.delete(item.pathKey);
    }
  };

  const touchArrayContainers = (path: Patch["path"]): void => {
    for (const [key, containerPath] of arrayContainers) {
      if (pathStartsWith(path, containerPath)) {
        arrayVersions.set(key, sequence);
      }
    }
  };

  for (const entry of entries) {
    const patches = entry.patches;
    const inversePatches = entry.inversePatches;
    const aligned = inversePatches.length === patches.length;

    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i]!;
      const sourceInverse = aligned
        ? inversePatches[patches.length - 1 - i]
        : inversePatches[i];
      const baseInverse: Patch = sourceInverse
        ? { ...sourceInverse }
        : { op: "replace", path: [...patch.path] };
      const pathKey = toPathKey(patch.path);
      sequence++;

      if (patch.path.length === 0 && patch.op === "replace") {
        const existingRoot = pathMap.get(pathKey);
        const dropped = existingRoot
          ? items.filter((item) => item !== existingRoot)
          : items.slice();
        const rootInverse = existingRoot
          ? { ...existingRoot.baseInverse }
          : foldDroppedInverses(baseInverse, [], dropped);

        items.length = 0;
        pathMap.clear();
        positionalByPath.clear();
        arrayVersions.clear();
        arrayContainers.clear();
        boundaryOrder.clear();
        boundaryOrder.set(pathKey, sequence);

        const rootItem: CompactItem = {
          pathKey,
          positional: false,
          arrayVersion: 0,
          order: sequence,
          patch: { ...patch },
          baseInverse: rootInverse,
        };
        items.push(rootItem);
        pathMap.set(pathKey, rootItem);
        continue;
      }

      if (isArrayIndexMutation(patch)) {
        const containerPath = patch.path.slice(0, -1);
        const containerKey = toPathKey(containerPath);
        const currentVersion = arrayVersions.get(containerKey) ?? 0;
        const previous = positionalByPath.get(pathKey);
        const boundary = boundaryOrder.get(pathKey) ?? -1;
        const descendants = items.filter(
          (item) =>
            isDescendantPath(item.patch.path, patch.path) &&
            item.order > boundary,
        );

        if (
          previous &&
          previous.patch.op === "add" &&
          patch.op === "remove" &&
          previous.arrayVersion === currentVersion
        ) {
          for (const item of descendants) removeItem(item);
          removeItem(previous);
          touchArrayContainers(patch.path);
          arrayContainers.set(containerKey, containerPath);
          arrayVersions.set(containerKey, sequence);
          boundaryOrder.set(pathKey, sequence);
          pathMap.clear();
          continue;
        }

        let itemInverse = baseInverse;
        if (patch.op === "remove" && descendants.length > 0) {
          for (const item of descendants) removeItem(item);
          itemInverse = foldDroppedInverses(
            baseInverse,
            patch.path,
            descendants,
          );
        }

        touchArrayContainers(patch.path);
        arrayContainers.set(containerKey, containerPath);
        arrayVersions.set(containerKey, sequence);

        const positionalItem: CompactItem = {
          pathKey,
          positional: true,
          arrayVersion: sequence,
          order: sequence,
          patch: { ...patch },
          baseInverse: itemInverse,
        };
        items.push(positionalItem);
        positionalByPath.set(pathKey, positionalItem);
        // Array index shifts invalidate earlier path-based merges.
        pathMap.clear();
        boundaryOrder.set(pathKey, sequence);
        continue;
      }

      const existing = pathMap.get(pathKey);
      const boundary = boundaryOrder.get(pathKey) ?? -1;
      const allDescendants = items.filter(
        (item) => item !== existing && isDescendantPath(item.patch.path, patch.path),
      );
      const descendants = allDescendants.filter((item) => item.order > boundary);
      const sealed = allDescendants.filter((item) => item.order <= boundary);

      for (const item of sealed) {
        if (pathMap.get(item.pathKey) === item) pathMap.delete(item.pathKey);
        if (positionalByPath.get(item.pathKey) === item) {
          positionalByPath.delete(item.pathKey);
        }
      }

      if (existing) {
        if (descendants.length > 0) {
          for (const item of descendants) removeItem(item);
          const index = items.indexOf(existing);
          if (index !== -1) {
            items.splice(index, 1);
            items.push(existing);
            existing.order = sequence;
          }
        }

        if (
          existing.patch.op === "add" &&
          patch.op === "remove" &&
          existing.baseInverse.op === "remove"
        ) {
          removeItem(existing);
          boundaryOrder.set(pathKey, sequence);
          touchArrayContainers(patch.path);
          continue;
        }

        if (
          existing.patch.op === "remove" &&
          patch.op === "add" &&
          existing.baseInverse.op !== "remove"
        ) {
          existing.patch = {
            op: "replace",
            path: [...patch.path],
            value: patch.value,
          };
        } else if (existing.patch.op === "add" && patch.op === "replace") {
          existing.patch = { op: "add", path: [...patch.path], value: patch.value };
        } else {
          existing.patch = { ...patch };
        }

        boundaryOrder.set(pathKey, sequence);
        touchArrayContainers(patch.path);
        continue;
      }

      let itemInverse = baseInverse;
      if (descendants.length > 0) {
        for (const item of descendants) removeItem(item);
        itemInverse = foldDroppedInverses(baseInverse, patch.path, descendants);
      }

      const nextItem: CompactItem = {
        pathKey,
        positional: false,
        arrayVersion: 0,
        order: sequence,
        patch: { ...patch },
        baseInverse: itemInverse,
      };
      items.push(nextItem);
      pathMap.set(pathKey, nextItem);
      boundaryOrder.set(pathKey, sequence);
      touchArrayContainers(patch.path);
    }
  }

  const compactedPatches: Patch[] = [];
  const compactedInversePatches: Patch[] = [];

  for (const item of items) {
    compactedPatches.push(item.patch);
  }

  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    compactedInversePatches.push(
      item.positional
        ? { ...item.baseInverse }
        : deriveInverse(item.patch, item.baseInverse),
    );
  }

  const latestEntry = entries[entries.length - 1]!;
  const compactedId = `compact-${originalIds.length}-${hashOriginalIds(
    JSON.stringify(originalIds),
  )}`;

  const compacted: OutboxEntry<T> = {
    id: compactedId,
    timestamp: latestEntry.timestamp,
    patches: compactedPatches,
    inversePatches: compactedInversePatches,
  };

  return {
    compacted,
    originalIds,
  };
}
