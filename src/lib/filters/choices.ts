/** Source order breaks ties. Unknown counts leave every choice available in source order. */
export function rankedChoices<T extends string>(choices: readonly T[], counts: Record<string, number> | null): readonly T[] {
  if (!counts) return choices;
  return choices.filter((choice) => (counts[choice] ?? 0) > 0)
    .sort((a, b) => counts[b] - counts[a]);
}
