import { isIP } from "node:net";

// The addresses players come from, as their game's server saw them. What is counted is the network and not the address: a
// home with IPv6 has 2^64 addresses of its own, so it is its /64; with IPv4, the address. (VERBA has the same.)

/** What an IPv6 customer is given at most, the /48 its network is in; "" with IPv4. It may do WIDE times what a network may (task 0289). */
export const WIDE = 4;
export function wideOf(ip: string | undefined): string {
  const net = networkOf(ip);
  return net.endsWith("::/64") ? `${net.split(":").slice(0, 3).join(":")}::/48` : "";
}

/** The network of an address, however it is written; "" when it is not one. */
export function networkOf(ip: string | undefined): string {
  const plain = (ip ?? "").trim().replace(/%.*$/, "");
  if (isIP(plain) === 4) return plain;
  if (isIP(plain) !== 6) return "";
  const host = new URL(`http://[${plain}]`).hostname.slice(1, -1); // in its shortest form, all of it in hexadecimal
  const [head, tail] = host.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const all = host.includes("::") ? [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right] : left;
  // An IPv4 address inside an IPv6 one (::ffff:1.2.3.4), as a server that listens to both sees them.
  if (all.slice(0, 5).every((g) => g === "0") && all[5] === "ffff") return [all[6], all[7]].flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join(".");
  return `${all.slice(0, 4).join(":")}::/64`;
}
