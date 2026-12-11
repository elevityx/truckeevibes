/** Source order breaks ties. A complete baseline can rule out an explicit zero while refined counts are unknown. */
export function rankedChoices<T extends string>(
  choices: readonly T[],
  counts: Record<string, number> | null,
  baseline: Record<string, number> | null = null,
): readonly T[] {
  if (!counts) return choices.filter((choice) => baseline?.[choice] !== 0);
  return choices.filter((choice) => (counts[choice] ?? 0) > 0)
    .sort((a, b) => counts[b] - counts[a]);
}
