/** The few path helpers the compiler uses, for the map page: browsers have none. */
function tidy(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return (path.startsWith("/") ? "/" : "") + out.join("/");
}

export const sep = "/";
export const join = (...parts: string[]): string => tidy(parts.join("/"));
export const resolve = (...parts: string[]): string => tidy(`/${parts.join("/")}`);
export const dirname = (path: string): string => path.replace(/\/[^/]*$/u, "") || "/";
export const basename = (path: string): string => path.split("/").pop() ?? "";
export const relative = (_from: string, to: string): string => to;
export const fileURLToPath = (url: string | URL): string => new URL(url).pathname;
export const posix = { sep, join, resolve, dirname, basename, relative };
export default posix;
