// Cargo.lock だけで依存をたどる（scripts/licenses.mjs と tests/software.test.ts で同じたどり方を使う）
/** Cargo.lock だけで root から依存をたどった crate（「名前 版」。機能・OS・試験用の区別はない） */
export function lockClosure(lock, rootName) {
  const pk = new Map();
  for (const b of lock.split("[[package]]").slice(1)) {
    const n = /name = "([^"]+)"/.exec(b)[1];
    const v = /version = "([^"]+)"/.exec(b)[1];
    const deps = (/dependencies = \[([\s\S]*?)\]/.exec(b)?.[1] ?? "").match(/"[^"]+"/g)?.map((x) => x.slice(1, -1)) ?? [];
    pk.set(`${n} ${v}`, { n, v, deps });
  }
  const find = (s) => (s.includes(" ") ? pk.get(s) : [...pk.values()].find((p) => p.n === s));
  const seen = new Set();
  const stack = [find(rootName)];
  while (stack.length) {
    const p = stack.pop();
    const k = `${p.n} ${p.v}`;
    if (seen.has(k)) continue;
    seen.add(k);
    for (const d of p.deps) stack.push(find(d));
  }
  return [...seen].sort();
}
