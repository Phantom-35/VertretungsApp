/** "2/3" -> "Pause nach der 2. Std.", "0/1" -> "Vor der 1. Std." */
export function breakLabel(lesson: string) {
  const match = lesson.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!match) {
    return lesson ? `Pause ${lesson}` : "Pause";
  }
  return match[1] === "0" ? `Vor der ${match[2]}. Std.` : `Pause nach der ${match[1]}. Std.`;
}
