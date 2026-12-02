/**
 * A run or step id from a link to Settings → Activity: kept only on that
 * page, and only when it looks like an id the runtime writes.
 */
export function activityId(
  search: Record<string, unknown>,
  value: unknown,
): string | undefined {
  return search.section === "activity" &&
    typeof value === "string" &&
    /^[\x21-\x7e]{1,300}$/.test(value)
    ? value
    : undefined;
}
