function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function deepMergeJson(base: unknown, patch: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(patch)) {
    const out = [...base];
    for (const item of patch) {
      const isPrimitive = item === null || typeof item !== "object";
      if (isPrimitive) {
        if (out.includes(item)) continue;
      } else {
        // structural equality via JSON.stringify; key-order sensitive, but
        // same-source patches (e.g. re-running the same merge) are byte-identical
        const serialized = JSON.stringify(item);
        if (out.some((existing) => JSON.stringify(existing) === serialized))
          continue;
      }
      out.push(item);
    }
    return out;
  }
  if (isPlainObject(base) && isPlainObject(patch)) {
    const out: Record<string, unknown> = { ...base };
    for (const key of Object.keys(patch)) {
      out[key] =
        key in base ? deepMergeJson(base[key], patch[key]) : patch[key];
    }
    return out;
  }
  return patch;
}

export interface RemoveJsonResult {
  result: unknown;
  missing: string[];
}

function sameJson(a: unknown, b: unknown): boolean {
  // structural equality via JSON.stringify; key-order sensitive, but module
  // definitions re-serialize identically run to run (same convention as
  // deepMergeJson's array dedup) — a user edit breaks equality, by design.
  return JSON.stringify(a) === JSON.stringify(b);
}

function isEmptyContainer(v: unknown): boolean {
  return (
    (Array.isArray(v) && v.length === 0) ||
    (isPlainObject(v) && Object.keys(v).length === 0)
  );
}

function removeAt(
  base: unknown,
  patch: unknown,
  path: string,
  missing: string[],
): unknown {
  if (Array.isArray(base) && Array.isArray(patch)) {
    const out = [...base];
    patch.forEach((item, i) => {
      const idx = out.findIndex((existing) => sameJson(existing, item));
      if (idx === -1) missing.push(`${path}[${i}]`);
      else out.splice(idx, 1);
    });
    return out;
  }
  if (isPlainObject(base) && isPlainObject(patch)) {
    const out: Record<string, unknown> = { ...base };
    for (const key of Object.keys(patch)) {
      const childPath = path === "" ? key : `${path}.${key}`;
      if (!(key in out)) {
        missing.push(childPath);
        continue;
      }
      const child = out[key];
      const patchChild = patch[key];
      const bothArrays = Array.isArray(child) && Array.isArray(patchChild);
      const bothObjects = isPlainObject(child) && isPlainObject(patchChild);
      if (bothArrays || bothObjects) {
        const next = removeAt(child, patchChild, childPath, missing);
        if (isEmptyContainer(next)) delete out[key];
        else out[key] = next;
      } else if (sameJson(child, patchChild)) {
        delete out[key];
      } else {
        missing.push(childPath);
      }
    }
    return out;
  }
  missing.push(path === "" ? "$" : path);
  return base;
}

// Reverse of deepMergeJson for a module-defined patch: removes only entries
// whose values deep-equal the patch (spec: 只移除值與模組定義 deep-equal 的項目),
// prunes containers the removal emptied, and reports entries NOT found
// verbatim so the caller can downgrade to a user prompt.
export function removeJson(base: unknown, patch: unknown): RemoveJsonResult {
  const missing: string[] = [];
  const result = removeAt(base, patch, "", missing);
  return { result, missing };
}
