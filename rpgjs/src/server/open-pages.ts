/**
 * Which of our own screens need nobody signed in: the chat panel and what else the town shows in
 * itself. They ask for the token of whoever is in the town instead. The list stands in the sign-in
 * server's settings (infra/authentik/blueprints/app-forward-auth.yaml), and is read there, so that a
 * world without that server opens the same ones.
 */
export function readOpenPages(blueprint: string): (path: string) => boolean {
  const lines = blueprint.split("\n");
  const start = lines.findIndex((line) => line.trim() === "skip_path_regex: |-");
  const patterns: RegExp[] = [];
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (!line.trim().startsWith("^")) break;
    patterns.push(new RegExp(line.trim(), "u"));
  }
  if (!patterns.length) throw new Error("The list of open pages is missing");
  return (path) => patterns.some((pattern) => pattern.test(path));
}
