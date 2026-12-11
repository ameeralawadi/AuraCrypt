// Keep Windows file IDs and timestamps exact across the native worker boundary.
const FILETIME_EPOCH = 116444736000000000n;
function fromStat(stat) {
  if (
    typeof stat.dev !== "bigint" || typeof stat.ino !== "bigint" ||
    typeof stat.size !== "bigint" || typeof stat.mtimeNs !== "bigint"
  ) throw Error("File identity requires exact filesystem metadata.");
  return {
    dev: stat.dev.toString(),
    ino: stat.ino.toString(),
    size: stat.size.toString(),
    mtimeFiletime: (stat.mtimeNs / 100n + FILETIME_EPOCH).toString(),
  };
}
function matchesStat(identity, stat) {
  const current = fromStat(stat);
  return identity && Object.keys(current).every((key) => identity[key] === current[key]);
}
function validIdentity(identity) {
  return identity && ["dev", "ino", "size", "mtimeFiletime"].every((key) =>
    typeof identity[key] === "string" && /^(0|[1-9]\d{0,19})$/.test(identity[key]) &&
    BigInt(identity[key]) <= 18446744073709551615n,
  );
}
module.exports = { fromStat, matchesStat, validIdentity };
