const test = require("node:test");
const assert = require("node:assert/strict");
const { fromStat, matchesStat, validIdentity } = require("../file-identity.cjs");
test("native identity retains IDs beyond JS integer precision and 100ns timestamps", () => {
  const stat = {dev: 4294967294n, ino: 9007199254740993n, size: 17n, mtimeNs: 1700000000123456700n};
  const id = fromStat(stat);
  assert.equal(id.ino, "9007199254740993");
  assert.equal(id.mtimeFiletime, "133444736001234567");
  assert.equal(validIdentity(id), true);
  assert.equal(matchesStat(id, stat), true);
  assert.equal(matchesStat(id, {...stat, ino: stat.ino + 1n}), false);
  assert.equal(matchesStat(id, {...stat, mtimeNs: stat.mtimeNs + 100n}), false);
  assert.equal(validIdentity({...id, ino: "18446744073709551616"}), false);
  assert.equal(validIdentity({...id, ino: 9007199254740992}), false);
  assert.throws(() => fromStat({...stat, ino: 9007199254740992}), /exact/);
});
