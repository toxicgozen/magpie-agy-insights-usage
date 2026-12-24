import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { COMPLIANCE } from "./compliance.mjs";

const WEEKLY_SPAN_SECONDS = 7 * 86400;
const FIVE_HOUR_SPAN_SECONDS = 5 * 3600;

export class AgyNotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = "AgyNotFoundError";
    this.code = "AGY_NOT_FOUND";
  }
}

function userHome() {
  return process.env?.HOME || process.env?.USERPROFILE || homedir();
}

export function defaultCachePath() {
  const xdg = process.env?.XDG_CONFIG_HOME;
  const base = xdg ? join(xdg, "magpie") : join(userHome(), ".config", "magpie");
  return join(base, "plugin-data", "magpie-agy-insights-usage", "cache.json");
}

export function formatMissingCliMessage(platform = process.platform) {
  const shellName = platform === "win32" ? "PowerShell" : "终端";
  return `未找到 agy CLI。请先访问 https://antigravity.google/cli 按官方指引在 ${shellName} 安装，再运行 agy 完成登录并点击「重试」。`;
}

export function resolveBinaryCandidates({
  platform = process.platform,
  env = process.env,
  home = userHome(),
  fileExists = existsSync,
} = {}) {
  const isWin = platform === "win32";
  const pathMod = isWin ? win32 : posix;
  const candidates = isWin ? ["agy.exe", "agy"] : ["agy"];

  if (isWin) {
    const localAppData = env?.LOCALAPPDATA || pathMod.join(home, "AppData", "Local");
    const officialWinBin = pathMod.join(localAppData, "agy", "bin", "agy.exe");
    if (fileExists(officialWinBin)) candidates.push(officialWinBin);
  }

  const localBin = pathMod.join(home, ".local", "bin", isWin ? "agy.exe" : "agy");
  if (fileExists(localBin)) candidates.push(localBin);

  return [...new Set(candidates)];
}

export function execOfficialAgyUsage({
  platform = process.platform,
  env = process.env,
  home = userHome(),
  fileExists = existsSync,
  runExecFile = execFile,
} = {}) {
  const candidates = resolveBinaryCandidates({ platform, env, home, fileExists });
  const execEnv = {
    ...env,
    // Disable agy's 15-minute background auto-updater during silent polling so it
    // does not spawn an unhidden console child process (Windows Terminal flash).
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  };
  return new Promise((resolve, reject) => {
    const attempt = (index) => {
      const bin = candidates[index];
      runExecFile(
        bin,
        [...COMPLIANCE.allowedArgs],
        {
          shell: false,
          windowsHide: true,
          timeout: COMPLIANCE.execTimeoutMs,
          maxBuffer: COMPLIANCE.maxStdoutBytes,
          env: execEnv,
        },
        (err, stdout, stderr) => {
          if (!err) {
            resolve(String(stdout || ""));
            return;
          }
          if (err.code === "ENOENT") {
            if (index + 1 < candidates.length) {
              attempt(index + 1);
              return;
            }
            reject(new AgyNotFoundError(formatMissingCliMessage(platform)));
            return;
          }
          const detail = String(stderr || err.message || "agy usage failed").trim().slice(0, 200);
          reject(new Error(`agy usage 执行失败：${detail}`));
        },
      );
    };
    attempt(0);
  });
}

export function parseAgyUsage(rawStdout) {
  let payload;
  try {
    payload = JSON.parse(rawStdout);
  } catch (err) {
    throw new Error(`agy usage 返回了无效 JSON：${err.message}`);
  }

  if (!payload || typeof payload !== "object") {
    throw new Error("agy usage 返回为空");
  }
  if (payload.status && payload.status !== "SUCCESS") {
    throw new Error(`agy usage 状态异常：${payload.status}`);
  }

  const groups = payload.command?.data?.groups;
  if (!Array.isArray(groups)) {
    throw new Error("agy usage 缺少 command.data.groups 字段");
  }

  return groups.map((group) => ({
    name: String(group?.name || "Unknown"),
    buckets: Array.isArray(group?.buckets)
      ? group.buckets.map((b) => {
          const raw = Number(b?.remaining_fraction ?? NaN);
          const remainingFraction = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : null;
          return {
            id: String(b?.id || ""),
            name: String(b?.name || ""),
            window: String(b?.window || ""),
            remainingFraction,
            resetTime: typeof b?.reset_time === "string" && b.reset_time ? b.reset_time : null,
            disabled: Boolean(b?.disabled),
          };
        })
      : [],
  }));
}

function shortGroupName(name) {
  if (/gemini/i.test(name)) return "Gemini";
  if (/claude/i.test(name) && /gpt/i.test(name)) return "Claude & GPT";
  if (/claude/i.test(name)) return "Claude";
  return name.replace(/\s+models?$/i, "").trim() || name;
}

function windowMeta(bucket) {
  const w = bucket.window.toLowerCase();
  if (w === "weekly") return { label: "7 days", span: WEEKLY_SPAN_SECONDS };
  if (w === "5h") return { label: "5 hours", span: FIVE_HOUR_SPAN_SECONDS };
  return { label: bucket.window || bucket.name || "额度", span: undefined };
}

