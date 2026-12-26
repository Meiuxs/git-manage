"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// service/main.ts
var main_exports = {};
__export(main_exports, {
  RepoLockTimeoutError: () => RepoLockTimeoutError,
  handleRequest: () => handleRequest,
  repoLockKey: () => repoLockKey,
  withRepoLock: () => withRepoLock
});
module.exports = __toCommonJS(main_exports);
var import_node_crypto2 = require("node:crypto");

// service/repo-watch.ts
var import_node_fs = require("node:fs");
var import_node_crypto = require("node:crypto");
var import_node_path = require("node:path");

// ../core/dist/index.js
var import_child_process = require("child_process");
var import_util = require("util");
var import_fs = require("fs");
var import_path = require("path");
var import_promises = require("fs/promises");
var import_os = require("os");
var import_path2 = require("path");
var import_crypto = require("crypto");
var import_promises2 = require("fs/promises");
var import_os2 = require("os");
var import_path3 = require("path");
var import_fs2 = require("fs");
var import_promises3 = require("fs/promises");
var import_path4 = require("path");
var import_fs3 = require("fs");
var GitError = class extends Error {
  constructor(message, result) {
    super(message);
    this.result = result;
    this.name = "GitError";
  }
  result;
};
var execFileAsync = (0, import_util.promisify)(import_child_process.execFile);
var FORBIDDEN_GIT_OPTIONS = ["--upload-pack", "--receive-pack", "--exec"];
var DEFAULT_GIT_MAX_BUFFER = 10 * 1024 * 1024;
var GIT_LOG_LIMIT = 200;
var GIT_LOG_OUTPUT_LIMIT = 8192;
var commandLogs = [];
var logSeq = 0;
function getGitCommandLogs(since = 0, limit = GIT_LOG_LIMIT) {
  return commandLogs.filter((l) => l.id > since).slice(-limit);
}
function clearGitCommandLogs() {
  commandLogs.length = 0;
}
function truncateOutput(text) {
  if (text.length <= GIT_LOG_OUTPUT_LIMIT) return text;
  return `${text.slice(0, GIT_LOG_OUTPUT_LIMIT)}
\u2026\uFF08\u5DF2\u622A\u65AD\uFF0C\u5171 ${text.length} \u5B57\u7B26\uFF09`;
}
function recordCommand(entry) {
  logSeq += 1;
  commandLogs.push({ id: logSeq, ...entry });
  if (commandLogs.length > GIT_LOG_LIMIT) {
    commandLogs.splice(0, commandLogs.length - GIT_LOG_LIMIT);
  }
}
async function gitExec(command, options) {
  const { cwd, timeout = 3e4, env } = options;
  const rawArgs = typeof command === "string" ? command.split(/\s+/).filter(Boolean) : [...command];
  const commandText = Array.isArray(command) ? command.join(" ") : command;
  const args = ["-c", "core.quotepath=false", ...rawArgs];
  const forbidden = rawArgs.find(
    (arg) => FORBIDDEN_GIT_OPTIONS.some((opt) => arg === opt || arg.startsWith(`${opt}=`))
  );
  if (forbidden) {
    const option = FORBIDDEN_GIT_OPTIONS.find(
      (opt) => forbidden === opt || forbidden.startsWith(`${opt}=`)
    );
    throw new GitError(
      `Git \u9009\u9879 ${option ?? forbidden} \u5DF2\u88AB\u7981\u7528\uFF1A\u8BE5\u9009\u9879\u4F1A\u6307\u5B9A git \u6267\u884C\u5916\u90E8\u7A0B\u5E8F\uFF0C\u5B58\u5728\u547D\u4EE4\u6CE8\u5165\u98CE\u9669`,
      { stdout: "", stderr: "", exitCode: 1 }
    );
  }
  const startedAt = Date.now();
  try {
    const result = await execFileAsync("git", args, {
      cwd,
      timeout,
      env: {
        ...process.env,
        ...env,
        // 禁用 Git 提示
        GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "echo"
      },
      maxBuffer: options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER
    });
    const stdout = options.rawOutput ? result.stdout : result.stdout.trimEnd();
    const stderr = result.stderr.trim();
    recordCommand({
      startedAt,
      durationMs: Date.now() - startedAt,
      command: `git ${commandText}`,
      cwd,
      exitCode: 0,
      ok: true,
      stdout: truncateOutput(stdout),
      stderr: truncateOutput(stderr)
    });
    return {
      // 只清理尾部空白：git status --porcelain 行首空格承载暂存状态语义，不能吃掉
      stdout,
      stderr,
      exitCode: 0
    };
  } catch (error) {
    const execError = error;
    const rawFailStdout = execError.stdout ?? "";
    const failStdout = options.rawOutput ? rawFailStdout : rawFailStdout.trimEnd();
    const maxBufferMessage = "Git \u8F93\u51FA\u8D85\u8FC7\u5927\u5C0F\u4E0A\u9650\uFF0C\u8BF7\u7F29\u5C0F\u67E5\u8BE2\u8303\u56F4\u540E\u91CD\u8BD5";
    const failStderr = execError.killed ? "\u547D\u4EE4\u6267\u884C\u8D85\u65F6" : execError.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? maxBufferMessage : execError.stderr ?? "";
    const failCode = execError.killed ? -1 : execError.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? 1 : typeof execError.code === "number" ? execError.code : 1;
    recordCommand({
      startedAt,
      durationMs: Date.now() - startedAt,
      command: `git ${commandText}`,
      cwd,
      exitCode: failCode,
      ok: false,
      stdout: truncateOutput(failStdout),
      stderr: truncateOutput(failStderr)
    });
    if (execError.killed) {
      throw new GitError(`Git \u547D\u4EE4\u6267\u884C\u8D85\u65F6: ${commandText}`, {
        stdout: failStdout,
        stderr: "\u547D\u4EE4\u6267\u884C\u8D85\u65F6",
        exitCode: -1
      });
    }
    return {
      stdout: failStdout,
      stderr: failStderr,
      exitCode: failCode
    };
  }
}
async function gitExecStrict(command, options) {
  const result = await gitExec(command, options);
  if (result.exitCode !== 0) {
    const commandText = Array.isArray(command) ? command.join(" ") : command;
    throw new GitError(
      `Git \u547D\u4EE4\u6267\u884C\u5931\u8D25: ${commandText}
${result.stderr}`,
      result
    );
  }
  return result;
}
async function isRepository(cwd) {
  try {
    const result = await gitExec("rev-parse --is-inside-work-tree", { cwd });
    return result.exitCode === 0 && result.stdout === "true";
  } catch {
    return false;
  }
}
var MIN_GIT_VERSION = "2.20.0";
function parseGitVersion(raw) {
  const matched = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
  if (!matched) return null;
  return {
    major: Number(matched[1]),
    minor: Number(matched[2]),
    patch: Number(matched[3]),
    raw: raw.trim()
  };
}
function compareGitVersion(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}
function isGitVersionAtLeast(version, minimum = MIN_GIT_VERSION) {
  const floor = parseGitVersion(minimum);
  if (!version || !floor) return false;
  return compareGitVersion(version, floor) >= 0;
}
async function getGitVersion(options = {}) {
  const result = await gitExec(["--version"], {
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    timeout: options.timeout
  });
  if (result.exitCode !== 0) return null;
  return parseGitVersion(result.stdout);
}
async function resolveCurrentBranch(options) {
  const result = await gitExec(["symbolic-ref", "--short", "HEAD"], options);
  const name = result.stdout.trim();
  if (result.exitCode === 0 && name) return name;
  return "HEAD";
}
async function listWorktrees(options) {
  const result = await gitExec(["worktree", "list", "--porcelain"], options);
  const blocks = result.stdout.split("\n\n").map((b) => b.trim()).filter(Boolean);
  const list = [];
  for (const [index, block] of blocks.entries()) {
    const info = {
      path: "",
      head: "",
      branch: null,
      bare: false,
      detached: false,
      locked: null,
      isMain: index === 0
    };
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) info.path = line.slice("worktree ".length);
      else if (line.startsWith("HEAD ")) info.head = line.slice("HEAD ".length);
      else if (line.startsWith("branch ")) info.branch = line.slice("branch ".length);
      else if (line === "bare") info.bare = true;
      else if (line === "detached") info.detached = true;
      else if (line.startsWith("locked")) info.locked = line.slice("locked".length).trim() || "locked";
    }
    if (info.path) list.push(info);
  }
  return list;
}
async function addWorktree(targetPath, branch, createBranch2, startPoint, options) {
  const args = ["worktree", "add"];
  if (createBranch2) args.push("-b", branch);
  args.push(targetPath);
  if (createBranch2) {
    if (startPoint) args.push(startPoint);
  } else {
    args.push(branch);
  }
  await gitExecStrict(args, options);
}
async function removeWorktree(targetPath, force, options) {
  const args = ["worktree", "remove"];
  if (force) args.push("--force");
  args.push(targetPath);
  await gitExecStrict(args, options);
}
async function pruneWorktrees(options) {
  await gitExecStrict(["worktree", "prune"], options);
}
function splitNul(output) {
  return output.split("\0").filter((item) => item !== "");
}
var ESCAPE_BYTES = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  "\\": 92
};
function unquoteGitPath(raw) {
  const value = raw.trim();
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) {
    return value;
  }
  const body = value.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const next = body[i + 1];
    if (!next) break;
    if (next >= "0" && next <= "7") {
      const octal = body.slice(i + 1, i + 4);
      bytes.push(parseInt(octal, 8) & 255);
      i += 3;
      continue;
    }
    const escaped = ESCAPE_BYTES[next];
    if (escaped !== void 0) {
      bytes.push(escaped);
      i += 1;
      continue;
    }
    bytes.push(...Buffer.from(next, "utf8"));
    i += 1;
  }
  return Buffer.from(bytes).toString("utf8");
}
function parsePatchSections(output) {
  if (!output) return [];
  const normalized = output.startsWith("diff --git ") ? `
${output}` : output;
  const chunks = normalized.split("\ndiff --git ");
  const sections = [];
  for (let i = 1; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const newline = chunk.indexOf("\n");
    const header = newline === -1 ? chunk : chunk.slice(0, newline);
    const path = pathFromHeader(header);
    if (!path) continue;
    sections.push({ path, body: `diff --git ${chunk}` });
  }
  return sections;
}
function pathFromHeader(header) {
  const trimmed = header.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"')) {
    const matched = /^"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"/.exec(trimmed);
    if (matched) return stripPrefix(unquoteGitPath(`"${matched[2]}"`));
  }
  const space = trimmed.indexOf(" ");
  const candidate = space === -1 ? trimmed : trimmed.slice(space + 1).trim();
  return stripPrefix(candidate);
}
function stripPrefix(path) {
  return path.startsWith("b/") ? path.slice(2) : path;
}
var TRACK_CACHE_LIMIT = 4;
var trackCache = /* @__PURE__ */ new Map();
function splitTabFields(line, fixedCount) {
  const fields = [];
  let pos = 0;
  for (let i = 0; i < fixedCount; i += 1) {
    const tab = line.indexOf("	", pos);
    if (tab < 0) return null;
    fields.push(line.slice(pos, tab));
    pos = tab + 1;
  }
  fields.push(line.slice(pos));
  return fields;
}
function parseBranchTracks(stdout) {
  const tracks = /* @__PURE__ */ new Map();
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const tab = line.indexOf("	");
    if (tab <= 0) continue;
    const name = line.slice(0, tab);
    const track = line.slice(tab + 1);
    const ahead = /ahead (\d+)/.exec(track);
    const behind = /behind (\d+)/.exec(track);
    const unpushedCount = ahead ? Number(ahead[1]) : 0;
    const unpulledCount = behind ? Number(behind[1]) : 0;
    if (unpushedCount > 0 || unpulledCount > 0) {
      tracks.set(name, { unpushedCount, unpulledCount });
    }
  }
  return tracks;
}
async function readBranchTracks(options, refsFingerprint) {
  const cacheKey = `${options.cwd}\0${refsFingerprint}`;
  const cached = trackCache.get(cacheKey);
  if (cached) return cached;
  const trackResult = await gitExec(
    ["for-each-ref", "--format=%(refname:short)%09%(upstream:track,nobracket)", "refs/heads"],
    options
  ).catch(() => null);
  const tracks = parseBranchTracks(trackResult?.stdout ?? "");
  if (trackCache.size >= TRACK_CACHE_LIMIT) {
    const oldest = trackCache.keys().next().value;
    if (oldest !== void 0) trackCache.delete(oldest);
  }
  trackCache.set(cacheKey, tracks);
  return tracks;
}
async function listBranches(options) {
  const baseFormat = [
    "%(refname)",
    "%(refname:short)",
    "%(objectname:short)",
    "%(upstream:short)",
    "%(subject)"
  ].join("%09");
  const [baseResult, currentBranch, remotesResult, worktrees] = await Promise.all([
    gitExecStrict(["for-each-ref", `--format=${baseFormat}`, "refs/heads", "refs/remotes"], options),
    getCurrentBranch(options),
    gitExec(["remote"], options).catch(() => null),
    // worktree 列表失败不影响分支列表展示，仅缺少检出位置信息
    listWorktrees(options).catch(() => [])
  ]);
  const tracks = await readBranchTracks(options, baseResult.stdout);
  const worktreeByBranch = /* @__PURE__ */ new Map();
  for (const worktree of worktrees) {
    if (!worktree.branch || !worktree.branch.startsWith("refs/heads/")) continue;
    worktreeByBranch.set(worktree.branch.slice("refs/heads/".length), worktree.path);
  }
  const branches = [];
  const seen = /* @__PURE__ */ new Set();
  const remoteNames = (remotesResult?.stdout ?? "").split("\n").map((name) => name.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const line of (baseResult.stdout ?? "").split("\n")) {
    if (!line.trim()) continue;
    const fields = splitTabFields(line, 4);
    if (!fields) continue;
    const [fullRef, name, commit2, upstreamShort, message] = fields;
    if (!fullRef || !name) continue;
    const isRemote = fullRef.startsWith("refs/remotes/");
    if (isRemote && fullRef.endsWith("/HEAD")) continue;
    let remote;
    if (isRemote) {
      const matchedRemote = remoteNames.find((candidate) => name.startsWith(`${candidate}/`));
      remote = matchedRemote ?? name.split("/")[0];
      if (!remote) continue;
    }
    const isCurrent = name === currentBranch;
    const upstream = !isRemote ? upstreamShort.trim() || void 0 : void 0;
    const track = tracks.get(name);
    branches.push({
      name,
      isCurrent,
      isRemote,
      remote,
      upstream,
      worktreePath: !isRemote ? worktreeByBranch.get(name) : void 0,
      commit: commit2 || void 0,
      message: message || void 0,
      hasUnpushed: (track?.unpushedCount ?? 0) > 0,
      unpushedCount: track?.unpushedCount ?? 0,
      hasUnpulled: (track?.unpulledCount ?? 0) > 0,
      unpulledCount: track?.unpulledCount ?? 0
    });
    seen.add(name);
  }
  if (currentBranch && !seen.has(currentBranch) && !currentBranch.startsWith("HEAD")) {
    branches.unshift({
      name: currentBranch,
      isCurrent: true,
      isRemote: false,
      upstream: void 0,
      worktreePath: worktreeByBranch.get(currentBranch),
      commit: void 0,
      message: void 0,
      hasUnpushed: false,
      unpushedCount: 0,
      hasUnpulled: false,
      unpulledCount: 0
    });
  }
  return branches;
}
async function getCurrentBranch(options) {
  return resolveCurrentBranch(options);
}
async function createBranch(name, options, startPoint) {
  const args = startPoint ? ["branch", name, startPoint] : ["branch", name];
  await gitExecStrict(args, options);
}
async function deleteBranch(name, options, force = false) {
  const flag = force ? "-D" : "-d";
  await gitExecStrict(["branch", flag, name], options);
}
async function localBranchExists(name, options) {
  const result = await gitExecStrict(["branch", "--list", "--format=%(refname:short)"], options);
  return result.stdout.split("\n").some((line) => line === name);
}
async function isBranchMerged(branch, options) {
  const result = await gitExec(["merge-base", "--is-ancestor", branch, "HEAD"], options);
  if (result.exitCode === 0) {
    return true;
  }
  if (result.exitCode === 1) {
    return false;
  }
  throw new GitError(
    `Git \u547D\u4EE4\u6267\u884C\u5931\u8D25: merge-base --is-ancestor ${branch} HEAD
${result.stderr}`,
    result
  );
}
async function deleteRemoteBranch(remote, name, options) {
  await gitExecStrict(["push", remote, "--delete", name], options);
}
async function getBranchTip(ref, options) {
  const result = await gitExecStrict(["rev-parse", ref], options);
  return result.stdout;
}
async function getBranchUpstream(branch, options) {
  const result = await gitExecStrict(
    [
      "for-each-ref",
      "--format=%(upstream:short)%09%(upstream:remotename)",
      `refs/heads/${branch}`
    ],
    options
  );
  const line = result.stdout.split("\n").find((entry) => entry.trim().length > 0) ?? "";
  const [upstream = "", remoteName = ""] = line.split("	");
  const upstreamName = upstream.trim();
  const remote = remoteName.trim();
  if (!upstreamName) return null;
  if (remote) {
    const prefix = `${remote}/`;
    if (upstreamName.startsWith(prefix) && upstreamName.length > prefix.length) {
      return { remote, branch: upstreamName.slice(prefix.length) };
    }
  }
  const sepIndex = upstreamName.indexOf("/");
  if (sepIndex <= 0 || sepIndex === upstreamName.length - 1) {
    return null;
  }
  return { remote: upstreamName.slice(0, sepIndex), branch: upstreamName.slice(sepIndex + 1) };
}
async function hasOtherLocalBranchTracking(branch, upstream, options) {
  const result = await gitExecStrict(
    ["for-each-ref", "refs/heads", "--format=%(refname:short)%09%(upstream:short)"],
    options
  );
  for (const line of result.stdout.split("\n")) {
    if (!line.trim()) continue;
    const [name, trackedUpstream] = line.split("	");
    if (name && name !== branch && trackedUpstream === upstream) {
      return true;
    }
  }
  return false;
}
async function setBranchUpstream(branch, upstream, options) {
  await gitExecStrict(["branch", `--set-upstream-to=${upstream}`, branch], options);
}
async function renameBranch(oldName, newName, options) {
  await gitExecStrict(["branch", "-m", oldName, newName], options);
}
async function checkout(branch, options) {
  await gitExecStrict(["checkout", branch], options);
}
async function checkoutNew(branch, options, startPoint) {
  const args = startPoint ? ["checkout", "-b", branch, startPoint] : ["checkout", "-b", branch];
  await gitExecStrict(args, options);
}
async function merge(branch, options) {
  await gitExecStrict(["merge", branch], options);
}
async function rebase(branch, options) {
  await gitExecStrict(["rebase", branch], options);
}
async function rebaseAbort(options) {
  await gitExecStrict(["rebase", "--abort"], options);
}
async function rebaseContinue(options) {
  await gitExecStrict(["rebase", "--continue"], {
    ...options,
    env: {
      ...options.env,
      GIT_EDITOR: "true",
      GIT_SEQUENCE_EDITOR: "true"
    }
  });
}
async function getCurrentAuthor(options) {
  const result = await gitExec(
    ["config", "--get-regexp", "^user\\.(name|email)$"],
    options
  ).catch(() => null);
  let name = "";
  let email = "";
  for (const line of (result?.stdout ?? "").split("\n")) {
    const space = line.indexOf(" ");
    if (space <= 0) continue;
    const key = line.slice(0, space).toLowerCase();
    const value = line.slice(space + 1).trim();
    if (key === "user.name") name = value;
    else if (key === "user.email") email = value;
  }
  return { name, email };
}
var NAME_PATTERN = /^(\w+)[!-/:-@[-`{-~\s](\w+)$/;
var PRINTABLE_ASCII = /^[ -~]*$/;
function getFirstAndLastName(name) {
  const m = NAME_PATTERN.exec(name);
  return m ? [m[1], m[2]] : null;
}
function nameToLowerCase(name) {
  return PRINTABLE_ASCII.test(name) ? name.toLowerCase() : name;
}
function getNameInStandardForm(name) {
  const pair = getFirstAndLastName(name);
  if (pair) return `${pair[0].toLowerCase()} ${pair[1].toLowerCase()}`;
  return nameToLowerCase(name);
}
function getNameFromEmail(email) {
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : null;
}
function buildAuthorIndex(commits) {
  const byName = /* @__PURE__ */ new Map();
  const byEmailName = /* @__PURE__ */ new Map();
  const push2 = (map, key, value) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const commit2 of commits) {
    if (commit2.name) push2(byName, getNameInStandardForm(commit2.name), commit2);
    const emailName = getNameFromEmail(commit2.email);
    if (emailName) push2(byEmailName, getNameInStandardForm(emailName), commit2);
  }
  return { byName, byEmailName };
}
function resolveUsersByName(name, index) {
  const key = getNameInStandardForm(name);
  return [...index.byName.get(key) ?? [], ...index.byEmailName.get(key) ?? []];
}
function resolveCurrentUsers(current, index) {
  const result = /* @__PURE__ */ new Set();
  const usersByName = current.name ? resolveUsersByName(current.name, index) : [];
  for (const user of usersByName) result.add(`${user.name}\0${user.email.toLowerCase()}`);
  const emailName = getNameFromEmail(current.email);
  if (emailName) {
    const knownEmails = new Set(usersByName.map((u) => u.email.toLowerCase()));
    for (const candidate of resolveUsersByName(emailName, index)) {
      if (knownEmails.has(candidate.email.toLowerCase())) {
        result.add(`${candidate.name}\0${candidate.email.toLowerCase()}`);
      }
    }
  }
  return result;
}
var MY_BRANCHES_CACHE_LIMIT = 8;
var MY_BRANCHES_MAX_BUFFER = 64 * 1024 * 1024;
var myBranchesCache = /* @__PURE__ */ new Map();
async function findMyBranches(options) {
  const current = await getCurrentAuthor(options);
  if (!current.email && !current.name) return [];
  const branchResult = await gitExec(
    ["for-each-ref", "--format=%(refname:short)%09%(refname)%09%(objectname)", "refs/heads", "refs/remotes"],
    options
  );
  const local = [];
  const remote = [];
  for (const line of (branchResult.stdout ?? "").split("\n")) {
    const parts = line.split("	");
    if (parts.length < 3) continue;
    const [shortName = "", fullRef = "", tip = ""] = parts;
    if (!shortName || !fullRef || !tip) continue;
    if (fullRef.startsWith("refs/heads/")) local.push({ name: shortName, ref: fullRef, tip });
    else if (fullRef.startsWith("refs/remotes/") && !fullRef.endsWith("/HEAD")) {
      remote.push({ name: shortName, ref: fullRef, tip });
    }
  }
  if (local.length === 0 && remote.length === 0) return [];
  const fingerprint = `${current.name}\0${current.email}\0${branchResult.stdout}`;
  const cached = myBranchesCache.get(options.cwd);
  if (cached && cached.fingerprint === fingerprint) return [...cached.result];
  const graphResult = await gitExec(
    ["log", "--all", "--topo-order", "--format=%H%x09%P%x09%ae%x09%an"],
    { ...options, maxBuffer: MY_BRANCHES_MAX_BUFFER }
  );
  if (graphResult.exitCode !== 0) {
    throw new GitError(
      `\u8BFB\u53D6\u63D0\u4EA4\u56FE\u5931\u8D25\uFF08\u53EF\u80FD\u4ED3\u5E93\u5386\u53F2\u8FC7\u5927\u6216\u8F93\u51FA\u8D85\u8FC7\u4E0A\u9650\uFF09: ${graphResult.stderr || `\u9000\u51FA\u7801 ${graphResult.exitCode}`}`,
      graphResult
    );
  }
  const lines = graphResult.stdout ? graphResult.stdout.split("\n") : [];
  const hashIndex = /* @__PURE__ */ new Map();
  const authorIdByKey = /* @__PURE__ */ new Map();
  const authorKeys = [];
  const uniqueAuthors = [];
  let count = 0;
  for (const line of lines) {
    if (!line) continue;
    const tab1 = line.indexOf("	");
    const tab2 = tab1 >= 0 ? line.indexOf("	", tab1 + 1) : -1;
    const tab3 = tab2 >= 0 ? line.indexOf("	", tab2 + 1) : -1;
    if (tab1 <= 0 || tab2 < 0 || tab3 < 0) continue;
    const hash = line.slice(0, tab1);
    if (hashIndex.has(hash)) continue;
    hashIndex.set(hash, count);
    count += 1;
    const email = line.slice(tab2 + 1, tab3);
    const name = line.slice(tab3 + 1);
    const authorKey = `${name}\0${email.toLowerCase()}`;
    if (!authorIdByKey.has(authorKey)) {
      authorIdByKey.set(authorKey, authorKeys.length);
      authorKeys.push(authorKey);
      uniqueAuthors.push({ name, email });
    }
  }
  const index = buildAuthorIndex(uniqueAuthors);
  const meKeySet = resolveCurrentUsers(current, index);
  const meIdSet = /* @__PURE__ */ new Set();
  for (let id = 0; id < authorKeys.length; id += 1) {
    if (meKeySet.has(authorKeys[id])) meIdSet.add(id);
  }
  const parentStart = new Uint32Array(count + 1);
  const parentIdx = [];
  const authorIds = new Uint32Array(count);
  for (const line of lines) {
    if (!line) continue;
    const tab1 = line.indexOf("	");
    const tab2 = tab1 >= 0 ? line.indexOf("	", tab1 + 1) : -1;
    const tab3 = tab2 >= 0 ? line.indexOf("	", tab2 + 1) : -1;
    if (tab1 <= 0 || tab2 < 0 || tab3 < 0) continue;
    const hash = line.slice(0, tab1);
    const idx = hashIndex.get(hash);
    if (idx === void 0) continue;
    parentStart[idx] = parentIdx.length;
    const parentsText = line.slice(tab1 + 1, tab2);
    if (parentsText) {
      for (const parentHash of parentsText.split(" ")) {
        if (!parentHash) continue;
        const parent = hashIndex.get(parentHash);
        if (parent !== void 0) parentIdx.push(parent);
      }
    }
    const email = line.slice(tab2 + 1, tab3);
    const name = line.slice(tab3 + 1);
    authorIds[idx] = authorIdByKey.get(`${name}\0${email.toLowerCase()}`) ?? 0;
  }
  parentStart[count] = parentIdx.length;
  const refs = [...local, ...remote];
  const masks = new Array(count).fill(0n);
  refs.forEach((entry, bit) => {
    const idx = hashIndex.get(entry.tip);
    if (idx !== void 0) masks[idx] = masks[idx] | 1n << BigInt(bit);
  });
  for (let i = 0; i < count; i += 1) {
    const mask = masks[i];
    if (mask === 0n) continue;
    const end = parentStart[i + 1];
    for (let p = parentStart[i]; p < end; p += 1) {
      const parent = parentIdx[p];
      masks[parent] = masks[parent] | mask;
    }
  }
  const localCount = local.length;
  const remoteMask = (1n << BigInt(remote.length)) - 1n << BigInt(localCount);
  const bitIndex = (single) => single.toString(2).length - 1;
  const stats = refs.map(() => ({ count: 0, allMine: true }));
  const mark = (bit, mine) => {
    const stat = stats[bit];
    stat.count += 1;
    if (!mine) stat.allMine = false;
  };
  for (let i = 0; i < count; i += 1) {
    const mask = masks[i];
    if (mask === 0n) continue;
    const mine = meIdSet.has(authorIds[i]);
    if ((mask & mask - 1n) === 0n) {
      const bit = bitIndex(mask);
      if (bit < localCount) mark(bit, mine);
    }
    const remoteBits = mask & remoteMask;
    if (remoteBits !== 0n && (remoteBits & remoteBits - 1n) === 0n) {
      mark(bitIndex(remoteBits), mine);
    }
  }
  const result = [];
  refs.forEach((entry, bit) => {
    const stat = stats[bit];
    if (stat.count > 0 && stat.allMine) result.push(entry.name);
  });
  if (myBranchesCache.size >= MY_BRANCHES_CACHE_LIMIT) {
    const oldest = myBranchesCache.keys().next().value;
    if (oldest !== void 0) myBranchesCache.delete(oldest);
  }
  myBranchesCache.set(options.cwd, { fingerprint, result });
  return [...result];
}
async function abortMerge(options) {
  await gitExecStrict("merge --abort", options);
}
async function continueMerge(options) {
  await gitExecStrict("merge --continue", options);
}
async function resolveGitDir(options) {
  const result = await gitExec(["rev-parse", "--git-dir"], options);
  if (result.exitCode !== 0) return null;
  const raw = result.stdout.trim();
  if (!raw) return null;
  return (0, import_path.resolve)(options.cwd, raw);
}
async function isRebasing(options) {
  const gitDir = await resolveGitDir(options);
  if (!gitDir) return false;
  return (0, import_fs.existsSync)((0, import_path.join)(gitDir, "rebase-merge")) || (0, import_fs.existsSync)((0, import_path.join)(gitDir, "rebase-apply"));
}
async function getOperationState(options) {
  const gitDir = await resolveGitDir(options);
  if (!gitDir) return null;
  if ((0, import_fs.existsSync)((0, import_path.join)(gitDir, "MERGE_HEAD"))) return "merge";
  if ((0, import_fs.existsSync)((0, import_path.join)(gitDir, "rebase-merge")) || (0, import_fs.existsSync)((0, import_path.join)(gitDir, "rebase-apply"))) return "rebase";
  return null;
}
var STASH_MARKER_PREFIX = "git-manage-smart-checkout";
async function inspectWorktree(options) {
  const result = await gitExecStrict(["status", "--porcelain=v1", "-z", "-uall"], options);
  const tokens = result.stdout.split("\0");
  let trackedChanged = false;
  let unmerged = false;
  const untracked = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry.trim() || entry.length < 4) continue;
    const indexStatus = entry[0];
    const worktreeStatus = entry[1];
    const path = entry.slice(3);
    if (indexStatus === "R" || indexStatus === "C" || worktreeStatus === "R" || worktreeStatus === "C") {
      i += 1;
    }
    if (indexStatus === "?" && worktreeStatus === "?") {
      if (path) untracked.push(path);
      continue;
    }
    if (indexStatus === "U" || worktreeStatus === "U" || indexStatus === "A" && worktreeStatus === "A" || indexStatus === "D" && worktreeStatus === "D") {
      unmerged = true;
      continue;
    }
    if (indexStatus !== " " || worktreeStatus !== " ") trackedChanged = true;
  }
  return { trackedChanged, untracked, unmerged };
}
async function refExists(ref, options) {
  const result = await gitExec(["rev-parse", "--verify", "--quiet", ref], options);
  return result.exitCode === 0;
}
async function findStashByMarker(marker, options) {
  const result = await gitExec(["stash", "list", "--format=%H%x09%gs"], options);
  if (result.exitCode !== 0) return null;
  for (const line of result.stdout.split("\n")) {
    const tab = line.indexOf("	");
    if (tab <= 0) continue;
    const sha = line.slice(0, tab).trim();
    const subject = line.slice(tab + 1);
    if (sha && subject.endsWith(marker)) return sha;
  }
  return null;
}
async function dropStashBySha(sha, options) {
  const list = await gitExec(["stash", "list", "--format=%H"], options);
  if (list.exitCode !== 0) return;
  const index = list.stdout.split("\n").map((line) => line.trim()).indexOf(sha);
  if (index < 0) return;
  await gitExec(["stash", "drop", `stash@{${index}}`], options);
}
async function getUnmergedPaths(options) {
  const result = await gitExec(["ls-files", "-u", "-z"], options);
  if (result.exitCode !== 0 || !result.stdout) return [];
  const paths = /* @__PURE__ */ new Set();
  for (const token of splitNul(result.stdout)) {
    const tab = token.indexOf("	");
    if (tab < 0) continue;
    const path = token.slice(tab + 1);
    if (path) paths.add(path);
  }
  return [...paths].sort();
}
async function restoreStashAfterRollback(sha, options) {
  const withIndex = await gitExec(["stash", "apply", "--index", sha], options);
  if (withIndex.exitCode === 0) {
    await dropStashBySha(sha, options);
    return true;
  }
  const plain = await gitExec(["stash", "apply", sha], options);
  if (plain.exitCode === 0) {
    await dropStashBySha(sha, options);
    return true;
  }
  return false;
}
async function rollbackCheckoutFailure(originalBranch, stashSha, options) {
  const current = await resolveCurrentBranch(options);
  if (current !== originalBranch) {
    const back = await gitExec(["checkout", originalBranch], options);
    if (back.exitCode !== 0) {
      await gitExec(["reset", "--hard", "HEAD"], options);
      await gitExec(["checkout", originalBranch], options);
    }
  }
  return restoreStashAfterRollback(stashSha, options);
}
async function rollbackApplyFailure(originalBranch, stashSha, options) {
  await gitExec(["reset", "--hard", "HEAD"], options);
  const current = await resolveCurrentBranch(options);
  if (current !== originalBranch) {
    const back = await gitExec(["checkout", originalBranch], options);
    if (back.exitCode !== 0) {
      await gitExec(["reset", "--hard", "HEAD"], options);
      await gitExec(["checkout", originalBranch], options);
    }
  }
  return restoreStashAfterRollback(stashSha, options);
}
async function getChangedPaths(from, to, options) {
  const result = await gitExec(
    ["diff", "--name-only", "--no-renames", "-z", from, to],
    options
  );
  if (result.exitCode !== 0) return null;
  return new Set(splitNul(result.stdout));
}
function pathsOverlap(a, b) {
  for (const path of a) {
    if (b.has(path)) return true;
  }
  return false;
}
async function findUntrackedCollisions(target, untracked, options) {
  if (untracked.length === 0) return [];
  const tree = await gitExecStrict(["ls-tree", "-r", "--name-only", "-z", target], options);
  const untrackedSet = new Set(untracked);
  const untrackedDirs = /* @__PURE__ */ new Set();
  for (const path of untracked) {
    let slash = path.indexOf("/");
    while (slash > 0) {
      untrackedDirs.add(path.slice(0, slash));
      slash = path.indexOf("/", slash + 1);
    }
  }
  const collisions = /* @__PURE__ */ new Set();
  for (const targetPath of splitNul(tree.stdout)) {
    if (untrackedSet.has(targetPath) || untrackedDirs.has(targetPath)) {
      collisions.add(targetPath);
      continue;
    }
    let slash = targetPath.indexOf("/");
    while (slash > 0) {
      const ancestor = targetPath.slice(0, slash);
      if (untrackedSet.has(ancestor)) {
        collisions.add(ancestor);
        break;
      }
      slash = targetPath.indexOf("/", slash + 1);
    }
  }
  return [...collisions].sort();
}
function createStashMarker() {
  return `${STASH_MARKER_PREFIX}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
async function checkoutSmart(branch, options) {
  const verify = await gitExec(["rev-parse", "--verify", "--quiet", `${branch}^{commit}`], options);
  if (verify.exitCode !== 0) {
    throw new Error(`\u76EE\u6807\u5206\u652F\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u5207\u6362\u5230 ${branch}`);
  }
  const snapshot = await inspectWorktree(options);
  if (snapshot.unmerged) {
    throw new Error("\u5F53\u524D\u5B58\u5728\u672A\u89E3\u51B3\u7684\u5408\u5E76\u51B2\u7A81\uFF0C\u8BF7\u5148\u89E3\u51B3\u51B2\u7A81\u540E\u518D\u5207\u6362\u5206\u652F");
  }
  if (await refExists("MERGE_HEAD", options) || await isRebasing(options) || await refExists("CHERRY_PICK_HEAD", options) || await refExists("REVERT_HEAD", options)) {
    throw new Error("\u5F53\u524D\u6B63\u5728\u8FDB\u884C\u5408\u5E76\u3001\u53D8\u57FA\u3001\u9074\u9009\u6216\u8FD8\u539F\u64CD\u4F5C\uFF0C\u8BF7\u5148\u5B8C\u6210\u6216\u4E2D\u6B62\u540E\u518D\u5207\u6362\u5206\u652F");
  }
  if (snapshot.untracked.length > 0) {
    const collisions = await findUntrackedCollisions(branch, snapshot.untracked, options);
    if (collisions.length > 0) {
      throw new Error(
        `\u76EE\u6807\u5206\u652F ${branch} \u4F1A\u8986\u76D6\u672A\u8DDF\u8E2A\u7684\u672C\u5730\u6587\u4EF6\uFF1A${collisions.join(", ")}\u3002\u8BF7\u5148\u79FB\u52A8\u6216\u5220\u9664\u8FD9\u4E9B\u6587\u4EF6\u540E\u518D\u5207\u6362\u5206\u652F`
      );
    }
  }
  const originalBranch = await resolveCurrentBranch(options);
  if (!snapshot.trackedChanged) {
    await gitExecStrict(["checkout", branch], options);
    return { conflicts: [], stashed: false };
  }
  const targetChanged = await getChangedPaths("HEAD", branch, options);
  const marker = createStashMarker();
  const pushed = await gitExec(["stash", "push", "-m", marker], options);
  if (pushed.exitCode !== 0) {
    throw new Error(`\u6682\u5B58\u5DE5\u4F5C\u533A\u6539\u52A8\u5931\u8D25: ${pushed.stderr.trim() || pushed.stdout.trim()}`);
  }
  const stashSha = await findStashByMarker(marker, options);
  if (!stashSha) {
    throw new Error("\u6682\u5B58\u5DE5\u4F5C\u533A\u6539\u52A8\u5931\u8D25\uFF1A\u672A\u627E\u5230\u672C\u6B21\u521B\u5EFA\u7684 stash \u6761\u76EE");
  }
  const checkoutResult = await gitExec(["checkout", branch], options);
  if (checkoutResult.exitCode !== 0) {
    const detail2 = checkoutResult.stderr.trim() || checkoutResult.stdout.trim();
    const restored2 = await rollbackCheckoutFailure(originalBranch, stashSha, options);
    if (restored2) {
      throw new Error(`\u65E0\u6CD5\u5207\u6362\u5230\u5206\u652F ${branch}\uFF0C\u5DF2\u4FDD\u7559\u539F\u5206\u652F ${originalBranch} \u7684\u5DE5\u4F5C\u533A\u6539\u52A8: ${detail2}`);
    }
    throw new Error(
      `\u65E0\u6CD5\u5207\u6362\u5230\u5206\u652F ${branch}\uFF0C\u4E14\u5DE5\u4F5C\u533A\u6539\u52A8\u672A\u80FD\u81EA\u52A8\u6062\u590D\uFF0C\u5DF2\u5B89\u5168\u4FDD\u5B58\u5728 stash\uFF08${stashSha}\uFF09\u4E2D: ${detail2}`
    );
  }
  const stashChanged = await getChangedPaths(`${stashSha}^1`, stashSha, options);
  const canRestoreIndex = Boolean(
    targetChanged && stashChanged && !pathsOverlap(targetChanged, stashChanged)
  );
  let indexedError = "";
  if (canRestoreIndex) {
    const indexed = await gitExec(["stash", "apply", "--index", stashSha], options);
    if (indexed.exitCode === 0) {
      const conflicts2 = await getUnmergedPaths(options);
      if (conflicts2.length === 0) {
        await dropStashBySha(stashSha, options);
        return { conflicts: [], stashed: true };
      }
      return { conflicts: conflicts2, stashed: true, stashRef: stashSha };
    }
    indexedError = indexed.stderr.trim();
  }
  const plain = await gitExec(["stash", "apply", stashSha], options);
  const conflicts = await getUnmergedPaths(options);
  if (conflicts.length > 0) {
    return { conflicts, stashed: true, stashRef: stashSha };
  }
  if (plain.exitCode === 0) {
    await dropStashBySha(stashSha, options);
    return { conflicts: [], stashed: true };
  }
  const detail = plain.stderr.trim() || indexedError || "stash \u6062\u590D\u5931\u8D25";
  const restored = await rollbackApplyFailure(originalBranch, stashSha, options);
  if (restored) {
    throw new Error(`\u667A\u80FD\u7B7E\u51FA\u5230 ${branch} \u5931\u8D25\uFF0C\u5DF2\u6062\u590D\u5230\u539F\u5206\u652F ${originalBranch}: ${detail}`);
  }
  throw new Error(
    `\u667A\u80FD\u7B7E\u51FA\u5230 ${branch} \u5931\u8D25\uFF0C\u5DF2\u56DE\u5230\u539F\u5206\u652F ${originalBranch}\uFF0C\u4F46\u5DE5\u4F5C\u533A\u6539\u52A8\u672A\u80FD\u81EA\u52A8\u6062\u590D\uFF0C\u5DF2\u5B89\u5168\u4FDD\u5B58\u5728 stash\uFF08${stashSha}\uFF09\u4E2D: ${detail}`
  );
}
async function listTags(options) {
  const result = await gitExec(
    ["for-each-ref", "--format=%(refname:short)%09%(objectname)%09%(*objectname)", "refs/tags"],
    options
  );
  if (result.exitCode !== 0) return [];
  const tags = [];
  for (const line of result.stdout.split("\n")) {
    if (!line) continue;
    const [name, objectName, deref] = line.split("	");
    if (!name) continue;
    const commit2 = deref && deref.trim() || (objectName ?? "").trim();
    if (commit2) tags.push({ name, commit: commit2 });
  }
  return tags;
}
async function createTag(name, commit2, options) {
  const tag = name.trim();
  if (!tag) throw new Error("Tag name is required.");
  if (tag.startsWith("-")) throw new Error("Invalid tag name.");
  await gitExecStrict(["check-ref-format", `refs/tags/${tag}`], options);
  await gitExecStrict(["tag", tag, commit2], options);
}
async function deleteTag(name, options) {
  const tag = name.trim();
  if (!tag) throw new Error("Tag name is required.");
  if (tag.startsWith("-")) throw new Error("Invalid tag name.");
  await gitExecStrict(["check-ref-format", `refs/tags/${tag}`], options);
  await gitExecStrict(["tag", "-d", tag], options);
}
async function checkoutTag(name, options) {
  const tag = name.trim();
  if (!tag) throw new Error("Tag name is required.");
  if (tag.startsWith("-")) throw new Error("Invalid tag name.");
  await gitExecStrict(["check-ref-format", `refs/tags/${tag}`], options);
  await gitExecStrict(["checkout", tag], options);
}
function assertRepoRelativePath(path) {
  if (!path) {
    throw new Error("\u6587\u4EF6\u8DEF\u5F84\u4E0D\u80FD\u4E3A\u7A7A");
  }
  if (path.startsWith("-")) {
    throw new Error(`\u6587\u4EF6\u8DEF\u5F84\u4E0D\u80FD\u4EE5 - \u5F00\u5934: ${path}`);
  }
  if (path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(path)) {
    throw new Error(`\u6587\u4EF6\u8DEF\u5F84\u5FC5\u987B\u662F\u4ED3\u5E93\u5185\u76F8\u5BF9\u8DEF\u5F84: ${path}`);
  }
  if (path.includes("\0") || path.includes("\\")) {
    throw new Error(`\u6587\u4EF6\u8DEF\u5F84\u5305\u542B\u975E\u6CD5\u5B57\u7B26: ${path}`);
  }
  if (path.split("/").includes("..")) {
    throw new Error(`\u6587\u4EF6\u8DEF\u5F84\u4E0D\u80FD\u5305\u542B .. \u6BB5: ${path}`);
  }
}
function assertSafeRevision(revision) {
  if (!revision) {
    throw new Error("\u7248\u672C\u53F7\u4E0D\u80FD\u4E3A\u7A7A");
  }
  if (revision.startsWith("-") || /[\s\0:]/.test(revision)) {
    throw new Error(`\u7248\u672C\u53F7\u4E0D\u5408\u6CD5: ${revision}`);
  }
}
async function getFileContentAtRevision(path, revision, options) {
  assertRepoRelativePath(path);
  assertSafeRevision(revision);
  const result = await gitExec(["show", `${revision}:${path}`], { ...options, rawOutput: true });
  if (result.exitCode !== 0) {
    throw new GitError(`\u8BFB\u53D6 ${revision}:${path} \u5931\u8D25: ${result.stderr}`, result);
  }
  return { content: result.stdout, binary: result.stdout.includes("\0") };
}
async function checkoutFileFromRevision(path, revision, options) {
  assertRepoRelativePath(path);
  assertSafeRevision(revision);
  await gitExecStrict(["checkout", revision, "--", path], options);
}
async function pathExistsAtRevision(path, revision, options) {
  assertRepoRelativePath(path);
  assertSafeRevision(revision);
  const result = await gitExec(["cat-file", "-e", `${revision}:${path}`], options);
  return result.exitCode === 0;
}
async function getCommitParent(hash, options) {
  assertSafeRevision(hash);
  const result = await gitExec(["rev-list", "--parents", "-n", "1", hash], options);
  if (result.exitCode !== 0) {
    throw new GitError(`\u8BFB\u53D6\u63D0\u4EA4\u7236\u63D0\u4EA4\u5931\u8D25: ${result.stderr}`, result);
  }
  return result.stdout.split(/\s+/).filter(Boolean)[1] ?? "";
}
async function removeTrackedFile(path, options) {
  assertRepoRelativePath(path);
  await gitExecStrict(["rm", "-f", "--", path], options);
}
async function applyPatchToWorktree(patch, options) {
  if (!patch.trim()) {
    throw new Error("\u8865\u4E01\u5185\u5BB9\u4E3A\u7A7A\uFF0C\u65E0\u6CD5\u5E94\u7528");
  }
  const patchPath = (0, import_path3.join)((0, import_os2.tmpdir)(), `git-manage-${process.pid}-${(0, import_crypto.randomUUID)()}.patch`);
  await (0, import_promises2.writeFile)(patchPath, patch.endsWith("\n") ? patch : `${patch}
`, "utf8");
  try {
    await gitExecStrict(["apply", "--whitespace=nowarn", patchPath], options);
  } finally {
    await (0, import_promises2.unlink)(patchPath).catch(() => {
    });
  }
}
function editorCommand(scriptPath) {
  return `"${process.execPath}" "${scriptPath}"`;
}
function sequenceEditorScript(targetHash, action) {
  return `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.argv[2];
const target = ${JSON.stringify(targetHash)};
const action = ${JSON.stringify(action)};
const lines = readFileSync(file, 'utf8').split('\\n');
const pattern = /^(pick|p|reword|r|edit|e|squash|s|fixup|f|drop|d)\\s+([0-9a-fA-F]+)\\b/;
let done = false;
for (let i = 0; i < lines.length; i++) {
  const matched = pattern.exec(lines[i]);
  if (!matched || matched[2].length < 4) continue;
  if (!done && target.startsWith(matched[2].toLowerCase())) {
    lines[i] = lines[i].replace(/^\\S+/, action);
    done = true;
  }
}
if (!done) {
  process.stderr.write('target commit not found in rebase todo list\\n');
  process.exit(1);
}
writeFileSync(file, lines.join('\\n'));
`;
}
function rebaseArgs(hash, isRoot = false) {
  return [
    "-c",
    "core.abbrev=40",
    "-c",
    "rebase.abbreviateCommands=false",
    "rebase",
    "-i",
    ...isRoot ? ["--root"] : [`${hash}^`]
  ];
}
async function resolveCommitHash(hash, options) {
  assertSafeRevision(hash);
  const result = await gitExec(["rev-parse", "--verify", `${hash}^{commit}`], options);
  const full = result.stdout.trim();
  if (result.exitCode !== 0 || !full) {
    throw new Error(`\u63D0\u4EA4\u4E0D\u5B58\u5728: ${hash}`);
  }
  return full;
}
async function parentCount(fullHash, options) {
  const result = await gitExec(["rev-list", "--parents", "-n", "1", fullHash], options);
  if (result.exitCode !== 0) return 0;
  return Math.max(0, result.stdout.trim().split(/\s+/).filter(Boolean).length - 1);
}
async function assertSafeForRebase(fullHash, options) {
  const ancestor = await gitExec(["merge-base", "--is-ancestor", fullHash, "HEAD"], options);
  if (ancestor.exitCode !== 0) {
    throw new Error("\u53EA\u80FD\u7F16\u8F91\u5F53\u524D\u5206\u652F\u5386\u53F2\u4E2D\u7684\u63D0\u4EA4\uFF1B\u8BF7\u5148\u5207\u6362\u5230\u5305\u542B\u8BE5\u63D0\u4EA4\u7684\u5206\u652F");
  }
  const parents = await parentCount(fullHash, options);
  if (parents > 1) {
    throw new Error("\u65E0\u6CD5\u6539\u5199\u6216\u5220\u9664\u5408\u5E76\u63D0\u4EA4\uFF0C\u8BF7\u4F7F\u7528 Reset \u6307\u5B9A\u7236\u63D0\u4EA4");
  }
  const isRoot = parents === 0;
  const mergeRange = isRoot ? "HEAD" : `${fullHash}^..HEAD`;
  const merges = await gitExec(["rev-list", "--merges", mergeRange], options);
  if (merges.exitCode !== 0) {
    throw new Error("\u65E0\u6CD5\u68C0\u67E5\u5F53\u524D\u5206\u652F\u5386\u53F2\uFF0C\u64CD\u4F5C\u5DF2\u53D6\u6D88");
  }
  if (merges.stdout.trim()) {
    throw new Error("\u8BE5\u63D0\u4EA4\u4E4B\u540E\u7684\u5386\u53F2\u5305\u542B\u5408\u5E76\u63D0\u4EA4\uFF0C\u65E0\u6CD5\u81EA\u52A8 rebase\uFF1B\u8BF7\u624B\u52A8\u5904\u7406");
  }
  return isRoot;
}
async function runInteractiveRebase(args, options) {
  try {
    await gitExecStrict(args, options);
  } catch (error) {
    await gitExec(["rebase", "--abort"], options);
    throw error;
  }
}
async function isWorkingTreeClean(options) {
  const result = await gitExec("status --porcelain=v1", options);
  return result.stdout.trim() === "";
}
async function assertWorkingTreeClean(options) {
  if (await isWorkingTreeClean(options)) return;
  throw new Error("\u5DE5\u4F5C\u533A\u6709\u672A\u63D0\u4EA4\u7684\u6539\u52A8\uFF0C\u8BF7\u5148\u63D0\u4EA4\u6216\u6682\u5B58\u540E\u518D\u7F16\u8F91/\u5220\u9664\u63D0\u4EA4");
}
async function isHeadCommit(hash, options) {
  const result = await gitExec("rev-parse HEAD", options);
  if (result.exitCode !== 0) return false;
  const head = result.stdout.trim();
  if (head === hash) return true;
  try {
    return await resolveCommitHash(hash, options) === head;
  } catch {
    return false;
  }
}
async function isMergeCommit(hash, options) {
  try {
    const full = await resolveCommitHash(hash, options);
    return await parentCount(full, options) > 1;
  } catch {
    return false;
  }
}
async function withTempDir(fn) {
  const dir = await (0, import_promises.mkdtemp)((0, import_path2.join)((0, import_os.tmpdir)(), "git-manage-rebase-"));
  try {
    return await fn(dir);
  } finally {
    await (0, import_promises.rm)(dir, { recursive: true, force: true }).catch(() => {
    });
  }
}
async function uncommitHead(hash, options) {
  await assertWorkingTreeClean(options);
  const fullHash = await resolveCommitHash(hash, options);
  if (!await isHeadCommit(fullHash, options)) {
    throw new Error("\u53EA\u80FD\u64A4\u9500\u5F53\u524D\u5206\u652F\u7684\u6700\u65B0\u63D0\u4EA4\uFF1B\u8BF7\u5148\u5207\u6362\u5230\u5305\u542B\u8BE5\u63D0\u4EA4\u7684\u5206\u652F");
  }
  if (await isMergeCommit(fullHash, options)) {
    throw new Error("\u65E0\u6CD5\u64A4\u9500\u5408\u5E76\u63D0\u4EA4\uFF0C\u8BF7\u4F7F\u7528 Reset \u6307\u5B9A\u7236\u63D0\u4EA4");
  }
  if (await parentCount(fullHash, options) === 0) {
    throw new Error("\u65E0\u6CD5\u64A4\u9500\u6839\u63D0\u4EA4\uFF1A\u5B83\u6CA1\u6709\u7236\u63D0\u4EA4\u53EF\u56DE\u9000\uFF08\u53EF\u4F7F\u7528\u4EA4\u4E92\u5F0F\u53D8\u57FA\u4FEE\u6539\u63D0\u4EA4\u4FE1\u606F\uFF09");
  }
  await gitExecStrict(["reset", "--soft", `${fullHash}^`], options);
}
async function rewordCommit(hash, message, options) {
  await assertWorkingTreeClean(options);
  const fullHash = await resolveCommitHash(hash, options);
  if (await isHeadCommit(fullHash, options)) {
    await gitExecStrict(["commit", "--amend", "-m", message], options);
    return;
  }
  const isRoot = await assertSafeForRebase(fullHash, options);
  await withTempDir(async (dir) => {
    const sequenceScript = (0, import_path2.join)(dir, "sequence-editor.mjs");
    await (0, import_promises.writeFile)(sequenceScript, sequenceEditorScript(fullHash, "reword"), { mode: 493 });
    const messageFile = (0, import_path2.join)(dir, "message.txt");
    await (0, import_promises.writeFile)(messageFile, message, "utf8");
    const editorScript = (0, import_path2.join)(dir, "editor.mjs");
    await (0, import_promises.writeFile)(
      editorScript,
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(process.argv[2], readFileSync(${JSON.stringify(messageFile)}, 'utf8'));
`,
      { mode: 493 }
    );
    await runInteractiveRebase(rebaseArgs(fullHash, isRoot), {
      ...options,
      env: {
        ...options.env,
        GIT_SEQUENCE_EDITOR: editorCommand(sequenceScript),
        GIT_EDITOR: editorCommand(editorScript)
      }
    });
  });
}
async function dropCommit(hash, options) {
  await assertWorkingTreeClean(options);
  const fullHash = await resolveCommitHash(hash, options);
  if (await isHeadCommit(fullHash, options)) {
    if (await parentCount(fullHash, options) === 0) {
      throw new Error("\u65E0\u6CD5\u5220\u9664\u4ED3\u5E93\u7684\u6839\u63D0\u4EA4");
    }
    if (await isMergeCommit(fullHash, options)) {
      throw new Error("\u65E0\u6CD5\u5220\u9664\u5408\u5E76\u63D0\u4EA4\uFF0C\u8BF7\u4F7F\u7528 Reset \u6307\u5B9A\u7236\u63D0\u4EA4");
    }
    await gitExecStrict(["reset", "--soft", "HEAD~1"], options);
    return;
  }
  const isRoot = await assertSafeForRebase(fullHash, options);
  await withTempDir(async (dir) => {
    const sequenceScript = (0, import_path2.join)(dir, "sequence-editor.mjs");
    await (0, import_promises.writeFile)(sequenceScript, sequenceEditorScript(fullHash, "drop"), { mode: 493 });
    await runInteractiveRebase(rebaseArgs(fullHash, isRoot), {
      ...options,
      env: {
        ...options.env,
        GIT_SEQUENCE_EDITOR: editorCommand(sequenceScript)
      }
    });
  });
}
async function pushUpToCommit(hash, branch, options) {
  assertSafeRevision(hash);
  assertSafeRevision(branch);
  const ancestorCheck = await gitExec(
    ["merge-base", "--is-ancestor", hash, branch],
    options
  );
  if (ancestorCheck.exitCode !== 0) {
    throw new Error(`\u63D0\u4EA4 ${hash.slice(0, 7)} \u4E0D\u5728\u5206\u652F ${branch} \u7684\u5386\u53F2\u4E2D`);
  }
  let remote;
  let remoteBranch = branch;
  const upstream = await getBranchUpstream(branch, options);
  if (upstream) {
    remote = upstream.remote;
    remoteBranch = upstream.branch;
  } else {
    const remotesResult = await gitExec(["remote"], options);
    const remotes = remotesResult.stdout.split("\n").map((name) => name.trim()).filter(Boolean);
    remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : void 0;
    if (!remote) {
      throw new Error("\u5F53\u524D\u5206\u652F\u672A\u914D\u7F6E\u4E0A\u6E38\u4E14\u65E0\u6CD5\u786E\u5B9A\u63A8\u9001\u7684\u8FDC\u7A0B\u4ED3\u5E93\uFF0C\u8BF7\u5148\u914D\u7F6E upstream");
    }
  }
  await gitExecStrict(["push", remote, `${branch}:${remoteBranch}`], options);
  return `${branch} -> ${remote}/${remoteBranch}`;
}
async function resetToCommit(hash, mode, options) {
  if (mode !== "soft" && mode !== "mixed" && mode !== "hard") {
    throw new Error(`\u4E0D\u652F\u6301\u7684 reset \u6A21\u5F0F: ${String(mode)}`);
  }
  const fullHash = await resolveCommitHash(hash, options);
  await gitExecStrict(["reset", `--${mode}`, fullHash], options);
}
async function cherryPickCommit(hash, options) {
  const fullHash = await resolveCommitHash(hash, options);
  await gitExecStrict(["cherry-pick", fullHash], options);
}
async function revertCommit(hash, options) {
  const fullHash = await resolveCommitHash(hash, options);
  await gitExecStrict(["revert", "--no-edit", fullHash], options);
}
function parseFileStatus(indexStatus, worktreeStatus) {
  const unmerged = indexStatus === "U" || worktreeStatus === "U" || indexStatus === "A" && worktreeStatus === "A" || indexStatus === "D" && worktreeStatus === "D";
  if (unmerged) return "conflicted";
  if (indexStatus === "R" || indexStatus === "C" || worktreeStatus === "R" || worktreeStatus === "C") {
    return "renamed";
  }
  if (indexStatus === "D" || worktreeStatus === "D") return "deleted";
  if (indexStatus === "A" || worktreeStatus === "?") return "added";
  if (indexStatus === "M" || worktreeStatus === "M") return "modified";
  return "modified";
}
async function getStatus(options) {
  const currentBranch = await getCurrentBranchName(options);
  const result = await gitExec(["status", "--porcelain=v1", "-z"], options);
  if (result.exitCode !== 0) {
    return {
      currentBranch,
      changes: [],
      hasChanges: false,
      hasUnstagedChanges: false,
      hasStagedChanges: false
    };
  }
  const changes = [];
  let hasUnstagedChanges = false;
  let hasStagedChanges = false;
  const entries = splitNul(result.stdout);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry.trim()) continue;
    const indexStatus = entry[0];
    const worktreeStatus = entry[1];
    const path = entry.slice(3);
    if (!path) continue;
    let oldPath;
    if (indexStatus === "R" || indexStatus === "C" || worktreeStatus === "R" || worktreeStatus === "C") {
      oldPath = entries[i + 1] || void 0;
      i += 1;
    }
    const staged = indexStatus !== " " && indexStatus !== "?";
    const status = parseFileStatus(indexStatus, worktreeStatus);
    if (staged) hasStagedChanges = true;
    if (worktreeStatus !== " " && worktreeStatus !== "?") hasUnstagedChanges = true;
    changes.push({
      path,
      status,
      staged,
      ...oldPath ? { oldPath } : {}
    });
  }
  return {
    currentBranch,
    changes,
    hasChanges: changes.length > 0,
    hasUnstagedChanges,
    hasStagedChanges
  };
}
async function getCurrentBranchName(options) {
  return resolveCurrentBranch(options);
}
function literalPathspecs(paths) {
  return paths.map((path) => `:(literal)${path}`);
}
async function add(paths, options) {
  if (paths.length === 0) return;
  await gitExecStrict(["add", "--", ...literalPathspecs(paths)], options);
}
async function addAll(options) {
  await gitExecStrict("add -A", options);
}
async function unstage(paths, options) {
  if (paths.length === 0) return;
  const resetResult = await gitExec(["reset", "--quiet", "HEAD", "--", ...literalPathspecs(paths)], options);
  if (resetResult.exitCode === 0) return;
  await gitExecStrict(["rm", "--cached", "-r", "--", ...literalPathspecs(paths)], options);
}
async function unstageAll(options) {
  const resetResult = await gitExec(["reset", "--quiet", "HEAD"], options);
  if (resetResult.exitCode === 0) return;
  await gitExecStrict(["rm", "--cached", "-r", "--", "."], options);
}
async function discardFiles(paths, options) {
  if (paths.length === 0) return;
  const status = await gitExec(["status", "--porcelain=v1", "-z", "-uall"], options);
  const wanted = new Set(paths);
  const tracked = /* @__PURE__ */ new Set();
  const untracked = /* @__PURE__ */ new Set();
  const tokens = status.stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry.trim()) continue;
    const x = entry[0];
    const y = entry[1];
    const path = entry.slice(3);
    if (!path) continue;
    if (x === "R" || x === "C" || y === "R" || y === "C") i += 1;
    if (!wanted.has(path)) continue;
    if (x === "?" && y === "?") untracked.add(path);
    else if (y !== " ") tracked.add(path);
  }
  if (tracked.size > 0) {
    await gitExecStrict(["checkout", "--", ...[...tracked].map((path) => `:(literal)${path}`)], options);
  }
  if (untracked.size > 0) {
    await gitExecStrict(["clean", "-f", "--", ...[...untracked].map((path) => `:(literal)${path}`)], options);
  }
}
async function createCommit(input, options) {
  const subject = input.subject.trim();
  if (!subject) throw new Error("\u63D0\u4EA4\u4FE1\u606F\u4E0D\u80FD\u4E3A\u7A7A");
  const args = ["commit", "-m", subject];
  const body = input.body?.trim();
  if (body) args.push("-m", body);
  if (input.amend) args.push("--amend");
  await gitExecStrict(args, options);
  const head = await gitExec(["rev-parse", "HEAD"], options);
  return head.stdout.trim();
}
async function stash(options, message) {
  await gitExecStrict(message ? ["stash", "push", "-m", message] : ["stash", "push"], options);
}
function withWhitespace(args, ignoreWhitespace) {
  if (!ignoreWhitespace) return args;
  return [args[0], "-w", ...args.slice(1)];
}
function parseDiffLine(line, lineType, newLineNum, oldLineNum) {
  return {
    type: lineType,
    content: line.substring(1),
    newLine: lineType !== "delete" ? newLineNum : void 0,
    oldLine: lineType !== "add" ? oldLineNum : void 0
  };
}
function parseUnifiedDiff(diffOutput) {
  const lines = [];
  let newLineNum = 0;
  let oldLineNum = 0;
  let inHunk = false;
  let oldRemaining = 0;
  let newRemaining = 0;
  for (const line of diffOutput.split("\n")) {
    if (line.startsWith("@@")) {
      const match = line.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (match) {
        oldLineNum = parseInt(match[1], 10) - 1;
        newLineNum = parseInt(match[3], 10) - 1;
        oldRemaining = match[2] === void 0 ? 1 : parseInt(match[2], 10);
        newRemaining = match[4] === void 0 ? 1 : parseInt(match[4], 10);
        inHunk = oldRemaining > 0 || newRemaining > 0;
      }
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("\\")) continue;
    if (line.startsWith("+")) {
      newLineNum++;
      lines.push(parseDiffLine(line, "add", newLineNum, oldLineNum));
      newRemaining -= 1;
    } else if (line.startsWith("-")) {
      oldLineNum++;
      lines.push(parseDiffLine(line, "delete", newLineNum, oldLineNum));
      oldRemaining -= 1;
    } else if (line.startsWith(" ")) {
      newLineNum++;
      oldLineNum++;
      lines.push(parseDiffLine(line, "context", newLineNum, oldLineNum));
      oldRemaining -= 1;
      newRemaining -= 1;
    } else {
      continue;
    }
    if (oldRemaining <= 0 && newRemaining <= 0) {
      inHunk = false;
    }
  }
  return lines;
}
function detectFileStatus(body) {
  if (/^new file mode /m.test(body)) return "added";
  if (/^deleted file mode /m.test(body)) return "deleted";
  if (/^rename from /m.test(body)) return "renamed";
  if (/^copy from /m.test(body)) return "copied";
  return "modified";
}
function detectOldPath(body) {
  const matched = /^(?:rename|copy) from (.+)$/m.exec(body);
  return matched ? unquoteGitPath(matched[1]) : void 0;
}
function isBinaryPatch(body) {
  return /^Binary files .* differ\r?$/m.test(body) || /^GIT binary patch\r?$/m.test(body);
}
function parseFilePatch(path, patch) {
  const lines = parseUnifiedDiff(patch);
  const status = detectFileStatus(patch);
  const binary = isBinaryPatch(patch);
  return {
    path,
    status,
    ...status === "renamed" || status === "copied" ? { oldPath: detectOldPath(patch) } : {},
    additions: lines.filter((line) => line.type === "add").length,
    deletions: lines.filter((line) => line.type === "delete").length,
    lines,
    ...binary ? { binary: true } : {}
  };
}
function toFileDiffs(output, stats) {
  return parsePatchSections(output).map((section, index) => {
    const path = stats[index]?.path ?? section.path;
    return parseFilePatch(path, section.body);
  });
}
function parseNumstat(output) {
  const tokens = output.split("\0");
  const stats = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const matched = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(token);
    if (!matched) continue;
    const binary = matched[1] === "-";
    const additions = binary ? 0 : Number(matched[1]);
    const deletions = matched[2] === "-" ? 0 : Number(matched[2]);
    let path = matched[3];
    if (path === "") {
      path = tokens[i + 2] ?? "";
      i += 2;
    }
    if (path) stats.push({ path, additions, deletions, binary });
  }
  return stats;
}
async function getDiffFileStats(args, options, ignoreWhitespace = false) {
  const result = await gitExec(
    [...withWhitespace(args, ignoreWhitespace), "--numstat", "-z"],
    { ...options, rawOutput: true }
  );
  return result.stdout ? parseNumstat(result.stdout) : [];
}
async function diffFiles(patchArgs, statsArgs, options, ignoreWhitespace = false) {
  const [patch, stats] = await Promise.all([
    gitExec(withWhitespace(patchArgs, ignoreWhitespace), { ...options, rawOutput: true }),
    getDiffFileStats(statsArgs, options, ignoreWhitespace)
  ]);
  if (!patch.stdout) return [];
  return toFileDiffs(patch.stdout, stats);
}
async function getFileDiff(path, options, ignoreWhitespace = false) {
  const result = await gitExec(
    withWhitespace(["diff", "--", path], ignoreWhitespace),
    { ...options, rawOutput: true }
  );
  return parseFilePatch(path, result.stdout);
}
async function findStagedRenameSource(path, options) {
  const result = await gitExec(["status", "--porcelain=v1", "-z", "-uall"], options);
  if (result.exitCode !== 0) return void 0;
  const tokens = result.stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry.trim()) continue;
    const x = entry[0];
    const y = entry[1];
    const entryPath = entry.slice(3);
    if (!entryPath) continue;
    if (x !== "R" && x !== "C" && y !== "R" && y !== "C") continue;
    const oldPath = tokens[i + 1] ?? void 0;
    i += 1;
    if (entryPath === path && oldPath) return oldPath;
  }
  return void 0;
}
async function getStagedFileDiff(path, options, oldPathHint, ignoreWhitespace = false) {
  assertRepoRelativePath(path);
  const result = await gitExec(
    withWhitespace(["diff", "--cached", "--", path], ignoreWhitespace),
    { ...options, rawOutput: true }
  );
  const diff = parseFilePatch(path, result.stdout);
  if (diff.status !== "added") return diff;
  let oldPath;
  if (oldPathHint) {
    assertRepoRelativePath(oldPathHint);
    oldPath = oldPathHint;
  } else {
    oldPath = await findStagedRenameSource(path, options);
  }
  if (!oldPath) return diff;
  const renameResult = await gitExec(
    withWhitespace(["diff", "--cached", "--", oldPath, path], ignoreWhitespace),
    { ...options, rawOutput: true }
  );
  return parseFilePatch(path, renameResult.stdout);
}
async function getCommitDiff(from, to, options, ignoreWhitespace = false) {
  if (!from) {
    if (!to) return [];
    return diffFiles(
      ["show", "--format=", "--patch", to],
      ["show", "--format=", to],
      options,
      ignoreWhitespace
    );
  }
  const args = to ? ["diff", from, to] : ["diff", from];
  return diffFiles(args, args, options, ignoreWhitespace);
}
async function getFileDiffBetween(path, from, to, options, oldPath, ignoreWhitespace = false) {
  assertRepoRelativePath(path);
  if (oldPath) assertRepoRelativePath(oldPath);
  if (from) assertSafeRevision(from);
  if (to) assertSafeRevision(to);
  if (!from) {
    if (!to) return { path, additions: 0, deletions: 0, lines: [] };
    const result2 = await gitExec(
      withWhitespace(["show", "--format=", to, "--", ...oldPath ? [oldPath] : [], path], ignoreWhitespace),
      { ...options, rawOutput: true }
    );
    return parseFilePatch(path, result2.stdout);
  }
  const pathArgs = oldPath ? [oldPath, path] : [path];
  const args = to ? ["diff", from, to, "--", ...pathArgs] : ["diff", from, "--", ...pathArgs];
  const result = await gitExec(withWhitespace(args, ignoreWhitespace), { ...options, rawOutput: true });
  return parseFilePatch(path, result.stdout);
}
async function getFilePatch(path, from, to, options, oldPath) {
  assertRepoRelativePath(path);
  if (oldPath) assertRepoRelativePath(oldPath);
  if (from) assertSafeRevision(from);
  if (to) assertSafeRevision(to);
  const rawOptions = { ...options, rawOutput: true };
  if (!from) {
    if (!to) return "";
    const result2 = await gitExec(
      ["show", "--format=", to, "--", ...oldPath ? [oldPath] : [], path],
      rawOptions
    );
    return result2.stdout;
  }
  const pathArgs = oldPath ? [oldPath, path] : [path];
  const args = to ? ["diff", from, to, "--", ...pathArgs] : ["diff", from, "--", ...pathArgs];
  const result = await gitExec(args, rawOptions);
  return result.stdout;
}
async function getBranchDiffFiles(from, to, options, ignoreWhitespace = false) {
  return diffFiles(["diff", `${from}...${to}`], ["diff", `${from}...${to}`], options, ignoreWhitespace);
}
var UNTRACKED_PREVIEW_LIMIT = 1024 * 1024;
var MAX_NUMSTAT_FILES = 300;
function statusFromCode(code) {
  switch (code) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "modified";
    default:
      return "modified";
  }
}
function isConflict(x, y) {
  return x === "U" || y === "U" || x === "A" && y === "A" || x === "D" && y === "D";
}
function splitFixedFields(text, fixedCount) {
  const fields = [];
  let pos = 0;
  for (let i = 0; i < fixedCount; i += 1) {
    const space = text.indexOf(" ", pos);
    if (space < 0) return null;
    fields.push(text.slice(pos, space));
    pos = space + 1;
  }
  fields.push(text.slice(pos));
  return fields;
}
function pushV2Entry(x, y, path, oldPath, parsed) {
  if (!path) return;
  if (isConflict(x, y)) {
    parsed.conflicted.push(path);
    parsed.unstaged.push({ path, status: "conflicted" });
    return;
  }
  if (x !== ".") parsed.staged.push({ path, oldPath, status: statusFromCode(x) });
  if (y !== ".") parsed.unstaged.push({ path, oldPath, status: statusFromCode(y) });
}
function parseStatusV2(output) {
  const parsed = {
    currentBranch: "HEAD",
    hasCommits: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    conflicted: []
  };
  const tokens = output.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    if (token.startsWith("# ")) {
      if (token.startsWith("# branch.oid ")) {
        parsed.hasCommits = token.slice("# branch.oid ".length) !== "(initial)";
      } else if (token.startsWith("# branch.head ")) {
        const head = token.slice("# branch.head ".length);
        parsed.currentBranch = head === "(detached)" ? "HEAD" : head;
      } else if (token.startsWith("# branch.upstream ")) {
        parsed.upstream = token.slice("# branch.upstream ".length).trim() || null;
      } else if (token.startsWith("# branch.ab ")) {
        const match = /^\+(\d+) -(\d+)$/.exec(token.slice("# branch.ab ".length).trim());
        if (match) {
          parsed.ahead = Number(match[1]) || 0;
          parsed.behind = Number(match[2]) || 0;
        }
      }
      continue;
    }
    if (token.startsWith("? ")) {
      parsed.unstaged.push({ path: token.slice(2), status: "untracked" });
      continue;
    }
    if (token.startsWith("! ")) continue;
    if (token.startsWith("1 ")) {
      const fields = splitFixedFields(token.slice(2), 7);
      if (!fields) continue;
      const [xy, , , , , , , path] = fields;
      pushV2Entry(xy[0], xy[1], path, void 0, parsed);
      continue;
    }
    if (token.startsWith("2 ")) {
      const fields = splitFixedFields(token.slice(2), 8);
      if (!fields) continue;
      const [xy, , , , , , , , path] = fields;
      const next = tokens[i + 1] ?? void 0;
      i += 1;
      const old = xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C" ? next : void 0;
      pushV2Entry(xy[0], xy[1], path, old, parsed);
      continue;
    }
    if (token.startsWith("u ")) {
      const fields = splitFixedFields(token.slice(2), 9);
      if (!fields) continue;
      const [xy, , , , , , , , , path] = fields;
      pushV2Entry(xy[0], xy[1], path, void 0, parsed);
    }
  }
  return parsed;
}
function applyNumstat(entries, stats, skipUntracked) {
  if (!stats) return;
  const map = new Map(parseNumstat(stats).map((s) => [s.path, s]));
  for (const entry of entries) {
    if (skipUntracked && entry.status === "untracked") continue;
    const stat = map.get(entry.path);
    if (stat) {
      entry.additions = stat.additions;
      entry.deletions = stat.deletions;
      entry.binary = stat.binary;
    }
  }
}
async function getWorkspaceStatus(options) {
  const [statusResult, remotesResult, operation] = await Promise.all([
    gitExec(["status", "--porcelain=v2", "--branch", "-z", "-uall"], options),
    gitExec("remote", options),
    getOperationState(options)
  ]);
  let parsed;
  if (statusResult.exitCode === 0) {
    parsed = parseStatusV2(statusResult.stdout);
  } else {
    parsed = {
      currentBranch: await resolveCurrentBranch(options),
      hasCommits: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      conflicted: []
    };
  }
  const hasStaged = parsed.staged.length > 0;
  const hasUnstagedTracked = parsed.unstaged.some((entry) => entry.status !== "untracked");
  const trackedCount = parsed.staged.length + parsed.unstaged.filter((entry) => entry.status !== "untracked").length;
  const wantStats = trackedCount > 0 && trackedCount <= MAX_NUMSTAT_FILES;
  if (wantStats) {
    const [stagedStats, unstagedStats] = await Promise.all([
      hasStaged ? gitExec(["diff", "--cached", "--numstat", "-z"], options) : null,
      hasUnstagedTracked ? gitExec(["diff", "--numstat", "-z"], options) : null
    ]);
    if (stagedStats?.stdout) applyNumstat(parsed.staged, stagedStats.stdout, false);
    if (unstagedStats?.stdout) applyNumstat(parsed.unstaged, unstagedStats.stdout, true);
  }
  return {
    ...parsed,
    remotes: remotesResult.stdout.split("\n").map((r) => r.trim()).filter(Boolean),
    operation
  };
}
async function getUntrackedDiff(path, options) {
  assertRepoRelativePath(path);
  const absolute = (0, import_path4.join)(options.cwd, path);
  const linkInfo = await (0, import_promises3.lstat)(absolute);
  if (linkInfo.isSymbolicLink()) {
    const target = await (0, import_promises3.readlink)(absolute).catch(() => "");
    return {
      path,
      status: "untracked",
      additions: 1,
      deletions: 0,
      lines: [{ type: "add", content: `\u7B26\u53F7\u94FE\u63A5 \u2192 ${target}`, newLine: 1 }]
    };
  }
  if (!linkInfo.isFile()) {
    return { path, status: "untracked", additions: 0, deletions: 0, lines: [], binary: true };
  }
  if (linkInfo.size > UNTRACKED_PREVIEW_LIMIT) {
    return { path, status: "untracked", additions: 0, deletions: 0, lines: [], truncated: true };
  }
  const [rootReal, fileReal] = await Promise.all([
    (0, import_promises3.realpath)(options.cwd),
    (0, import_promises3.realpath)(absolute)
  ]);
  const normalize = (value) => process.platform === "win32" ? value.toLowerCase() : value;
  const rootPrefix = `${normalize(rootReal).replace(/[\\/]+$/, "")}${import_path4.sep}`;
  if (normalize(fileReal) !== normalize(rootReal) && !normalize(fileReal).startsWith(rootPrefix)) {
    throw new Error(`\u6587\u4EF6\u8DEF\u5F84\u6307\u5411\u4ED3\u5E93\u5916\uFF0C\u5DF2\u62D2\u7EDD\u8BFB\u53D6: ${path}`);
  }
  const noFollow = import_fs2.constants.O_NOFOLLOW ?? 0;
  let handle;
  try {
    handle = await (0, import_promises3.open)(absolute, import_fs2.constants.O_RDONLY | noFollow);
  } catch (error) {
    const code = error.code;
    if (code === "ELOOP") {
      return {
        path,
        status: "untracked",
        additions: 1,
        deletions: 0,
        lines: [{ type: "add", content: "\u7B26\u53F7\u94FE\u63A5\uFF08\u672A\u5C55\u5F00\uFF09", newLine: 1 }]
      };
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > UNTRACKED_PREVIEW_LIMIT) {
      return { path, status: "untracked", additions: 0, deletions: 0, lines: [], truncated: true };
    }
    const buffer = await handle.readFile();
    if (buffer.byteLength > UNTRACKED_PREVIEW_LIMIT) {
      return { path, status: "untracked", additions: 0, deletions: 0, lines: [], truncated: true };
    }
    if (buffer.includes(0)) {
      return { path, status: "untracked", additions: 0, deletions: 0, lines: [], binary: true };
    }
    const rawLines = buffer.toString("utf8").replace(/\r\n/g, "\n").split("\n");
    if (rawLines[rawLines.length - 1] === "") rawLines.pop();
    return {
      path,
      status: "untracked",
      additions: rawLines.length,
      deletions: 0,
      lines: rawLines.map((content, index) => ({ type: "add", content, newLine: index + 1 }))
    };
  } finally {
    await handle.close();
  }
}
async function getWorkspaceFileDiff(path, section, options, oldPath, ignoreWhitespace = false) {
  assertRepoRelativePath(path);
  if (section === "staged") {
    if (oldPath) assertRepoRelativePath(oldPath);
    return getStagedFileDiff(path, options, oldPath, ignoreWhitespace);
  }
  if (section === "untracked") return getUntrackedDiff(path, options);
  return getFileDiff(path, options, ignoreWhitespace);
}
function parseCommit(raw) {
  const lines = raw.split("\n");
  if (lines.length < 4) return null;
  const hash = lines[0];
  const shortHash = hash.substring(0, 7);
  const message = lines[1];
  const authorName = lines[2];
  const authorEmail = lines[3].replace(/[<>]/g, "");
  const date = lines[4] || "";
  const commitDate = lines[5] || "";
  const parents = lines[6] ? lines[6].split(" ").filter(Boolean) : [];
  return {
    hash,
    shortHash,
    message,
    authorName,
    authorEmail,
    date,
    commitDate,
    parents
  };
}
async function getLog(options = {}, gitOptions) {
  const format = "%H%n%s%n%an%n%ae%n%ai%n%cI%n%P";
  const args = ["log", `--format=${format}`];
  if (options.maxCount) {
    args.push(`--max-count=${options.maxCount}`);
  }
  if (options.skip) {
    args.push(`--skip=${options.skip}`);
  }
  if (options.since) {
    args.push(`--since=${options.since}`);
  }
  if (options.until) {
    args.push(`--until=${options.until}`);
  }
  if (options.branch) {
    args.push(options.branch);
  }
  if (typeof options.path === "string") {
    if (options.path) {
      args.push("--", options.path);
    }
  } else if (Array.isArray(options.path)) {
    const paths = options.path.filter((p) => p !== "");
    if (paths.length > 0) {
      args.push("--", ...paths);
    }
  }
  const result = await gitExec(args, gitOptions);
  if (result.exitCode !== 0) {
    throw new GitError(`Git \u547D\u4EE4\u6267\u884C\u5931\u8D25: ${args.join(" ")}
${result.stderr}`, result);
  }
  if (!result.stdout) {
    return [];
  }
  const commits = [];
  const lines = result.stdout.split("\n");
  const COMMIT_FIELDS = 7;
  for (let i = 0; i < lines.length; i += COMMIT_FIELDS) {
    const block = lines.slice(i, i + COMMIT_FIELDS).join("\n");
    const commit2 = parseCommit(block.trim());
    if (commit2) {
      commits.push(commit2);
    }
  }
  return commits;
}
async function getFileHistoryUpTo(path, revision, maxCount = 50, options) {
  return getLog({ path, branch: revision, maxCount }, options);
}
async function showCommit(hash, options, ignoreWhitespace = false) {
  const format = "%H%n%s%n%an%n%ae%n%ai%n%cI%n%P";
  const result = await gitExec(["show", "-s", `--format=${format}`, hash], options);
  if (!result.stdout) {
    return null;
  }
  const lines = result.stdout.split("\n");
  if (lines.length < 6) return null;
  const commit2 = {
    hash: lines[0],
    shortHash: lines[0].substring(0, 7),
    message: lines[1],
    authorName: lines[2],
    authorEmail: lines[3].replace(/[<>]/g, ""),
    date: lines[4],
    commitDate: lines[5] || void 0,
    parents: lines[6] ? lines[6].split(" ").filter(Boolean) : []
  };
  const diffs = await getCommitDiff(commit2.parents[0] || "", hash, options, ignoreWhitespace);
  return {
    ...commit2,
    diffs
  };
}
async function listTrackedFiles(cwd) {
  const result = await gitExec(["ls-files", "-z"], { cwd });
  if (!result.stdout) {
    return [];
  }
  const files = result.stdout.split("\0").filter((file) => file !== "");
  return files;
}
async function listRemotes(options) {
  const result = await gitExec("remote -v", options);
  if (!result.stdout) {
    return [];
  }
  const remoteMap = /* @__PURE__ */ new Map();
  for (const line of result.stdout.split("\n")) {
    if (!line.trim()) continue;
    const matched = /^(\S+)\s+(.+?)\s+\((fetch|push)\)$/.exec(line);
    if (!matched) continue;
    const name = matched[1];
    const url = matched[2];
    const isPush = matched[3] === "push";
    if (!remoteMap.has(name)) {
      remoteMap.set(name, { name, url });
    }
    if (isPush) {
      remoteMap.get(name).pushUrl = url;
    }
  }
  return Array.from(remoteMap.values());
}
async function listRemoteNames(options) {
  const result = await gitExec(["remote"], options);
  if (result.exitCode !== 0) return [];
  return result.stdout.split("\n").map((name) => name.trim()).filter(Boolean);
}
async function resolveCurrentRemote(options) {
  const remoteNames = await listRemoteNames(options);
  if (remoteNames.length === 0) return null;
  const currentBranch = await resolveCurrentBranch(options);
  if (currentBranch !== "HEAD") {
    try {
      const upstream = await getBranchUpstream(currentBranch, options);
      if (upstream && remoteNames.includes(upstream.remote)) {
        return upstream.remote;
      }
    } catch {
    }
  }
  if (remoteNames.includes("origin")) return "origin";
  if (remoteNames.length === 1) return remoteNames[0];
  return null;
}
async function fetch(options, remote, branch, prune = false) {
  const targetRemote = remote ?? await resolveCurrentRemote(options);
  if (!targetRemote) {
    const remoteNames = await listRemoteNames(options);
    if (remoteNames.length > 1) {
      await gitExecStrict(["fetch", ...prune ? ["--prune"] : [], "--all"], options);
      return;
    }
    throw new Error("no such remote: no remote repository configured");
  }
  const args = [
    "fetch",
    ...prune ? ["--prune"] : [],
    targetRemote,
    ...branch ? [branch] : []
  ];
  await gitExecStrict(args, options);
}
async function pull(options, remote, branch) {
  const args = ["pull", ...remote ? [remote] : [], ...branch ? [branch] : []];
  await gitExecStrict(args, options);
}
async function push(options, remote, branch, setUpstream2 = false) {
  if (setUpstream2 && !branch) throw new Error("\u8BBE\u7F6E upstream \u65F6\u5FC5\u987B\u6307\u5B9A\u5206\u652F");
  let targetRemote = remote;
  if (!targetRemote) {
    if (!branch && !setUpstream2) {
      const currentBranch = await resolveCurrentBranch(options);
      if (currentBranch !== "HEAD") {
        try {
          const upstream = await getBranchUpstream(currentBranch, options);
          if (upstream) {
            await gitExecStrict(["push"], options);
            return;
          }
        } catch {
        }
      }
    }
    targetRemote = await resolveCurrentRemote(options) ?? void 0;
    if (!targetRemote) {
      throw new Error("no such remote: no remote repository configured");
    }
  }
  const args = ["push", ...setUpstream2 ? ["-u"] : [], targetRemote, ...branch ? [branch] : []];
  await gitExecStrict(args, options);
}
async function forcePush(options, remote, branch) {
  let targetRemote = remote;
  if (!targetRemote && !branch) {
    const currentBranch = await resolveCurrentBranch(options);
    if (currentBranch !== "HEAD") {
      try {
        const upstream = await getBranchUpstream(currentBranch, options);
        if (upstream) {
          await gitExecStrict(["push", "--force"], options);
          return;
        }
      } catch {
      }
    }
  }
  if (!targetRemote) {
    targetRemote = await resolveCurrentRemote(options) ?? void 0;
    if (!targetRemote) {
      throw new Error("no such remote: no remote repository configured");
    }
  }
  const args = ["push", "--force", targetRemote, ...branch ? [branch] : []];
  await gitExecStrict(args, options);
}
var REBASE_CONFIG_VALUES = /* @__PURE__ */ new Set(["true", "yes", "on", "1", "interactive", "preserve"]);
var MERGE_CONFIG_VALUES = /* @__PURE__ */ new Set(["false", "no", "off", "0"]);
function toGitOptions(options) {
  return {
    cwd: options.cwd,
    timeout: options.timeout,
    env: options.env,
    rawOutput: options.rawOutput
  };
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
async function revParseOid(ref, options) {
  const result = await gitExec(["rev-parse", "--verify", "--quiet", ref], options);
  if (result.exitCode !== 0) return null;
  return result.stdout.trim() || null;
}
async function isAncestor(ancestor, descendant, options) {
  const result = await gitExec(["merge-base", "--is-ancestor", ancestor, descendant], options);
  if (result.exitCode === 0) return true;
  if (result.exitCode === 1) return false;
  throw new Error(result.stderr || `git merge-base --is-ancestor \u5931\u8D25\uFF08\u9000\u51FA\u7801 ${result.exitCode}\uFF09`);
}
async function listUnmergedPaths(options) {
  const result = await gitExec(["diff", "--name-only", "--diff-filter=U", "-z"], options);
  if (result.exitCode !== 0 || !result.stdout) return [];
  return [...new Set(splitNul(result.stdout).filter(Boolean))].sort();
}
async function isWorktreeDirty(options) {
  const result = await gitExec(["status", "--porcelain=v1", "-z", "-uall"], options);
  if (result.exitCode !== 0) return false;
  return result.stdout.length > 0;
}
function buildFailureMessage(stderr, stdout, fallback) {
  const text = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
  return text || fallback;
}
async function updateCurrentCheckout(params) {
  const { branch, targetRef, targetOid, method, options } = params;
  const resultBase = {
    branch,
    location: "current",
    method
  };
  const failed = (reason, extra = {}) => ({
    ...resultBase,
    status: "failed",
    reason,
    ...extra
  });
  try {
    const operation = await getOperationState(options);
    if (operation) return failed("not-ready", { message: operation });
    const pending = await listUnmergedPaths(options);
    if (pending.length > 0) return failed("not-ready", { conflicts: pending });
    if (await isAncestor(targetOid, "HEAD", options)) {
      return { ...resultBase, status: "up-to-date" };
    }
    let commandResult;
    if (method === "merge") {
      commandResult = await gitExec(["merge", "--no-edit", "--no-stat", targetRef], options);
    } else {
      commandResult = await gitExec(["rebase", "--autostash", targetRef], {
        ...options,
        env: {
          ...options.env,
          GIT_EDITOR: "true",
          GIT_SEQUENCE_EDITOR: "true"
        }
      });
    }
    if (commandResult.exitCode === 0) {
      return { ...resultBase, status: "updated" };
    }
    const conflicts = await listUnmergedPaths(options);
    const state = await getOperationState(options);
    const message = buildFailureMessage(
      commandResult.stderr,
      commandResult.stdout,
      `git \u547D\u4EE4\u5931\u8D25\uFF08\u9000\u51FA\u7801 ${commandResult.exitCode}\uFF09`
    );
    if (conflicts.length > 0 || state !== null) {
      return failed("conflict", { conflicts, message });
    }
    if (await isWorktreeDirty(options)) {
      return failed("local-changes", { message });
    }
    return failed("failed", { message });
  } catch (error) {
    return failed("failed", { message: errorMessage(error) });
  }
}
async function updateWorktreeBranch(params) {
  const { branch, worktreePath, branchOid, targetRef, targetOid, method, options } = params;
  const resultBase = {
    branch,
    location: "worktree",
    method,
    worktreePath
  };
  const failed = (reason, extra = {}) => ({
    ...resultBase,
    status: "failed",
    reason,
    ...extra
  });
  try {
    if (!(0, import_fs3.existsSync)(worktreePath)) {
      return failed("worktree-missing");
    }
    const worktreeOptions = { ...options, cwd: worktreePath };
    const operation = await getOperationState(worktreeOptions);
    if (operation) return failed("not-ready", { message: operation });
    const pending = await listUnmergedPaths(worktreeOptions);
    if (pending.length > 0) return failed("not-ready", { conflicts: pending });
    if (targetOid === branchOid || await isAncestor(targetOid, branchOid, options)) {
      return { ...resultBase, status: "up-to-date" };
    }
    if (!await isAncestor(branchOid, targetOid, options)) {
      return failed("diverged");
    }
    const commandResult = await gitExec(["merge", "--ff-only", "--no-stat", targetRef], worktreeOptions);
    if (commandResult.exitCode === 0) {
      return { ...resultBase, status: "updated" };
    }
    const message = buildFailureMessage(
      commandResult.stderr,
      commandResult.stdout,
      `git \u547D\u4EE4\u5931\u8D25\uFF08\u9000\u51FA\u7801 ${commandResult.exitCode}\uFF09`
    );
    if (await isWorktreeDirty(worktreeOptions)) {
      return failed("local-changes", { message });
    }
    return failed("failed", { message });
  } catch (error) {
    return failed("failed", { message: errorMessage(error) });
  }
}
async function updateRefBranch(params) {
  const { branch, branchOid, targetOid, method, options } = params;
  const resultBase = {
    branch,
    location: "ref",
    method
  };
  const failed = (reason, extra = {}) => ({
    ...resultBase,
    status: "failed",
    reason,
    ...extra
  });
  try {
    if (targetOid === branchOid || await isAncestor(targetOid, branchOid, options)) {
      return { ...resultBase, status: "up-to-date" };
    }
    if (!await isAncestor(branchOid, targetOid, options)) {
      return failed("diverged");
    }
    const commandResult = await gitExec(
      ["update-ref", `refs/heads/${branch}`, targetOid, branchOid],
      options
    );
    if (commandResult.exitCode === 0) {
      return { ...resultBase, status: "updated" };
    }
    return failed("failed", {
      message: buildFailureMessage(
        commandResult.stderr,
        commandResult.stdout,
        `git \u547D\u4EE4\u5931\u8D25\uFF08\u9000\u51FA\u7801 ${commandResult.exitCode}\uFF09`
      )
    });
  } catch (error) {
    return failed("failed", { message: errorMessage(error) });
  }
}
async function readUpdateConfigMap(options) {
  const result = await gitExec(
    ["config", "--get-regexp", "^(branch\\..*\\.rebase|pull\\.rebase)$"],
    options
  ).catch(() => null);
  const branchRebase = /* @__PURE__ */ new Map();
  let pullRebase;
  for (const line of (result?.stdout ?? "").split("\n")) {
    const space = line.indexOf(" ");
    if (space <= 0) continue;
    const key = line.slice(0, space);
    const value = line.slice(space + 1).trim().toLowerCase();
    let method;
    if (REBASE_CONFIG_VALUES.has(value)) method = "rebase";
    else if (MERGE_CONFIG_VALUES.has(value)) method = "merge";
    if (!method) continue;
    if (key.toLowerCase() === "pull.rebase") {
      pullRebase = method;
      continue;
    }
    if (key.startsWith("branch.") && key.endsWith(".rebase")) {
      branchRebase.set(key.slice("branch.".length, key.length - ".rebase".length), method);
    }
  }
  return { branchRebase, pullRebase };
}
function resolveMethodFromConfig(branch, mode, config) {
  if (mode === "merge" || mode === "rebase") return mode;
  return config.branchRebase.get(branch) ?? config.pullRebase ?? "merge";
}
async function readLocalHeads(options) {
  const result = await gitExecStrict(
    [
      "for-each-ref",
      "--format=%(refname:short)%09%(objectname)%09%(upstream)%09%(upstream:short)%09%(upstream:remotename)",
      "refs/heads"
    ],
    options
  );
  const heads = /* @__PURE__ */ new Map();
  for (const line of result.stdout.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("	");
    const name = parts[0] ?? "";
    if (!name) continue;
    heads.set(name, {
      oid: parts[1] ?? "",
      upstreamRef: (parts[2] ?? "").trim(),
      upstreamShort: (parts[3] ?? "").trim(),
      upstreamRemote: (parts[4] ?? "").trim()
    });
  }
  return heads;
}
function parseUpstreamInfo(upstreamShort, remoteName) {
  if (!upstreamShort) return null;
  const remote = remoteName.trim();
  if (remote) {
    const prefix = `${remote}/`;
    if (upstreamShort.startsWith(prefix) && upstreamShort.length > prefix.length) {
      return { remote, branch: upstreamShort.slice(prefix.length) };
    }
  }
  const sepIndex = upstreamShort.indexOf("/");
  if (sepIndex <= 0 || sepIndex === upstreamShort.length - 1) return null;
  return { remote: upstreamShort.slice(0, sepIndex), branch: upstreamShort.slice(sepIndex + 1) };
}
async function readRefOids(options) {
  const result = await gitExec(
    ["for-each-ref", "--format=%(refname)%09%(objectname)", "refs/heads", "refs/remotes"],
    options
  );
  const map = /* @__PURE__ */ new Map();
  if (result.exitCode !== 0) return map;
  for (const line of result.stdout.split("\n")) {
    const tab = line.indexOf("	");
    if (tab <= 0) continue;
    const ref = line.slice(0, tab);
    const oid = line.slice(tab + 1).trim();
    if (ref && oid) map.set(ref, oid);
  }
  return map;
}
async function updateBranches(branches, options) {
  const gitOptions = toGitOptions(options);
  const mode = options.mode === "merge" || options.mode === "rebase" ? options.mode : "auto";
  const uniqueBranches = [...new Set(
    branches.filter((branch) => typeof branch === "string" && branch.length > 0)
  )];
  if (uniqueBranches.length === 0) {
    return { results: [] };
  }
  let localHeads;
  let currentBranch = "HEAD";
  let worktrees = [];
  let configMap = { branchRebase: /* @__PURE__ */ new Map() };
  try {
    const [heads, current, worktreeList, config] = await Promise.all([
      readLocalHeads(gitOptions),
      resolveCurrentBranch(gitOptions),
      listWorktrees(gitOptions).catch(() => []),
      readUpdateConfigMap(gitOptions)
    ]);
    localHeads = heads;
    currentBranch = current;
    worktrees = worktreeList;
    configMap = config;
  } catch (error) {
    const message = errorMessage(error);
    return {
      results: uniqueBranches.map((branch) => ({
        branch,
        status: "failed",
        location: "ref",
        method: mode === "rebase" ? "rebase" : "merge",
        reason: "failed",
        message
      }))
    };
  }
  const worktreeByBranch = /* @__PURE__ */ new Map();
  for (const worktree of worktrees) {
    if (!worktree.branch || !worktree.branch.startsWith("refs/heads/")) continue;
    worktreeByBranch.set(worktree.branch.slice("refs/heads/".length), worktree.path);
  }
  const locate = (branch) => {
    if (branch === currentBranch) return { location: "current" };
    const worktreePath = worktreeByBranch.get(branch);
    if (worktreePath) return { location: "worktree", worktreePath };
    return { location: "ref" };
  };
  const states = [];
  for (const branch of uniqueBranches) {
    const method = resolveMethodFromConfig(branch, mode, configMap);
    const located = locate(branch);
    const makeEarlyFailure = (reason, extra = {}) => ({
      branch,
      method,
      ...located,
      earlyResult: {
        branch,
        status: "failed",
        ...located,
        method,
        reason,
        ...extra
      }
    });
    const head = localHeads.get(branch);
    if (!head) {
      states.push(makeEarlyFailure("no-branch"));
      continue;
    }
    const upstreamInfo = parseUpstreamInfo(head.upstreamShort, head.upstreamRemote);
    if (!upstreamInfo) {
      states.push(makeEarlyFailure("no-upstream"));
      continue;
    }
    if (!head.oid) {
      states.push(makeEarlyFailure("no-branch"));
      continue;
    }
    states.push({
      branch,
      method,
      ...located,
      remote: upstreamInfo.remote,
      branchOid: head.oid,
      upstreamRef: head.upstreamRef || void 0
    });
  }
  const fetchErrors = /* @__PURE__ */ new Map();
  const remotesToFetch = [
    ...new Set(
      states.filter((state) => !state.earlyResult && state.remote).map((state) => state.remote)
    )
  ];
  for (const remote of remotesToFetch) {
    try {
      const fetchResult = await gitExec(["fetch", "--prune", remote], gitOptions);
      if (fetchResult.exitCode !== 0) {
        fetchErrors.set(remote, buildFailureMessage(
          fetchResult.stderr,
          fetchResult.stdout,
          `git fetch ${remote} \u5931\u8D25\uFF08\u9000\u51FA\u7801 ${fetchResult.exitCode}\uFF09`
        ));
      }
    } catch (error) {
      fetchErrors.set(remote, errorMessage(error));
    }
  }
  const upstreamCandidates = [];
  for (const state of states) {
    if (state.earlyResult) continue;
    if (state.remote && fetchErrors.has(state.remote)) {
      state.earlyResult = {
        branch: state.branch,
        status: "failed",
        location: state.location,
        ...state.worktreePath ? { worktreePath: state.worktreePath } : {},
        method: state.method,
        reason: "fetch-failed",
        message: fetchErrors.get(state.remote)
      };
      continue;
    }
    upstreamCandidates.push(state);
  }
  if (upstreamCandidates.length > 0) {
    const refOids = await readRefOids(gitOptions);
    for (const state of upstreamCandidates) {
      const upstreamRef = state.upstreamRef ?? "";
      const upstreamOid = upstreamRef ? refOids.get(upstreamRef) : void 0;
      if (!upstreamRef || !upstreamOid) {
        state.earlyResult = {
          branch: state.branch,
          status: "failed",
          location: state.location,
          ...state.worktreePath ? { worktreePath: state.worktreePath } : {},
          method: state.method,
          reason: "upstream-missing"
        };
        continue;
      }
      state.upstreamRef = upstreamRef;
      state.upstreamOid = upstreamOid;
    }
  }
  const resultByBranch = /* @__PURE__ */ new Map();
  for (const state of states) {
    if (state.earlyResult) resultByBranch.set(state.branch, state.earlyResult);
  }
  const pending = states.filter((state) => !state.earlyResult);
  const ordered = [
    ...pending.filter((state) => state.location !== "current"),
    ...pending.filter((state) => state.location === "current")
  ];
  for (const state of ordered) {
    const { branch, method, location, worktreePath, branchOid } = state;
    const upstreamRef = state.upstreamRef ?? "";
    const upstreamOid = state.upstreamOid ?? "";
    try {
      let item;
      if (location === "current") {
        item = await updateCurrentCheckout({
          branch,
          targetRef: upstreamRef,
          targetOid: upstreamOid,
          method,
          options: gitOptions
        });
      } else if (location === "worktree" && worktreePath && branchOid) {
        item = await updateWorktreeBranch({
          branch,
          worktreePath,
          branchOid,
          targetRef: upstreamRef,
          targetOid: upstreamOid,
          method,
          options: gitOptions
        });
      } else if (branchOid) {
        item = await updateRefBranch({
          branch,
          branchOid,
          targetOid: upstreamOid,
          method,
          options: gitOptions
        });
      } else {
        item = {
          branch,
          status: "failed",
          location,
          method,
          reason: "failed",
          message: "\u65E0\u6CD5\u8BFB\u53D6\u5206\u652F\u63D0\u4EA4"
        };
      }
      resultByBranch.set(branch, item);
    } catch (error) {
      resultByBranch.set(branch, {
        branch,
        status: "failed",
        location,
        ...worktreePath ? { worktreePath } : {},
        method,
        reason: "failed",
        message: errorMessage(error)
      });
    }
  }
  return {
    results: uniqueBranches.map((branch) => resultByBranch.get(branch) ?? {
      branch,
      status: "failed",
      location: "ref",
      method: mode === "rebase" ? "rebase" : "merge",
      reason: "failed"
    })
  };
}
async function pullRemoteIntoCurrent(remote, branch, method, options) {
  const currentBranch = await resolveCurrentBranch(options).catch(() => "HEAD");
  const reportBranch = currentBranch === "HEAD" ? remote && branch ? `${remote}/${branch}` : branch || remote || "HEAD" : currentBranch;
  const failed = (reason, extra = {}) => ({
    results: [{
      branch: reportBranch,
      status: "failed",
      location: "current",
      method: method === "rebase" ? "rebase" : "merge",
      reason,
      ...extra
    }]
  });
  if (method !== "merge" && method !== "rebase") {
    return failed("failed", { message: "Invalid update method" });
  }
  try {
    assertSafeRevision(remote);
    assertSafeRevision(branch);
    const remotesResult = await gitExec(["remote"], options);
    const remoteNames = remotesResult.stdout.split("\n").map((name) => name.trim()).filter(Boolean);
    if (remotesResult.exitCode !== 0 || !remoteNames.includes(remote)) {
      return failed("failed", { message: `Remote not found: ${remote}` });
    }
    const current = await resolveCurrentBranch(options);
    if (current === "HEAD") {
      return failed("not-ready", { message: "Detached HEAD" });
    }
    const operation = await getOperationState(options);
    if (operation) return failed("not-ready", { message: operation });
    const pending = await listUnmergedPaths(options);
    if (pending.length > 0) return failed("not-ready", { conflicts: pending });
    const fetchResult = await gitExec(["fetch", remote, branch], options);
    if (fetchResult.exitCode !== 0) {
      return failed("fetch-failed", {
        message: buildFailureMessage(
          fetchResult.stderr,
          fetchResult.stdout,
          `git fetch ${remote} ${branch} \u5931\u8D25\uFF08\u9000\u51FA\u7801 ${fetchResult.exitCode}\uFF09`
        )
      });
    }
    const fetchedOid = await revParseOid("FETCH_HEAD", options);
    if (!fetchedOid) {
      return failed("fetch-failed", { message: "FETCH_HEAD is missing after fetch" });
    }
    const item = await updateCurrentCheckout({
      branch: current,
      targetRef: "FETCH_HEAD",
      targetOid: fetchedOid,
      method,
      options
    });
    return { results: [item] };
  } catch (error) {
    return failed("failed", { message: errorMessage(error) });
  }
}
async function getBranches(cwd) {
  return listBranches({ cwd });
}
async function getCommitLog(cwd, limit = 50, branch, path, skip = 0) {
  return getLog({ maxCount: limit, skip, branch, path }, { cwd });
}
async function getCommitDetail(cwd, commitHash, ignoreWhitespace = false) {
  return showCommit(commitHash, { cwd }, ignoreWhitespace);
}
async function getCommitFileDiffs(cwd, commitHash, ignoreWhitespace = false) {
  const parent = await getCommitParent(commitHash, { cwd }).catch(() => "");
  return getCommitDiff(parent, commitHash, { cwd }, ignoreWhitespace);
}

// service/repo-watch.ts
var INSTANCE_ID = `${process.pid.toString(36)}-${Date.now().toString(36)}`;
var MAX_WATCHED_DIRS = 256;
var gitDirsCache = /* @__PURE__ */ new Map();
function safeStat(path) {
  try {
    return (0, import_node_fs.statSync)(path);
  } catch {
    return null;
  }
}
async function resolveGitDirs(directory) {
  const key = (0, import_node_path.resolve)(directory);
  if (gitDirsCache.has(key)) return gitDirsCache.get(key) ?? null;
  const result = await gitExec(["rev-parse", "--git-dir", "--git-common-dir"], { cwd: directory });
  if (result.exitCode !== 0) {
    gitDirsCache.set(key, null);
    return null;
  }
  const lines = result.stdout.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) {
    gitDirsCache.set(key, null);
    return null;
  }
  const dirs = {
    gitDir: (0, import_node_path.resolve)(directory, lines[0]),
    commonDir: (0, import_node_path.resolve)(directory, lines[1])
  };
  gitDirsCache.set(key, dirs);
  return dirs;
}
function pushStat(parts, path) {
  const st = safeStat(path);
  parts.push(st ? `${path}|${st.mtimeMs}|${st.size}` : `${path}|missing`);
}
function collectDirStats(parts, root, depth = 0) {
  if (depth > 4 || parts.length > MAX_WATCHED_DIRS) return;
  pushStat(parts, root);
  let entries;
  try {
    entries = (0, import_node_fs.readdirSync)(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    collectDirStats(parts, (0, import_node_path.join)(root, String(entry.name)), depth + 1);
  }
}
async function computeRepoFingerprint(directory) {
  const dirs = await resolveGitDirs(directory);
  if (!dirs) return null;
  const { gitDir, commonDir } = dirs;
  const parts = [];
  const roots = gitDir === commonDir ? [gitDir] : [gitDir, commonDir];
  const keyFiles = [
    "HEAD",
    "index",
    "packed-refs",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "BISECT_LOG",
    "rebase-merge",
    "rebase-apply"
  ];
  for (const root of roots) {
    pushStat(parts, root);
    for (const file of keyFiles) pushStat(parts, (0, import_node_path.join)(root, file));
    collectDirStats(parts, (0, import_node_path.join)(root, "refs"));
    collectDirStats(parts, (0, import_node_path.join)(root, "worktrees"));
  }
  const digest = (0, import_node_crypto.createHash)("sha1").update(parts.join("\n")).digest("hex").slice(0, 16);
  return `${INSTANCE_ID}:${digest}`;
}
async function getRepoChangeId(directory) {
  try {
    const id = await computeRepoFingerprint(directory);
    return { id };
  } catch {
    return { id: null };
  }
}

// service/main.ts
var import_node_fs2 = require("node:fs");
var import_node_path2 = require("node:path");
var PORT = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || "0", 10);
var TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
var DEBUG_LOG_MAX_BYTES = 1024 * 1024;
var LONG_OP_TIMEOUT_MS = 10 * 60 * 1e3;
var JOB_RETENTION_MS = 10 * 60 * 1e3;
var JOB_MAX_ENTRIES = 32;
var MAX_CHECK_REPOS = 200;
var CHECK_REPOS_CONCURRENCY = 8;
var MAX_REQUEST_BODY_BYTES = 1024 * 1024;
var jobs = /* @__PURE__ */ new Map();
var jobSeq = 0;
function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.state !== "running" && job.finishedAt && now - job.finishedAt > JOB_RETENTION_MS) {
      jobs.delete(id);
    }
  }
  while (jobs.size > JOB_MAX_ENTRIES) {
    let evicted = false;
    for (const [id, job] of jobs) {
      if (job.state !== "running") {
        jobs.delete(id);
        evicted = true;
        break;
      }
    }
    if (!evicted) break;
  }
}
function startJob(run) {
  pruneJobs();
  jobSeq += 1;
  const id = `job-${jobSeq}-${Date.now()}`;
  const job = { state: "running", startedAt: Date.now() };
  jobs.set(id, job);
  void run().then(
    (result) => {
      const current = jobs.get(id);
      if (!current) return;
      current.state = "done";
      current.result = result;
      current.finishedAt = Date.now();
    },
    (error) => {
      const current = jobs.get(id);
      if (!current) return;
      current.state = "failed";
      current.error = error instanceof Error ? error.message : String(error);
      current.finishedAt = Date.now();
    }
  );
  return id;
}
var PayloadTooLargeError = class extends Error {
};
var REPO_LOCK_KEY_CACHE_LIMIT = 64;
var repoLockKeyCache = /* @__PURE__ */ new Map();
function repoLockKey(directory) {
  const cached = repoLockKeyCache.get(directory);
  if (cached !== void 0) return cached;
  let normalized;
  try {
    normalized = import_node_fs2.realpathSync.native(directory);
  } catch {
    normalized = (0, import_node_path2.resolve)(directory);
  }
  if (process.platform === "win32") normalized = normalized.toLowerCase();
  const trimmed = normalized.replace(/[\\/]+$/, "");
  const key = trimmed.length > 0 ? trimmed : normalized;
  if (repoLockKeyCache.size >= REPO_LOCK_KEY_CACHE_LIMIT) {
    const oldest = repoLockKeyCache.keys().next().value;
    if (oldest !== void 0) repoLockKeyCache.delete(oldest);
  }
  repoLockKeyCache.set(directory, key);
  return key;
}
var activeRepoOps = /* @__PURE__ */ new Set();
var repoWaiters = /* @__PURE__ */ new Map();
var DEFAULT_REPO_LOCK_TIMEOUT_MS = 15e3;
var REPO_LOCK_TIMEOUT_ENV = "GIT_MANAGE_REPO_LOCK_TIMEOUT_MS";
var RepoLockTimeoutError = class extends Error {
  directory;
  constructor(directory) {
    super("Timed out waiting for repository lock");
    this.name = "RepoLockTimeoutError";
    this.directory = directory;
  }
};
function readRepoLockTimeoutMs() {
  const raw = Number(process.env[REPO_LOCK_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_REPO_LOCK_TIMEOUT_MS;
}
function releaseRepoLock(key) {
  const waiters = repoWaiters.get(key);
  let next;
  while (waiters && waiters.length > 0) {
    const candidate = waiters.shift();
    if (!candidate.cancelled) {
      next = candidate;
      break;
    }
  }
  if (waiters && waiters.length === 0) repoWaiters.delete(key);
  if (next) {
    next.wake();
    return;
  }
  activeRepoOps.delete(key);
}
function tryAcquireRepoLock(directory) {
  const key = repoLockKey(directory);
  if (activeRepoOps.has(key)) return null;
  activeRepoOps.add(key);
  return () => releaseRepoLock(key);
}
async function acquireRepoLock(directory) {
  const key = repoLockKey(directory);
  if (!activeRepoOps.has(key)) {
    activeRepoOps.add(key);
    return () => releaseRepoLock(key);
  }
  const timeoutMs = readRepoLockTimeoutMs();
  await new Promise((resolve3, reject) => {
    let timer = null;
    const waiter = {
      cancelled: false,
      wake: () => {
        if (timer !== null) clearTimeout(timer);
        resolve3();
      }
    };
    timer = setTimeout(() => {
      timer = null;
      waiter.cancelled = true;
      const list2 = repoWaiters.get(key);
      if (list2) {
        const index = list2.indexOf(waiter);
        if (index >= 0) list2.splice(index, 1);
        if (list2.length === 0) repoWaiters.delete(key);
      }
      reject(new RepoLockTimeoutError(directory));
    }, timeoutMs);
    const list = repoWaiters.get(key) ?? [];
    list.push(waiter);
    repoWaiters.set(key, list);
  });
  return () => releaseRepoLock(key);
}
async function withRepoLock(directory, run) {
  const release = await acquireRepoLock(directory);
  try {
    return await run();
  } finally {
    release();
  }
}
function startExclusiveRepoJob(directory, run) {
  const release = tryAcquireRepoLock(directory);
  if (!release) return null;
  return startJob(() => run().finally(release));
}
function repoBusyResponse(code = "REPO_BUSY") {
  return Response.json(
    {
      code,
      message: "Another git operation is already running for this repository."
    },
    { status: 409 }
  );
}
async function readJsonBody(request) {
  const contentLength = Number(request.headers.get("Content-Length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
    throw new PayloadTooLargeError();
  }
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_REQUEST_BODY_BYTES) {
      try {
        await reader.cancel();
      } catch {
      }
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }
  if (total === 0) return {};
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(combined);
  if (!text.trim()) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed;
}
function readBranchUpdateList(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const branches = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) return null;
    if (item.startsWith("-") || /[\0\r\n]/.test(item)) return null;
    if (!seen.has(item)) {
      seen.add(item);
      branches.push(item);
    }
  }
  return branches.length > 0 ? branches : null;
}
function readPaths(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === "string" && item.length > 0);
}
function invalidRepoPath(paths) {
  for (const path of paths) {
    try {
      assertRepoRelativePath(path);
    } catch {
      return path;
    }
  }
  return null;
}
function isDebugLogEnabled() {
  const flag = process.env.GIT_MANAGE_DEBUG || "";
  return flag === "1" || flag.toLowerCase() === "true";
}
async function appendDebugLog(line) {
  const { appendFile, mkdir, stat, writeFile: writeFile3 } = await import("fs/promises");
  const { dirname, join: join6 } = await import("path");
  const { homedir } = await import("os");
  const platform = process.platform;
  const hostDataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR;
  let path;
  if (hostDataDir) {
    path = join6(hostDataDir, "gitpanel-debug.log");
  } else {
    let baseDir;
    if (platform === "win32") {
      baseDir = process.env.APPDATA || join6(homedir(), "AppData", "Roaming");
    } else if (platform === "darwin") {
      baseDir = join6(homedir(), "Library", "Logs");
    } else {
      baseDir = process.env.XDG_CONFIG_HOME || join6(homedir(), ".config");
    }
    path = join6(baseDir, "git-manage", "gitpanel-debug.log");
  }
  await mkdir(dirname(path), { recursive: true });
  let overflow = false;
  try {
    overflow = (await stat(path)).size + Buffer.byteLength(line) > DEBUG_LOG_MAX_BYTES;
  } catch {
  }
  if (overflow) {
    await writeFile3(path, line, "utf8");
  } else {
    await appendFile(path, line, "utf8");
  }
}
var EXPECTED_TOKEN_DIGEST = TOKEN ? (0, import_node_crypto2.createHash)("sha256").update(`Bearer ${TOKEN}`, "utf8").digest() : null;
function verifyToken(request) {
  if (!EXPECTED_TOKEN_DIGEST) return false;
  const auth = request.headers.get("Authorization");
  if (!auth) return false;
  const actual = (0, import_node_crypto2.createHash)("sha256").update(auth, "utf8").digest();
  return (0, import_node_crypto2.timingSafeEqual)(actual, EXPECTED_TOKEN_DIGEST);
}
var NO_DIRECTORY_ROUTES = /* @__PURE__ */ new Set([
  "/git-job-status",
  "/git-debug-log",
  "/git-command-logs",
  "/git-command-logs-clear",
  "/git-check-repos"
]);
var LOCKED_WRITE_ROUTES = /* @__PURE__ */ new Set([
  "/git-stage",
  "/git-unstage",
  "/git-discard",
  "/git-checkout",
  "/git-checkout-smart",
  "/git-checkout-new",
  "/git-stash",
  "/git-stash-now",
  "/git-merge",
  "/git-delete-branch",
  "/git-create-branch",
  "/git-tag-create",
  "/git-tag-delete",
  "/git-tag-checkout",
  "/git-restore-branch",
  "/git-delete-remote-branch",
  "/git-rename-branch",
  "/git-rebase-abort",
  "/git-merge-abort",
  "/git-merge-continue",
  "/git-cherry-pick",
  "/git-file-checkout",
  "/git-file-revert",
  "/git-file-apply",
  "/git-reset",
  "/git-reword-commit",
  "/git-drop-commit",
  "/git-push-up-to",
  "/git-worktree-add",
  "/git-worktree-remove",
  "/git-worktree-prune",
  "/git-revert",
  "/git-undo-commit"
]);
var REVISION_FIELDS = {
  "/git-checkout": ["branch"],
  "/git-checkout-smart": ["branch"],
  "/git-checkout-new": ["name", "startPoint"],
  "/git-merge": ["branch"],
  "/git-rebase": ["branch"],
  "/git-delete-branch": ["branch"],
  "/git-create-branch": ["name", "startPoint"],
  "/git-tag-create": ["name", "hash"],
  "/git-tag-delete": ["name"],
  "/git-tag-checkout": ["name"],
  "/git-restore-branch": ["branch", "tip"],
  "/git-delete-remote-branch": ["remote", "branch"],
  "/git-rename-branch": ["oldName", "newName"],
  "/git-cherry-pick": ["hash"],
  "/git-reset": ["hash"],
  "/git-commit-edit-info": ["hash"],
  "/git-reword-commit": ["hash"],
  "/git-drop-commit": ["hash"],
  "/git-push-up-to": ["hash", "branch"],
  "/git-revert": ["hash"],
  "/git-undo-commit": ["hash"],
  "/git-branch-diff": ["from", "to"],
  "/git-log": ["branch"],
  "/git-show": ["hash"],
  "/git-commit-detail": ["hash"],
  "/git-diff": ["hash"],
  "/git-commit-diffs": ["hash"],
  "/git-diff-vs-local": ["hash"],
  "/git-file-diff": ["from", "to"],
  "/git-file-patch": ["from", "to"],
  "/git-file-content": ["revision"],
  "/git-file-checkout": ["revision"],
  "/git-file-history": ["revision"],
  "/git-file-revert": ["hash"],
  "/git-file-apply": ["hash"],
  "/git-worktree-add": ["branch", "startPoint"],
  "/git-push": ["remote", "branch", "localBranch"],
  "/git-pull-into-current": ["remote", "branch"]
};
function invalidRevisionField(path, body) {
  const fields = REVISION_FIELDS[path];
  if (fields) {
    for (const field of fields) {
      const value = body[field];
      if (value === void 0 || value === null || value === "") continue;
      if (typeof value !== "string") return field;
      try {
        assertSafeRevision(value);
      } catch {
        return field;
      }
    }
  }
  if (path === "/git-restore-branch" && body.upstream && typeof body.upstream === "object") {
    const upstream = body.upstream;
    for (const field of ["remote", "branch"]) {
      const value = upstream[field];
      if (value === void 0 || value === null || value === "") continue;
      if (typeof value !== "string") return `upstream.${field}`;
      try {
        assertSafeRevision(value);
      } catch {
        return `upstream.${field}`;
      }
    }
  }
  if (path === "/git-update-branch" && Array.isArray(body.branches)) {
    for (const item of body.branches) {
      if (typeof item !== "string") return "branches";
      try {
        assertSafeRevision(item);
      } catch {
        return "branches";
      }
    }
  }
  return null;
}
async function captureLocalRestoreData(branch, options) {
  const tip = await getBranchTip(`refs/heads/${branch}`, options);
  const upstream = await getBranchUpstream(branch, options);
  const canDeleteTracking = upstream ? await hasOtherLocalBranchTracking(branch, `${upstream.remote}/${upstream.branch}`, options) : false;
  return { tip, upstream, canDeleteTracking };
}
async function dispatchRoute(path, body, directory) {
  switch (path) {
    case "/git-job-status": {
      const jobId = body.jobId;
      const job = jobs.get(jobId);
      if (!job) {
        return Response.json({ state: "failed", error: "Job not found." });
      }
      return Response.json({
        state: job.state,
        ...job.error ? { error: job.error } : {},
        ...job.state === "done" && job.result !== void 0 ? { result: job.result } : {}
      });
    }
    case "/git-change-id": {
      return Response.json(await getRepoChangeId(directory));
    }
    case "/git-version": {
      const version = await getGitVersion({ cwd: directory });
      return Response.json({
        version: version?.raw ?? null,
        supported: isGitVersionAtLeast(version),
        minimum: MIN_GIT_VERSION
      });
    }
    case "/git-status": {
      const status = await getStatus({ cwd: directory });
      return Response.json(status);
    }
    case "/git-workspace-status": {
      return Response.json(await getWorkspaceStatus({ cwd: directory }));
    }
    case "/git-workspace-diff": {
      const section = body.section;
      if (section !== "staged" && section !== "unstaged" && section !== "untracked") {
        return new Response("Invalid section", { status: 400 });
      }
      const oldPath = typeof body.oldPath === "string" && body.oldPath.length > 0 ? body.oldPath : void 0;
      if (oldPath) {
        const invalid = invalidRepoPath([oldPath]);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
      }
      return Response.json(await getWorkspaceFileDiff(
        String(body.path ?? ""),
        section,
        { cwd: directory },
        oldPath,
        body.ignoreWhitespace === true
      ));
    }
    case "/git-stage": {
      const paths = readPaths(body.paths);
      if (body.all === true) {
        await addAll({ cwd: directory });
      } else {
        const invalid = invalidRepoPath(paths);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        await add(paths, { cwd: directory });
      }
      return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
    }
    case "/git-unstage": {
      const paths = readPaths(body.paths);
      if (body.all === true) {
        await unstageAll({ cwd: directory });
      } else {
        const invalid = invalidRepoPath(paths);
        if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
        await unstage(paths, { cwd: directory });
      }
      return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
    }
    case "/git-discard": {
      const paths = readPaths(body.paths);
      const invalid = invalidRepoPath(paths);
      if (invalid) return new Response(`Invalid path: ${invalid}`, { status: 400 });
      await discardFiles(paths, { cwd: directory });
      return Response.json({ success: true, status: await getWorkspaceStatus({ cwd: directory }) });
    }
    case "/git-commit": {
      const jobId = startExclusiveRepoJob(directory, async () => {
        const hash = await createCommit(
          {
            subject: String(body.subject ?? ""),
            body: typeof body.body === "string" ? body.body : void 0,
            amend: body.amend === true
          },
          { cwd: directory }
        );
        return { hash };
      });
      if (!jobId) return repoBusyResponse();
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-branches": {
      const branches = await getBranches(directory);
      return Response.json(branches);
    }
    case "/git-my-branches": {
      const mine = await findMyBranches({ cwd: directory });
      return Response.json(mine);
    }
    case "/git-checkout": {
      await checkout(body.branch, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-checkout-smart": {
      const result = await checkoutSmart(body.branch, { cwd: directory });
      return Response.json({ success: true, ...result });
    }
    case "/git-stash": {
      await stash({ cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-merge": {
      await merge(body.branch, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-delete-branch": {
      const branch = body.branch;
      const force = body.force === true;
      const options = { cwd: directory };
      try {
        if (force && await localBranchExists(branch, options)) {
          const restore2 = await captureLocalRestoreData(branch, options);
          await deleteBranch(branch, options, true);
          return Response.json({ success: true, kind: "local", ...restore2 });
        }
        if (!await localBranchExists(branch, options)) {
          const remoteNames = (await listRemotes(options)).map((r) => r.name).sort((a, b) => b.length - a.length);
          const remoteName = remoteNames.find((name) => branch.startsWith(`${name}/`));
          const remotePath = remoteName ? branch.slice(remoteName.length + 1) : "";
          if (remoteName && remotePath) {
            const tip = await getBranchTip(branch, options);
            await deleteRemoteBranch(remoteName, remotePath, options);
            return Response.json({
              success: true,
              kind: "remote",
              tip,
              upstream: null,
              canDeleteTracking: false
            });
          }
          console.log(`[git-manager-service] ${JSON.stringify({ event: "delete-branch", code: "NOT_FOUND", branch })}`);
          return Response.json(
            { code: "NOT_FOUND", message: `Branch not found: ${branch}` },
            { status: 404 }
          );
        }
        if (!await isBranchMerged(branch, options)) {
          console.log(`[git-manager-service] ${JSON.stringify({ event: "delete-branch", code: "NOT_MERGED", branch })}`);
          return Response.json(
            { code: "NOT_MERGED", message: `Branch not merged into HEAD: ${branch}` },
            { status: 409 }
          );
        }
        const restore = await captureLocalRestoreData(branch, options);
        await deleteBranch(branch, options);
        return Response.json({ success: true, kind: "local", ...restore });
      } catch (error) {
        const stderr = error instanceof GitError && error.result.stderr ? error.result.stderr : error instanceof Error ? error.message : String(error);
        console.error(`[git-manager-service] ${JSON.stringify({ event: "delete-branch", code: "GIT_ERROR", message: stderr })}`);
        return Response.json({ code: "GIT_ERROR", message: stderr }, { status: 500 });
      }
    }
    case "/git-debug-log": {
      if (!isDebugLogEnabled()) {
        return Response.json({ success: true });
      }
      const line = JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), event: body.event, data: body.data }) + "\n";
      try {
        await appendDebugLog(line);
      } catch (e) {
        console.error(`[git-manager-service] ${JSON.stringify({ event: "debug-log-write-error", message: String(e) })}`);
      }
      return Response.json({ success: true });
    }
    case "/git-tag-create": {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const hash = typeof body.hash === "string" ? body.hash.trim() : "";
      if (!name || !hash) return new Response("Invalid tag name or hash", { status: 400 });
      await createTag(name, hash, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-tags": {
      return Response.json(await listTags({ cwd: directory }));
    }
    case "/git-tag-delete": {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) return new Response("Invalid tag name", { status: 400 });
      await deleteTag(name, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-tag-checkout": {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) return new Response("Invalid tag name", { status: 400 });
      await checkoutTag(name, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-create-branch": {
      const startPoint = body.startPoint;
      await createBranch(body.name, { cwd: directory }, startPoint);
      return Response.json({ success: true });
    }
    case "/git-restore-branch": {
      const branch = body.branch;
      const tip = body.tip;
      const upstream = body.upstream;
      const options = { cwd: directory };
      try {
        await createBranch(branch, options, tip);
        if (upstream) {
          try {
            await setBranchUpstream(branch, `${upstream.remote}/${upstream.branch}`, options);
          } catch (upstreamError) {
            const message = upstreamError instanceof Error ? upstreamError.message : String(upstreamError);
            console.warn(`[git-manager-service] ${JSON.stringify({ event: "restore-branch", code: "UPSTREAM_RESTORE_FAILED", branch, message })}`);
          }
        }
        return Response.json({ success: true });
      } catch (error) {
        const stderr = error instanceof GitError && error.result.stderr ? error.result.stderr : error instanceof Error ? error.message : String(error);
        console.error(`[git-manager-service] ${JSON.stringify({ event: "restore-branch", code: "GIT_ERROR", message: stderr })}`);
        return Response.json({ code: "GIT_ERROR", message: stderr }, { status: 500 });
      }
    }
    case "/git-delete-remote-branch": {
      const remote = body.remote;
      const branch = body.branch;
      const options = { cwd: directory };
      try {
        await deleteRemoteBranch(remote, branch, options);
        return Response.json({ success: true });
      } catch (error) {
        const stderr = error instanceof GitError && error.result.stderr ? error.result.stderr : error instanceof Error ? error.message : String(error);
        console.error(`[git-manager-service] ${JSON.stringify({ event: "delete-remote-branch", code: "GIT_ERROR", message: stderr })}`);
        return Response.json({ code: "GIT_ERROR", message: stderr }, { status: 500 });
      }
    }
    case "/git-checkout-new": {
      const startPoint = body.startPoint;
      await checkoutNew(body.name, { cwd: directory }, startPoint);
      return Response.json({ success: true });
    }
    case "/git-rename-branch": {
      await renameBranch(body.oldName, body.newName, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-rebase": {
      const jobId = startExclusiveRepoJob(directory, () => rebase(body.branch, { cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
      if (!jobId) return repoBusyResponse();
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-rebase-abort": {
      await rebaseAbort({ cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-rebase-continue": {
      const jobId = startExclusiveRepoJob(directory, () => rebaseContinue({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
      if (!jobId) return repoBusyResponse();
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-merge-abort": {
      await abortMerge({ cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-merge-continue": {
      await continueMerge({ cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-cherry-pick": {
      await cherryPickCommit(body.hash, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-branch-diff": {
      const diffs = await getBranchDiffFiles(
        body.from,
        body.to,
        { cwd: directory },
        body.ignoreWhitespace === true
      );
      return Response.json(diffs);
    }
    case "/git-log": {
      const branch = body.branch;
      const path2 = body.path;
      const limit = typeof body.limit === "number" ? body.limit : void 0;
      const skip = typeof body.skip === "number" ? body.skip : 0;
      const commits = await getCommitLog(directory, limit, branch, path2, skip);
      return Response.json(commits);
    }
    case "/git-files": {
      const files = await listTrackedFiles(directory);
      return Response.json(files);
    }
    case "/git-show":
    case "/git-commit-detail": {
      const detail = await getCommitDetail(
        directory,
        body.hash,
        body.ignoreWhitespace === true
      );
      return Response.json(detail);
    }
    case "/git-diff":
    case "/git-commit-diffs": {
      const diffs = await getCommitFileDiffs(
        directory,
        body.hash,
        body.ignoreWhitespace === true
      );
      return Response.json(diffs);
    }
    case "/git-diff-vs-local": {
      const diffs = await getCommitDiff(
        body.hash,
        "",
        { cwd: directory },
        body.ignoreWhitespace === true
      );
      return Response.json(diffs);
    }
    case "/git-file-diff": {
      const diff = await getFileDiffBetween(
        body.path,
        typeof body.from === "string" ? body.from : "",
        typeof body.to === "string" ? body.to : "",
        { cwd: directory },
        typeof body.oldPath === "string" ? body.oldPath : void 0,
        body.ignoreWhitespace === true
      );
      return Response.json(diff);
    }
    case "/git-file-content": {
      const result = await getFileContentAtRevision(
        body.path,
        body.revision,
        { cwd: directory }
      );
      const MAX_CONTENT_CHARS = 1e6;
      const truncated = result.content.length > MAX_CONTENT_CHARS;
      return Response.json({
        content: truncated ? result.content.slice(0, MAX_CONTENT_CHARS) : result.content,
        binary: result.binary,
        truncated
      });
    }
    case "/git-file-history": {
      const limit = typeof body.limit === "number" ? Math.min(200, Math.max(1, body.limit)) : 50;
      const revision = typeof body.revision === "string" && body.revision ? body.revision : "HEAD";
      assertRepoRelativePath(body.path);
      assertSafeRevision(revision);
      const commits = await getFileHistoryUpTo(
        body.path,
        revision,
        limit,
        { cwd: directory }
      );
      return Response.json(commits);
    }
    case "/git-file-patch": {
      const patch = await getFilePatch(
        body.path,
        typeof body.from === "string" ? body.from : "",
        typeof body.to === "string" ? body.to : "",
        { cwd: directory },
        typeof body.oldPath === "string" ? body.oldPath : void 0
      );
      return Response.json({ patch });
    }
    case "/git-file-checkout": {
      await checkoutFileFromRevision(
        body.path,
        body.revision,
        { cwd: directory }
      );
      return Response.json({ success: true });
    }
    case "/git-file-revert": {
      const options = { cwd: directory };
      const path2 = body.path;
      const oldPath = typeof body.oldPath === "string" ? body.oldPath : void 0;
      const parent = await getCommitParent(body.hash, options);
      if (!parent) {
        await removeTrackedFile(path2, options);
        return Response.json({ success: true });
      }
      if (!await pathExistsAtRevision(path2, parent, options)) {
        if (oldPath && await pathExistsAtRevision(oldPath, parent, options)) {
          await checkoutFileFromRevision(oldPath, parent, options);
        }
        await removeTrackedFile(path2, options);
        return Response.json({ success: true });
      }
      await checkoutFileFromRevision(path2, parent, options);
      return Response.json({ success: true });
    }
    case "/git-file-apply": {
      const options = { cwd: directory };
      const path2 = body.path;
      const oldPath = typeof body.oldPath === "string" ? body.oldPath : void 0;
      const parent = await getCommitParent(body.hash, options);
      const patch = await getFilePatch(path2, parent, body.hash, options, oldPath);
      await applyPatchToWorktree(patch, options);
      return Response.json({ success: true });
    }
    case "/git-pull": {
      const jobId = startExclusiveRepoJob(directory, () => pull({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
      if (!jobId) return repoBusyResponse();
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-update-branch": {
      if (typeof directory !== "string" || !directory) {
        return new Response("Invalid directory", { status: 400 });
      }
      const branches = readBranchUpdateList(body.branches);
      if (!branches) {
        return new Response("Invalid branches", { status: 400 });
      }
      const mode = body.mode === void 0 ? "auto" : body.mode;
      if (mode !== "auto" && mode !== "merge" && mode !== "rebase") {
        return new Response("Invalid mode", { status: 400 });
      }
      const jobId = startExclusiveRepoJob(
        directory,
        () => updateBranches(branches, { cwd: directory, mode, timeout: LONG_OP_TIMEOUT_MS })
      );
      if (!jobId) {
        return Response.json(
          { code: "UPDATE_IN_PROGRESS", message: "Another branch update is already running for this repository." },
          { status: 409 }
        );
      }
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-pull-into-current": {
      if (typeof directory !== "string" || !directory) {
        return new Response("Invalid directory", { status: 400 });
      }
      const remote = typeof body.remote === "string" ? body.remote : "";
      const branch = typeof body.branch === "string" ? body.branch : "";
      const mode = body.mode;
      if (!remote || !branch) {
        return new Response("Invalid remote or branch", { status: 400 });
      }
      if (mode !== "merge" && mode !== "rebase") {
        return new Response("Invalid mode", { status: 400 });
      }
      try {
        assertSafeRevision(remote);
        assertSafeRevision(branch);
      } catch {
        return new Response("Invalid remote or branch", { status: 400 });
      }
      const jobId = startExclusiveRepoJob(
        directory,
        () => pullRemoteIntoCurrent(remote, branch, mode, { cwd: directory, timeout: LONG_OP_TIMEOUT_MS })
      );
      if (!jobId) {
        return Response.json(
          { code: "UPDATE_IN_PROGRESS", message: "Another branch update is already running for this repository." },
          { status: 409 }
        );
      }
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-push": {
      const remote = typeof body.remote === "string" && body.remote ? body.remote : void 0;
      const branch = typeof body.branch === "string" && body.branch ? body.branch : void 0;
      const localBranch = typeof body.localBranch === "string" && body.localBranch ? body.localBranch : void 0;
      const setUpstream = body.setUpstream === true;
      if (remote) assertSafeRevision(remote);
      if (branch) assertSafeRevision(branch);
      if (localBranch) assertSafeRevision(localBranch);
      const target = branch && localBranch && localBranch !== branch ? `${localBranch}:${branch}` : branch;
      const jobId = startExclusiveRepoJob(directory, () => push({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }, remote, target, setUpstream));
      if (!jobId) return repoBusyResponse();
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-force-push": {
      const jobId = startExclusiveRepoJob(directory, () => forcePush({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
      if (!jobId) return repoBusyResponse();
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-favorites-get": {
      const { readFileSync, existsSync: existsSync3 } = await import("fs");
      const { join: join6 } = await import("path");
      const favPath = join6(directory, ".git", "git-manager-favorites.json");
      if (existsSync3(favPath)) {
        const content = readFileSync(favPath, "utf-8");
        return Response.json(JSON.parse(content));
      }
      return Response.json([]);
    }
    case "/git-stash-now": {
      await stash({ cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-fetch": {
      const jobId = startExclusiveRepoJob(directory, () => fetch({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }, void 0, void 0, true));
      if (!jobId) return repoBusyResponse();
      return Response.json({ jobId }, { status: 202 });
    }
    case "/git-reset": {
      const mode = body.mode;
      await resetToCommit(body.hash, mode, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-commit-edit-info": {
      const hash = body.hash;
      const head = await isHeadCommit(hash, { cwd: directory });
      const merge2 = await isMergeCommit(hash, { cwd: directory });
      return Response.json({ isHead: head, isMerge: merge2 });
    }
    case "/git-working-tree-clean": {
      const clean = await isWorkingTreeClean({ cwd: directory });
      return Response.json(clean);
    }
    case "/git-reword-commit": {
      await rewordCommit(body.hash, body.message, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-drop-commit": {
      await dropCommit(body.hash, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-push-up-to": {
      const ref = await pushUpToCommit(body.hash, body.branch, { cwd: directory });
      return Response.json({ success: true, ref });
    }
    case "/git-worktree-list": {
      const worktrees = await listWorktrees({ cwd: directory });
      return Response.json(worktrees);
    }
    case "/git-worktree-add": {
      await addWorktree(
        body.path,
        body.branch,
        body.createBranch === true,
        body.startPoint,
        { cwd: directory }
      );
      return Response.json({ success: true });
    }
    case "/git-worktree-remove": {
      await removeWorktree(body.path, body.force === true, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-worktree-prune": {
      await pruneWorktrees({ cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-command-logs": {
      const since = typeof body.since === "number" ? body.since : 0;
      const logs = getGitCommandLogs(since);
      const filtered = directory ? logs.filter((l) => l.cwd === directory) : logs;
      return Response.json(filtered);
    }
    case "/git-command-logs-clear": {
      clearGitCommandLogs();
      return Response.json({ success: true });
    }
    case "/git-revert": {
      await revertCommit(body.hash, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-undo-commit": {
      await uncommitHead(body.hash, { cwd: directory });
      return Response.json({ success: true });
    }
    case "/git-is-repo": {
      return Response.json(await isRepository(directory));
    }
    case "/git-check-repos": {
      const raw = Array.isArray(body.directories) ? body.directories : [];
      const seen = /* @__PURE__ */ new Set();
      const directories = [];
      for (const dir of raw) {
        if (typeof dir !== "string" || dir.length === 0 || seen.has(dir)) continue;
        seen.add(dir);
        directories.push(dir);
        if (directories.length >= MAX_CHECK_REPOS) break;
      }
      const entries = new Array(directories.length);
      let nextIndex = 0;
      const workers = Array.from(
        { length: Math.min(CHECK_REPOS_CONCURRENCY, directories.length) },
        async () => {
          for (; ; ) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= directories.length) return;
            const dir = directories[index];
            entries[index] = [dir, await isRepository(dir)];
          }
        }
      );
      await Promise.all(workers);
      return Response.json(Object.fromEntries(entries));
    }
    default:
      return new Response("Not Found", { status: 404 });
  }
}
async function handleRequest(request) {
  if (!verifyToken(request)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/health") {
    return new Response("ok", { status: 200 });
  }
  try {
    const body = await readJsonBody(request);
    const rawDirectory = body.directory;
    if (!NO_DIRECTORY_ROUTES.has(path) && (typeof rawDirectory !== "string" || rawDirectory.length === 0)) {
      return new Response("Invalid directory", { status: 400 });
    }
    const directory = typeof rawDirectory === "string" ? rawDirectory : "";
    const invalidField = invalidRevisionField(path, body);
    if (invalidField) {
      return new Response(`Invalid ${invalidField}`, { status: 400 });
    }
    if (LOCKED_WRITE_ROUTES.has(path)) {
      return await withRepoLock(directory, () => dispatchRoute(path, body, directory));
    }
    return await dispatchRoute(path, body, directory);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return new Response("Payload Too Large", { status: 413 });
    }
    if (error instanceof RepoLockTimeoutError) {
      return repoBusyResponse("REPO_BUSY_TIMEOUT");
    }
    const message = error instanceof Error ? error.message : `Unexpected error: ${error}`;
    return new Response(message, { status: 500 });
  }
}
var isMainModule = typeof require !== "undefined" && typeof module !== "undefined" && require.main === module;
if (isMainModule) {
  void getGitVersion().then((version) => {
    if (!isGitVersionAtLeast(version)) {
      console.warn(
        `[git-manager-service] git ${version?.raw ?? "not found"}; minimum supported is ${MIN_GIT_VERSION}`
      );
    }
  });
  if (typeof Bun !== "undefined") {
    Bun.serve(Object.assign({ hostname: "127.0.0.1", port: PORT, fetch: handleRequest }));
    console.log(`Service running on port ${PORT}`);
  } else {
    void import("node:http").then(({ createServer }) => {
      createServer((req, res) => {
        const chunks = [];
        let totalBytes = 0;
        let tooLarge = false;
        req.on("data", (c) => {
          if (tooLarge) return;
          totalBytes += c.length;
          if (totalBytes > MAX_REQUEST_BODY_BYTES) {
            tooLarge = true;
            chunks.length = 0;
            if (!res.headersSent) {
              res.writeHead(413);
              res.end("Payload Too Large");
            }
            return;
          }
          chunks.push(c);
        });
        req.on("end", () => {
          if (tooLarge) return;
          const body = Buffer.concat(chunks);
          const url = `http://127.0.0.1:${PORT}${req.url ?? "/"}`;
          const request = new Request(url, {
            method: req.method,
            headers: req.headers,
            body: body.length > 0 ? body : void 0
          });
          void handleRequest(request).then(async (response) => {
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(await response.text());
          }).catch(() => {
            res.writeHead(500);
            res.end("internal error");
          });
        });
      }).listen(PORT, "127.0.0.1");
      console.log(`Service running on port ${PORT} (node)`);
    });
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  RepoLockTimeoutError,
  handleRequest,
  repoLockKey,
  withRepoLock
});
