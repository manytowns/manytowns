import { BlockList, isIP } from "node:net";
import type { Request } from "express";

/** Networks of somebody's own, where an address says nothing about who it is. */
const OWN = [
  ...["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "169.254.0.0/16"],
  ...["100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10"],
].join(",");
const plain = (address: string): string => address.trim().replace(/^::ffff:(?=\d+\.)/iu, "");
const kind = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4");

function listOf(ranges: string): (address: string) => boolean {
  const list = new BlockList();
  for (const range of ranges.split(",")) {
    const [address = "", bits] = plain(range).split("/");
    if (!isIP(address)) continue;
    if (bits === undefined) list.addAddress(address, kind(address));
    else list.addSubnet(address, Number(bits), kind(address));
  }
  return (address) => list.check(address, kind(address));
}

/** One home has all the addresses that begin with the same four groups. */
function household(address: string): string {
  if (isIP(address) !== 6) return address;
  const [start = "", end] = address.toLowerCase().split("%")[0]!.split("::");
  const first = start ? start.split(":") : [];
  const last = end ? end.split(":") : [];
  const left = end === undefined ? 0 : Math.max(0, 8 - first.length - last.length);
  const groups = [...first, ...Array<string>(left).fill("0"), ...last];
  return groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(":");
}

/**
 * Where on the internet somebody is, to tell households apart. Null when that can't be told. Each
 * server on the way adds the address it was asked from at the end; before the last one of ours, the
 * browser may have written anything.
 */
export function addressReader(trusted: string) {
  const [isOurs, isOwn] = [listOf(trusted), listOf(OWN)];
  return ({ headers, socket }: Pick<Request, "headers" | "socket">): string | null => {
    const way = [String(headers["x-forwarded-for"] ?? "").split(","), socket.remoteAddress ?? ""]
      .flat()
      .map(plain)
      .filter(Boolean);
    // The nearest is our own proxy, whose address inside Docker we know as one nobody else has.
    if (way.length > 1 && isOwn(way.at(-1)!)) way.pop();
    while (way.length > 1 && isIP(way.at(-1)!) && isOurs(way.at(-1)!)) way.pop();
    const address = way.at(-1) ?? "";
    return isIP(address) && !isOwn(address) ? household(address) : null;
  };
}
