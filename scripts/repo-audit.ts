import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
const git = (...args: string[]) => execFileSync("git", args, { maxBuffer: 32 * 1024 * 1024 });
const pathList = (value: Buffer) => value.toString().split("\0").filter(Boolean);
const suspicious = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|AIza[a-zA-Z0-9_-]{35}|ya29\.[a-zA-Z0-9_-]{40,}|AKIA[A-Z0-9]{16}|eyJ[a-zA-Z0-9_-]{15,}\.eyJ[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}|"(?:client_secret|refresh_token|access_token)"\s*:\s*"[a-zA-Z0-9_./-]{16,}"/;
const forbidden = /(^|\/)(?:\.env(?:\.|$)|archive\/|observations\/|\.atlas-[^/]+|credentials[^/]*\.json|client_secret[^/]*\.json|token[^/]*\.json)|\.(?:pem|p12|key)$/i;
const limit = 1024 * 1024;
const failures: string[] = [];
function check(path: string, size: number, get: () => Buffer) {
  if (forbidden.test(path)) failures.push(`Prohibited path: ${path}`);
  if (size > limit) failures.push(`File exceeds 1 MiB: ${path}`);
  else if (suspicious.test(get().toString())) failures.push(`Credential pattern: ${path}`);
}
const files = [...new Set(pathList(git("ls-files", "-z", "--cached", "--others", "--exclude-standard")))];
for (const path of files) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) continue;
  if (!info.isFile()) failures.push(`Non-regular path: ${path}`);
  else check(path, info.size, () => readFileSync(path));
}
const staged = pathList(git("ls-files", "--stage", "-z"));
for (const entry of staged) {
  const separator = entry.indexOf("\t");
  const [mode, hash] = entry.slice(0, separator).split(" ");
  const path = entry.slice(separator + 1);
  if (mode !== "100644" && mode !== "100755") failures.push(`Non-regular staged path: ${path}`);
  else check(path, Number(git("cat-file", "-s", hash)), () => git("cat-file", "blob", hash));
}
const history = git("rev-list", "--all", "--reflog").toString().trim().split(/\s+/).filter(Boolean);
const checked = new Set<string>();
for (const commit of history) {
  for (const entry of pathList(git("ls-tree", "-r", "-l", "-z", commit))) {
    const separator = entry.indexOf("\t");
    const [meta, path] = [entry.slice(0, separator), entry.slice(separator + 1)];
    const [mode, type, hash, size] = meta.trim().split(/\s+/);
    if (type !== "blob" || mode === "120000") { failures.push(`Non-regular historical path: ${path}`); continue; }
    if (checked.has(hash + ":" + path)) continue;
    checked.add(hash + ":" + path);
    check(path, Number(size), () => git("cat-file", "blob", hash));
  }
  if (suspicious.test(git("show", "-s", "--format=%B", commit).toString())) failures.push(`Credential pattern in commit ${commit}`);
}
if (failures.length) {
  console.error([...new Set(failures)].join("\n"));
  process.exitCode = 1;
} else console.log(`Repository audit: ${files.length} working paths, ${staged.length} staged paths, ${history.length} commits, ${checked.size} historical paths. No matched patterns or large files.`);
