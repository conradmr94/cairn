// node:net for a browser: only what tells one kind of address from another.
const isIPv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split(".").every((n) => Number(n) <= 255);
const isIPv6 = (s) => typeof s === "string" && s.includes(":") && /^[0-9a-f:.]+$/i.test(s);
export default { isIPv4, isIPv6 };
