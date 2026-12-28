/**
 * Reads a page at an address that anybody could have sent us. Only addresses on the open internet
 * are asked, so nobody can use this server to reach what is beside it on its own network.
 */
import { lookup } from "node:dns";
import { get } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { ANSWERS_WITHIN_MS, readJson, type ReadPage } from "./other-worlds.ts";

const closed4 = new BlockList();
for (const [net, bits] of [
  ...([
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 3],
  ] as const),
])
  closed4.addSubnet(net, bits, "ipv4");
/** Of IPv6 only this part is the open internet, without what stands for an IPv4 address. */
const open6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");
const closed6 = new BlockList();
closed6.addSubnet("2001::", 23, "ipv6");
closed6.addSubnet("2001:db8::", 32, "ipv6");
closed6.addSubnet("2002::", 16, "ipv6");

export const isPublicAddress = (ip: string): boolean =>
  isIP(ip) === 4
    ? !closed4.check(ip, "ipv4")
    : isIP(ip) === 6 && open6.check(ip, "ipv6") && !closed6.check(ip, "ipv6");

/** The address that was looked at is the one that is called, so it can't change in between. */
const lookupPublic: LookupFunction = (host, options, done) =>
  lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error, []);
    if (!found.length || !found.every(({ address }) => isPublicAddress(address))) {
      return done(new Error(`${host} isn't on the open internet`), []);
    }
    if (options.all) return done(null, found);
    done(null, found[0]!.address, found[0]!.family);
  });

export const readPublic: ReadPage = (address) =>
  new Promise((resolve, reject) => {
    const url = new URL(address);
    // A bare number is never looked up, so it would pass by the check above.
    if (url.protocol !== "https:" || isIP(url.hostname.replace(/^\[|\]$/gu, ""))) {
      return reject(new Error("Only a name on the open internet will do"));
    }
    const signal = AbortSignal.timeout(ANSWERS_WITHIN_MS);
    get(url, { lookup: lookupPublic, signal, agent: false }, (answer) => {
      // Not followed when it sends us on: it could be to anywhere.
      if (answer.statusCode !== 200) {
        answer.destroy();
        return reject(new Error(`It answered ${answer.statusCode}`));
      }
      readJson(answer).then(resolve, reject);
    }).on("error", reject);
  });
