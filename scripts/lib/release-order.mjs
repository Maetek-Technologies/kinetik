/**
 * Groups packages into levels: every package comes after all workspace packages it depends on.
 *
 * @param {{ name: string, dependencies?: Record<string, string>, peerDependencies?: Record<string, string>, optionalDependencies?: Record<string, string> }[]} manifests
 * @returns {string[][]}
 */
export function publishLevels(manifests) {
  const names = new Set(manifests.map((manifest) => manifest.name));
  const remaining = new Map(
    manifests.map((manifest) => [
      manifest.name,
      Object.keys({
        ...manifest.dependencies,
        ...manifest.peerDependencies,
        ...manifest.optionalDependencies,
      }).filter((name) => names.has(name)),
    ]),
  );
  const levels = [];
  while (remaining.size > 0) {
    const level = [...remaining]
      .filter(([, dependencies]) => dependencies.every((name) => !remaining.has(name)))
      .map(([name]) => name)
      .sort();
    if (level.length === 0) {
      throw new Error(`Dependency cycle between ${[...remaining.keys()].join(', ')}`);
    }
    for (const name of level) {
      remaining.delete(name);
    }
    levels.push(level);
  }
  return levels;
}
