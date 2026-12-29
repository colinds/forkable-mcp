type Ordering = {
  isReadOnly?: boolean | null;
  pastLateOrderDeadline?: boolean | null;
  canRequestChanges?: boolean | null;
};

/** Only describe signals Forkable actually returned. These are advisory. */
export function orderingNotice(day: Ordering) {
  const parts: string[] = [];
  if (day.pastLateOrderDeadline) parts.push("The late-order deadline has passed.");
  else if (day.isReadOnly) {
    parts.push("Regular ordering is closed.");
    if (day.pastLateOrderDeadline === false) parts.push("Late orders may still be available.");
  }
  if (day.isReadOnly || day.pastLateOrderDeadline) {
    if (day.canRequestChanges === true) parts.push("You can request changes.");
    if (day.canRequestChanges === false) parts.push("Change requests are closed.");
  }
  return parts.join(" ");
}
