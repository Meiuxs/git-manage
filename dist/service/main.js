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
  handleRequest: () => handleRequest
});
module.exports = __toCommonJS(main_exports);

// ../core/dist/index.js
var import_child_process = require("child_process");
var import_util = require("util");
var import_promises = require("fs/promises");
var import_os = require("os");
var import_path = require("path");
var import_promises2 = require("fs/promises");
var import_path2 = require("path");
var import_crypto = require("crypto");
var import_promises3 = require("fs/promises");
var import_os2 = require("os");
var import_path3 = require("path");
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
      maxBuffer: 10 * 1024 * 1024
      // 10MB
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
    const failStderr = execError.killed ? "\u547D\u4EE4\u6267\u884C\u8D85\u65F6" : execError.stderr ?? "";
    const failCode = execError.killed ? -1 : execError.code ?? 1;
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
function isRemoteHeadAlias(name, headAliases) {
  return headAliases.has(name);
}
async function listBranches(options) {
  const [result, currentBranch, remotesResult, tracks] = await Promise.all([
    gitExecStrict("branch -a --format=%(refname:short)|%(objectname:short)|%(subject)", options),
    getCurrentBranch(options),
    gitExec(["for-each-ref", "--format=%(refname:short)", "refs/remotes"], options).catch(() => null),
    gitExec(
      ["for-each-ref", "--format=%(refname:short)|%(upstream:track,nobracket)", "refs/heads"],
      options
    ).then((trackResult) => parseBranchTracks(trackResult.stdout)).catch(() => /* @__PURE__ */ new Map())
  ]);
  const branches = [];
  const seen = /* @__PURE__ */ new Set();
  const headAliases = /* @__PURE__ */ new Set();
  for (const ref of (remotesResult?.stdout ?? "").split("\n")) {
    const trimmed = ref.trim();
    if (trimmed && !trimmed.includes("/")) headAliases.add(trimmed);
  }
  if (result.stdout) {
    for (const line of result.stdout.split("\n")) {
      if (!line.trim()) continue;
      const [name, commit2, message] = line.split("|");
      if (!name) continue;
      if (isRemoteHeadAlias(name, headAliases)) continue;
      const isCurrent = name === currentBranch;
      const isRemote = name.startsWith("origin/");
      const remote = isRemote ? name.split("/")[0] : void 0;
      const track = tracks.get(name);
      branches.push({
        name,
        isCurrent,
        isRemote,
        remote,
        commit: commit2,
        message,
        hasUnpushed: (track?.unpushedCount ?? 0) > 0,
        unpushedCount: track?.unpushedCount ?? 0,
        hasUnpulled: (track?.unpulledCount ?? 0) > 0,
        unpulledCount: track?.unpulledCount ?? 0
      });
      seen.add(name);
    }
  }
  if (currentBranch && !seen.has(currentBranch) && !currentBranch.startsWith("HEAD")) {
    const headContent = await gitExec("symbolic-ref HEAD", options);
    if (headContent.stdout) {
      branches.unshift({
        name: currentBranch,
        isCurrent: true,
        isRemote: false,
        commit: void 0,
        message: void 0,
        hasUnpushed: false,
        unpushedCount: 0
      });
    }
  }
  return branches;
}
function parseBranchTracks(stdout) {
  const tracks = /* @__PURE__ */ new Map();
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const separator = line.indexOf("|");
    if (separator <= 0) continue;
    const name = line.slice(0, separator);
    const track = line.slice(separator + 1);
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
  const result = await gitExec(["rev-parse", "--abbrev-ref", `${branch}@{upstream}`], options);
  if (result.exitCode !== 0) {
    const missingUpstream = result.stderr.includes("no upstream") || result.stderr.includes("\u5C1A\u672A\u7ED9\u5206\u652F");
    if (missingUpstream) {
      return null;
    }
    throw new GitError(
      `Git \u547D\u4EE4\u6267\u884C\u5931\u8D25: rev-parse --abbrev-ref ${branch}@{upstream}
${result.stderr}`,
      result
    );
  }
  const upstream = result.stdout;
  const sepIndex = upstream.indexOf("/");
  if (sepIndex <= 0 || sepIndex === upstream.length - 1) {
    return null;
  }
  return { remote: upstream.slice(0, sepIndex), branch: upstream.slice(sepIndex + 1) };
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
  await gitExecStrict("rebase --abort", options);
}
async function rebaseContinue(options) {
  await gitExecStrict("rebase --continue", options);
}
async function getCurrentAuthor(options) {
  const name = await gitExec("config user.name", options).catch(() => null);
  const email = await gitExec("config user.email", options).catch(() => null);
  return {
    name: (name?.stdout ?? "").trim(),
    email: (email?.stdout ?? "").trim()
  };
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
async function findMyBranches(options) {
  const current = await getCurrentAuthor(options);
  if (!current.email && !current.name) return [];
  const branchResult = await gitExec(
    ["for-each-ref", "--format=%(refname:short)|%(refname)", "refs/heads", "refs/remotes"],
    options
  );
  const local = [];
  const remote = [];
  for (const line of (branchResult.stdout ?? "").split("\n")) {
    const [shortName, fullRef] = line.split("|");
    if (!shortName || !fullRef) continue;
    if (fullRef.startsWith("refs/heads/")) local.push(shortName);
    else if (fullRef.startsWith("refs/remotes/") && !fullRef.endsWith("/HEAD")) remote.push(shortName);
  }
  if (local.length === 0 && remote.length === 0) return [];
  const allAuthorsResult = await gitExec(
    ["log", "--all", "--format=%ae%n%an"],
    options
  ).catch(() => null);
  const authorLines = (allAuthorsResult?.stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const allAuthors = [];
  for (let i = 0; i < authorLines.length; i += 2) {
    allAuthors.push({ email: authorLines[i] ?? "", name: authorLines[i + 1] ?? "" });
  }
  const index = buildAuthorIndex(allAuthors);
  const meKeySet = resolveCurrentUsers(current, index);
  const checkRef = async (ref, excludeRefs) => {
    const logArgs = ["log", "--format=%ae%n%an", ref];
    if (excludeRefs.length > 0) logArgs.push("--not", ...excludeRefs);
    const logResult = await gitExec(logArgs, options).catch(() => null);
    if (!logResult) return false;
    const lines = (logResult.stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return false;
    for (let i = 0; i < lines.length; i += 2) {
      const author = { email: lines[i] ?? "", name: lines[i + 1] ?? "" };
      if (!meKeySet.has(`${author.name}\0${author.email.toLowerCase()}`)) return false;
    }
    return true;
  };
  const result = [];
  for (const branch of local) {
    const others = [...local.filter((b) => b !== branch), ...remote];
    if (await checkRef(branch, others)) result.push(branch);
  }
  for (const branch of remote) {
    const others = remote.filter((b) => b !== branch);
    if (await checkRef(branch, others)) result.push(branch);
  }
  return result;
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
  if (await refExists("MERGE_HEAD", options) || await refExists("REBASE_HEAD", options) || await refExists("CHERRY_PICK_HEAD", options) || await refExists("REVERT_HEAD", options)) {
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
writeFileSync(file, lines.join('\\n'));
`;
}
function rebaseArgs(hash) {
  return [
    "-c",
    "core.abbrev=40",
    "-c",
    "rebase.abbreviateCommands=false",
    "rebase",
    "-i",
    `${hash}^`
  ];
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
  return result.stdout.trim() === hash;
}
async function isMergeCommit(hash, options) {
  const result = await gitExec(["rev-list", "--parents", "-n", "1", hash], options);
  return result.stdout.trim().split(/\s+/).length > 2;
}
async function withTempDir(fn) {
  const dir = await (0, import_promises.mkdtemp)((0, import_path.join)((0, import_os.tmpdir)(), "git-manage-rebase-"));
  try {
    return await fn(dir);
  } finally {
    await (0, import_promises.rm)(dir, { recursive: true, force: true }).catch(() => {
    });
  }
}
async function uncommitHead(hash, options) {
  await assertWorkingTreeClean(options);
  if (!await isHeadCommit(hash, options)) {
    throw new Error("\u53EA\u80FD\u64A4\u9500\u5F53\u524D\u5206\u652F\u7684\u6700\u65B0\u63D0\u4EA4\uFF1B\u8BF7\u5148\u5207\u6362\u5230\u5305\u542B\u8BE5\u63D0\u4EA4\u7684\u5206\u652F");
  }
  if (await isMergeCommit(hash, options)) {
    throw new Error("\u65E0\u6CD5\u64A4\u9500\u5408\u5E76\u63D0\u4EA4\uFF0C\u8BF7\u4F7F\u7528 Reset \u6307\u5B9A\u7236\u63D0\u4EA4");
  }
  await gitExecStrict(["reset", "--soft", `${hash}^`], options);
}
async function rewordCommit(hash, message, options) {
  await assertWorkingTreeClean(options);
  if (await isHeadCommit(hash, options)) {
    await gitExecStrict(["commit", "--amend", "-m", message], options);
    return;
  }
  await withTempDir(async (dir) => {
    const sequenceScript = (0, import_path.join)(dir, "sequence-editor.mjs");
    await (0, import_promises.writeFile)(sequenceScript, sequenceEditorScript(hash, "reword"), { mode: 493 });
    const messageFile = (0, import_path.join)(dir, "message.txt");
    await (0, import_promises.writeFile)(messageFile, message, "utf8");
    const editorScript = (0, import_path.join)(dir, "editor.mjs");
    await (0, import_promises.writeFile)(
      editorScript,
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(process.argv[2], readFileSync(${JSON.stringify(messageFile)}, 'utf8'));
`,
      { mode: 493 }
    );
    await gitExecStrict(rebaseArgs(hash), {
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
  if (await isHeadCommit(hash, options)) {
    await gitExecStrict(["reset", "--soft", "HEAD~1"], options);
    return;
  }
  await withTempDir(async (dir) => {
    const sequenceScript = (0, import_path.join)(dir, "sequence-editor.mjs");
    await (0, import_promises.writeFile)(sequenceScript, sequenceEditorScript(hash, "drop"), { mode: 493 });
    await gitExecStrict(rebaseArgs(hash), {
      ...options,
      env: {
        ...options.env,
        GIT_SEQUENCE_EDITOR: editorCommand(sequenceScript)
      }
    });
  });
}
async function pushUpToCommit(hash, branch, options) {
  const ancestorCheck = await gitExec(
    ["merge-base", "--is-ancestor", hash, branch],
    options
  ).catch(() => null);
  if (!ancestorCheck || ancestorCheck.exitCode !== 0) {
    throw new Error(`\u63D0\u4EA4 ${hash.slice(0, 7)} \u4E0D\u5728\u5206\u652F ${branch} \u7684\u5386\u53F2\u4E2D`);
  }
  await gitExecStrict(["push", "origin", branch], options);
  return `${branch} -> origin/${branch}`;
}
function parseFileStatus(indexStatus, worktreeStatus) {
  if (indexStatus === "R" || indexStatus === "C") return "renamed";
  if (indexStatus === "D" || worktreeStatus === "D") return "deleted";
  if (indexStatus === "A" || worktreeStatus === "?") return "added";
  if (indexStatus === "M" || worktreeStatus === "M") return "modified";
  if (indexStatus === "U" || worktreeStatus === "U") return "conflicted";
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
    if (indexStatus === "R" || indexStatus === "C") {
      i += 1;
    }
    const staged = indexStatus !== " " && indexStatus !== "?";
    const status = parseFileStatus(indexStatus, worktreeStatus);
    if (staged) hasStagedChanges = true;
    if (worktreeStatus !== " " && worktreeStatus !== "?") hasUnstagedChanges = true;
    changes.push({
      path,
      status,
      staged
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
async function add(paths, options) {
  if (paths.length === 0) return;
  await gitExecStrict(["add", "--", ...paths], options);
}
async function addAll(options) {
  await gitExecStrict("add -A", options);
}
async function hasHead(options) {
  const result = await gitExec(["rev-parse", "--verify", "--quiet", "HEAD"], options);
  return result.exitCode === 0;
}
async function unstage(paths, options) {
  if (paths.length === 0) return;
  if (await hasHead(options)) {
    await gitExecStrict(["reset", "HEAD", "--", ...paths], options);
  } else {
    await gitExecStrict(["rm", "--cached", "-r", "--", ...paths], options);
  }
}
async function unstageAll(options) {
  if (await hasHead(options)) {
    await gitExecStrict(["reset", "HEAD"], options);
  } else {
    await gitExecStrict(["rm", "--cached", "-r", "--", "."], options);
  }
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
  await (0, import_promises3.writeFile)(patchPath, patch.endsWith("\n") ? patch : `${patch}
`, "utf8");
  try {
    await gitExecStrict(["apply", "--whitespace=nowarn", patchPath], options);
  } finally {
    await (0, import_promises3.unlink)(patchPath).catch(() => {
    });
  }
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
  for (const line of diffOutput.split("\n")) {
    if (line.startsWith("@@")) {
      const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        oldLineNum = parseInt(match[1], 10) - 1;
        newLineNum = parseInt(match[2], 10) - 1;
      }
      continue;
    }
    if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("---") || line.startsWith("+++")) {
      continue;
    }
    if (line.startsWith("+")) {
      newLineNum++;
      lines.push(parseDiffLine(line, "add", newLineNum, oldLineNum));
    } else if (line.startsWith("-")) {
      oldLineNum++;
      lines.push(parseDiffLine(line, "delete", newLineNum, oldLineNum));
    } else if (line.startsWith(" ") || line === "") {
      newLineNum++;
      oldLineNum++;
      lines.push(parseDiffLine(line, "context", newLineNum, oldLineNum));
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
async function getDiffFileStats(args, options) {
  const result = await gitExec([...args, "--numstat", "-z"], options);
  return result.stdout ? parseNumstat(result.stdout) : [];
}
async function diffFiles(patchArgs, statsArgs, options) {
  const [patch, stats] = await Promise.all([
    gitExec(patchArgs, options),
    getDiffFileStats(statsArgs, options)
  ]);
  if (!patch.stdout) return [];
  return toFileDiffs(patch.stdout, stats);
}
async function getFileDiff(path, options) {
  const result = await gitExec(["diff", "--", path], options);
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
async function getStagedFileDiff(path, options) {
  assertRepoRelativePath(path);
  const result = await gitExec(["diff", "--cached", "--", path], options);
  const diff = parseFilePatch(path, result.stdout);
  if (diff.status !== "added") return diff;
  const oldPath = await findStagedRenameSource(path, options);
  if (!oldPath) return diff;
  const renameResult = await gitExec(["diff", "--cached", "--", oldPath, path], options);
  return parseFilePatch(path, renameResult.stdout);
}
async function getCommitDiff(from, to, options) {
  if (!from) {
    if (!to) return [];
    return diffFiles(
      ["show", "--format=", "--patch", to],
      ["show", "--format=", to],
      options
    );
  }
  const args = to ? ["diff", from, to] : ["diff", from];
  return diffFiles(args, args, options);
}
async function getFileDiffBetween(path, from, to, options, oldPath) {
  assertRepoRelativePath(path);
  if (oldPath) assertRepoRelativePath(oldPath);
  if (from) assertSafeRevision(from);
  if (to) assertSafeRevision(to);
  if (!from) {
    if (!to) return { path, additions: 0, deletions: 0, lines: [] };
    const result2 = await gitExec(["show", "--format=", to, "--", ...oldPath ? [oldPath] : [], path], options);
    return parseFilePatch(path, result2.stdout);
  }
  const pathArgs = oldPath ? [oldPath, path] : [path];
  const args = to ? ["diff", from, to, "--", ...pathArgs] : ["diff", from, "--", ...pathArgs];
  const result = await gitExec(args, options);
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
async function getBranchDiffFiles(from, to, options) {
  return diffFiles(["diff", `${from}...${to}`], ["diff", `${from}...${to}`], options);
}
var UNTRACKED_PREVIEW_LIMIT = 1024 * 1024;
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
function parseStatusOutput(output) {
  const tokens = output.split("\0");
  const staged = [];
  const unstaged = [];
  const conflicted = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry.trim()) continue;
    const x = entry[0];
    const y = entry[1];
    const path = entry.slice(3);
    if (!path) continue;
    let oldPath;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      oldPath = tokens[i + 1] ?? void 0;
      i += 1;
    }
    if (x === "?" && y === "?") {
      unstaged.push({ path, status: "untracked" });
      continue;
    }
    if (isConflict(x, y)) {
      conflicted.push(path);
      unstaged.push({ path, oldPath, status: "conflicted" });
      continue;
    }
    if (x !== " ") staged.push({ path, oldPath, status: statusFromCode(x) });
    if (y !== " ") unstaged.push({ path, oldPath, status: statusFromCode(y) });
  }
  return { staged, unstaged, conflicted };
}
async function readAheadBehind(options, hasUpstream) {
  if (!hasUpstream) return { ahead: 0, behind: 0 };
  const result = await gitExec(["rev-list", "--left-right", "--count", "HEAD...@{u}"], options);
  if (result.exitCode !== 0) return { ahead: 0, behind: 0 };
  const [ahead, behind] = result.stdout.split("	");
  return { ahead: Number(ahead) || 0, behind: Number(behind) || 0 };
}
async function getWorkspaceStatus(options) {
  const [currentBranch, statusResult, headResult, upstreamResult, remotesResult] = await Promise.all([
    resolveCurrentBranch(options),
    gitExec(["status", "--porcelain=v1", "-z", "-uall"], options),
    gitExec(["rev-parse", "--verify", "--quiet", "HEAD"], options),
    gitExec(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], options),
    gitExec("remote", options)
  ]);
  const parsed = statusResult.exitCode === 0 ? parseStatusOutput(statusResult.stdout) : { staged: [], unstaged: [], conflicted: [] };
  const [stagedStats, unstagedStats] = await Promise.all([
    gitExec(["diff", "--cached", "--numstat", "-z"], options),
    gitExec(["diff", "--numstat", "-z"], options)
  ]);
  const stagedMap = new Map(parseNumstat(stagedStats.stdout).map((s) => [s.path, s]));
  const unstagedMap = new Map(parseNumstat(unstagedStats.stdout).map((s) => [s.path, s]));
  for (const entry of parsed.staged) {
    const stat2 = stagedMap.get(entry.path);
    if (stat2) {
      entry.additions = stat2.additions;
      entry.deletions = stat2.deletions;
      entry.binary = stat2.binary;
    }
  }
  for (const entry of parsed.unstaged) {
    if (entry.status === "untracked") continue;
    const stat2 = unstagedMap.get(entry.path);
    if (stat2) {
      entry.additions = stat2.additions;
      entry.deletions = stat2.deletions;
      entry.binary = stat2.binary;
    }
  }
  const upstream = upstreamResult.exitCode === 0 ? upstreamResult.stdout.trim() || null : null;
  const { ahead, behind } = await readAheadBehind(options, upstream !== null);
  return {
    currentBranch,
    hasCommits: headResult.exitCode === 0,
    upstream,
    remotes: remotesResult.stdout.split("\n").map((r) => r.trim()).filter(Boolean),
    ahead,
    behind,
    staged: parsed.staged,
    unstaged: parsed.unstaged,
    conflicted: parsed.conflicted
  };
}
async function getUntrackedDiff(path, options) {
  assertRepoRelativePath(path);
  const absolute = (0, import_path2.join)(options.cwd, path);
  const info = await (0, import_promises2.stat)(absolute);
  if (info.size > UNTRACKED_PREVIEW_LIMIT) {
    return { path, status: "untracked", additions: 0, deletions: 0, lines: [], truncated: true };
  }
  const buffer = await (0, import_promises2.readFile)(absolute);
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
}
async function getWorkspaceFileDiff(path, section, options) {
  assertRepoRelativePath(path);
  if (section === "staged") return getStagedFileDiff(path, options);
  if (section === "untracked") return getUntrackedDiff(path, options);
  return getFileDiff(path, options);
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
    args.push(`--since="${options.since}"`);
  }
  if (options.until) {
    args.push(`--until="${options.until}"`);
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
async function showCommit(hash, options) {
  const format = "%H%n%s%n%an%n%ae%n%ai%n%cI%n%P";
  const result = await gitExec(["show", `--format=${format}`, "--stat", hash], options);
  if (!result.stdout) {
    return null;
  }
  const lines = result.stdout.split("\n");
  if (lines.length < 7) return null;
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
  const diffs = await getCommitDiff(commit2.parents[0] || "", hash, options);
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
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const name = parts[0];
    const url = parts[1];
    const isPush = parts[2] === "(push)";
    if (!remoteMap.has(name)) {
      remoteMap.set(name, { name, url });
    }
    if (isPush) {
      remoteMap.get(name).pushUrl = url;
    }
  }
  return Array.from(remoteMap.values());
}
async function fetch(options, remote = "origin", branch, prune = false) {
  const args = branch ? `fetch ${remote} ${branch}` : `fetch ${remote}`;
  await gitExecStrict(prune ? `${args} --prune` : args, options);
}
async function pull(options, remote = "origin", branch) {
  const args = branch ? `pull ${remote} ${branch}` : `pull ${remote}`;
  await gitExecStrict(args, options);
}
async function push(options, remote = "origin", branch, setUpstream2 = false) {
  if (setUpstream2 && !branch) throw new Error("\u8BBE\u7F6E upstream \u65F6\u5FC5\u987B\u6307\u5B9A\u5206\u652F");
  const args = ["push", ...setUpstream2 ? ["-u"] : [], remote, ...branch ? [branch] : []];
  await gitExecStrict(args, options);
}
async function forcePush(options, remote = "origin", branch) {
  const args = branch ? `push --force ${remote} ${branch}` : `push --force ${remote}`;
  await gitExecStrict(args, options);
}
async function abortMerge(options) {
  await gitExecStrict("merge --abort", options);
}
async function continueMerge(options) {
  await gitExecStrict("merge --continue", options);
}
async function getBranches(cwd) {
  return listBranches({ cwd });
}
async function getCommitLog(cwd, limit = 50, branch, path, skip = 0) {
  return getLog({ maxCount: limit, skip, branch, path }, { cwd });
}
async function getCommitDetail(cwd, commitHash) {
  return showCommit(commitHash, { cwd });
}
async function getCommitFileDiffs(cwd, commitHash) {
  const commit2 = await showCommit(commitHash, { cwd });
  if (!commit2) return [];
  return getCommitDiff(commit2.parents[0] ?? "", commitHash, { cwd });
}

// service/main.ts
var PORT = parseInt(process.env.OPENCHAMBER_SERVICE_PORT || "0", 10);
var TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN || "";
var DEBUG_LOG_MAX_BYTES = 1024 * 1024;
var LONG_OP_TIMEOUT_MS = 10 * 60 * 1e3;
var JOB_RETENTION_MS = 10 * 60 * 1e3;
var JOB_MAX_ENTRIES = 32;
var MAX_CHECK_REPOS = 200;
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
    const oldest = jobs.keys().next().value;
    if (oldest === void 0) break;
    jobs.delete(oldest);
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
  const { appendFile, mkdir, stat: stat2, writeFile: writeFile3 } = await import("fs/promises");
  const { dirname, join: join4 } = await import("path");
  const { homedir } = await import("os");
  const platform = process.platform;
  const hostDataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR;
  let path;
  if (hostDataDir) {
    path = join4(hostDataDir, "gitpanel-debug.log");
  } else {
    let baseDir;
    if (platform === "win32") {
      baseDir = process.env.APPDATA || join4(homedir(), "AppData", "Roaming");
    } else if (platform === "darwin") {
      baseDir = join4(homedir(), "Library", "Logs");
    } else {
      baseDir = process.env.XDG_CONFIG_HOME || join4(homedir(), ".config");
    }
    path = join4(baseDir, "git-manage", "gitpanel-debug.log");
  }
  await mkdir(dirname(path), { recursive: true });
  let overflow = false;
  try {
    overflow = (await stat2(path)).size + Buffer.byteLength(line) > DEBUG_LOG_MAX_BYTES;
  } catch {
  }
  if (overflow) {
    await writeFile3(path, line, "utf8");
  } else {
    await appendFile(path, line, "utf8");
  }
}
function verifyToken(request) {
  const auth = request.headers.get("Authorization");
  return auth === `Bearer ${TOKEN}`;
}
async function captureLocalRestoreData(branch, options) {
  const tip = await getBranchTip(`refs/heads/${branch}`, options);
  const upstream = await getBranchUpstream(branch, options);
  const canDeleteTracking = upstream ? await hasOtherLocalBranchTracking(branch, `${upstream.remote}/${upstream.branch}`, options) : false;
  return { tip, upstream, canDeleteTracking };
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
    const body = await request.json();
    const directory = body.directory;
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
        return Response.json(await getWorkspaceFileDiff(String(body.path ?? ""), section, { cwd: directory }));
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
        const jobId = startJob(async () => {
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
            const segments = branch.split("/");
            const remoteName = segments[0];
            const remotePath = segments.slice(1).join("/");
            const remoteNames = (await listRemotes(options)).map((r) => r.name);
            if (remotePath && remoteNames.includes(remoteName)) {
              const tip = await getBranchTip(`${remoteName}/${remotePath}`, options);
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
        const jobId = startJob(() => rebase(body.branch, { cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-rebase-abort": {
        await rebaseAbort({ cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-rebase-continue": {
        const jobId = startJob(() => rebaseContinue({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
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
        const { execFile: execFile2 } = await import("child_process");
        const { promisify: promisify2 } = await import("util");
        const execFileAsync2 = promisify2(execFile2);
        await execFileAsync2("git", ["cherry-pick", body.hash], { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-branch-diff": {
        const diffs = await getBranchDiffFiles(body.from, body.to, { cwd: directory });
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
        const detail = await getCommitDetail(directory, body.hash);
        return Response.json(detail);
      }
      case "/git-diff":
      case "/git-commit-diffs": {
        const diffs = await getCommitFileDiffs(directory, body.hash);
        return Response.json(diffs);
      }
      case "/git-diff-vs-local": {
        const diffs = await getCommitDiff(body.hash, "", { cwd: directory });
        return Response.json(diffs);
      }
      case "/git-file-diff": {
        const diff = await getFileDiffBetween(
          body.path,
          typeof body.from === "string" ? body.from : "",
          typeof body.to === "string" ? body.to : "",
          { cwd: directory },
          typeof body.oldPath === "string" ? body.oldPath : void 0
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
        const jobId = startJob(() => pull({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-push": {
        const remote = typeof body.remote === "string" ? body.remote : void 0;
        const branch = typeof body.branch === "string" ? body.branch : void 0;
        const setUpstream = body.setUpstream === true;
        const jobId = startJob(() => push({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }, remote, branch, setUpstream));
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-force-push": {
        const jobId = startJob(() => forcePush({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }));
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-favorites-get": {
        const { readFileSync, existsSync } = await import("fs");
        const { join: join4 } = await import("path");
        const favPath = join4(directory, ".git", "git-manager-favorites.json");
        if (existsSync(favPath)) {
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
        const jobId = startJob(() => fetch({ cwd: directory, timeout: LONG_OP_TIMEOUT_MS }, "origin", void 0, true));
        return Response.json({ jobId }, { status: 202 });
      }
      case "/git-reset": {
        const { execFile: execFile2 } = await import("child_process");
        const { promisify: promisify2 } = await import("util");
        const execFileAsync2 = promisify2(execFile2);
        const mode = body.mode;
        const hash = body.hash;
        await execFileAsync2("git", ["reset", `--${mode}`, hash], { cwd: directory });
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
        const { execFile: execFile2 } = await import("child_process");
        const { promisify: promisify2 } = await import("util");
        const execFileAsync2 = promisify2(execFile2);
        await execFileAsync2("git", ["revert", "--no-edit", body.hash], { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-undo-commit": {
        await uncommitHead(body.hash, { cwd: directory });
        return Response.json({ success: true });
      }
      case "/git-is-repo": {
        const { execFile: execFile2 } = await import("child_process");
        const { promisify: promisify2 } = await import("util");
        const execFileAsync2 = promisify2(execFile2);
        try {
          await execFileAsync2("git", ["rev-parse", "--git-dir"], { cwd: directory });
          return Response.json(true);
        } catch {
          return Response.json(false);
        }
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
        const entries = await Promise.all(
          directories.map(async (dir) => [dir, await isRepository(dir)])
        );
        return Response.json(Object.fromEntries(entries));
      }
      default:
        return new Response("Not Found", { status: 404 });
    }
  } catch (error) {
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
    Bun.serve({ port: PORT, fetch: handleRequest });
    console.log(`Service running on port ${PORT}`);
  } else {
    void import("node:http").then(({ createServer }) => {
      createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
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
      }).listen(PORT);
      console.log(`Service running on port ${PORT} (node)`);
    });
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  handleRequest
});
