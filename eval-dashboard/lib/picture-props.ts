/**
 * The props for a bar or a dot chart that repeats a number the page prints. It
 * is hidden from a screen reader, unless `label` says what it shows, and then
 * it is an image with that name.
 */
export function pictureProps(
  label: string | undefined
): { "aria-hidden": true } | { "aria-label": string; role: "img" } {
  return label === undefined
    ? { "aria-hidden": true }
    : { "aria-label": label, role: "img" };
}