export function toMagpieUsage(groups) {
  const windows = [];
  for (const group of groups) {
    const pool = shortGroupName(group.name);
    for (const bucket of group.buckets) {
      if (bucket.remainingFraction === null) continue;
      const meta = windowMeta(bucket);
      const used = Math.round((1 - bucket.remainingFraction) * 1000) / 10;
      const win = {
        pool,
        name: bucket.disabled ? `${meta.label}（已停用）` : meta.label,
        used: Math.max(0, Math.min(100, used)),
      };
      if (bucket.resetTime) win.resetsAt = bucket.resetTime;
      if (meta.span) win.span = meta.span;
      windows.push(win);
    }
  }

  sortWindows(windows);
  return {
    plan: "CLI",
    user: "本机 agy CLI",
    windows,
  };
}

function sortWindows(windows) {
  // The tray plots the first window, while Overview assigns colors in array order.
  const pools = new Map([["Gemini", 0], ["Claude & GPT", 1]]);
  for (const { pool } of windows) {
    if (!pools.has(pool)) pools.set(pool, pools.size);
  }
  function periodRank(name) {
    if (name === "5 hours") return 0;
    if (name === "7 days") return 1;
    if (!name.endsWith("（已停用）")) return 2;
    if (name === "5 hours（已停用）") return 3;
    if (name === "7 days（已停用）") return 4;
    return 5;
  }
  windows.sort((a, b) =>
    pools.get(a.pool) - pools.get(b.pool) || periodRank(a.name) - periodRank(b.name)
  );
}

function normalizeCachedUsage(usage) {
  // Reuse pre-pool readings without forcing another CLI invocation during cooldown.
  const windows = usage.windows.map((window) => {
    if (window.pool || typeof window.name !== "string") return window;
    const match = window.name.match(/^(.+) (5小时|7天)(（已停用）)?$/);
    if (!match) return window;
    return { ...window, pool: match[1], name: `${match[2] === "5小时" ? "5 hours" : "7 days"}${match[3] || ""}` };
  });
  sortWindows(windows);
  return { ...usage, windows };
}

function readDiskCache(cachePath) {
  if (!cachePath) return null;
  try {
    const data = JSON.parse(readFileSync(cachePath, "utf8"));
    if (
      data &&
      data.version === 1 &&
      Number.isFinite(data.fetchedAt) &&
      data.usage &&
      Array.isArray(data.usage.windows)
    ) {
      return { fetchedAt: data.fetchedAt, usage: normalizeCachedUsage(data.usage) };
    }
  } catch {}
  return null;
}

function writeDiskCache(cachePath, entry) {
  if (!cachePath) return;
  const tmp = `${cachePath}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(cachePath), { recursive: true, mode: 0o700 });
    writeFileSync(
      tmp,
      JSON.stringify({ version: 1, fetchedAt: entry.fetchedAt, usage: entry.usage }),
      { mode: 0o600 },
    );
    renameSync(tmp, cachePath);
  } catch {
    try {
      unlinkSync(tmp);
    } catch {}
  }
}

export function createUsageFetcher({
  execUsage = execOfficialAgyUsage,
  now = () => Date.now(),
  cachePath = defaultCachePath(),
} = {}) {
  let cached = readDiskCache(cachePath);
  let inFlight = null;
  let consecutiveFailures = 0;
  let backoffUntil = 0;
  let lastError = null;

  function withStaleNote(usage, errorMessage) {
    return {
      ...usage,
      error: `${errorMessage}（显示上次缓存数据）`,
    };
  }

  async function runFreshFetch() {
    try {
      const stdout = await execUsage();
      const parsed = parseAgyUsage(stdout);
      const usage = toMagpieUsage(parsed);
      const fetchedAt = now();
      cached = { fetchedAt, usage };
      consecutiveFailures = 0;
      backoffUntil = 0;
      lastError = null;
      writeDiskCache(cachePath, cached);
      return usage;
    } catch (err) {
      lastError = err?.message || "读取 agy usage 失败";
      if (err?.code !== "AGY_NOT_FOUND") {
        consecutiveFailures += 1;
        const delay = Math.min(
          COMPLIANCE.errorBackoffBaseMs * 2 ** (consecutiveFailures - 1),
          COMPLIANCE.errorBackoffMaxMs,
        );
        backoffUntil = now() + delay;
      }
      if (cached) return withStaleNote(cached.usage, lastError);
      return { windows: [], error: lastError };
    }
  }

  return {
    async getUsage() {
      const t = now();
      if (cached && t - cached.fetchedAt < COMPLIANCE.minRefreshIntervalMs) {
        return cached.usage;
      }
      if (t < backoffUntil) {
        if (cached) return withStaleNote(cached.usage, lastError || "冷却中");
        return { windows: [], error: lastError || "查询冷却中，稍后重试" };
      }
      if (!inFlight) {
        inFlight = runFreshFetch().finally(() => {
          inFlight = null;
        });
      }
      return inFlight;
    },
  };
}
