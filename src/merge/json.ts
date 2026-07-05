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
