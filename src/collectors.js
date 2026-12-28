import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.js";
import { readT3ProviderSecret } from "./limits.js";
import {
  decodeCacheRecord,
  overrideRateTable,
  parseRateTable,
  resolveAliases,
} from "./usage.js";
import { readJson, safeError, stat } from "./util.js";

const number = (value) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const timestamp = (value) => {
  const parsed = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function readT3Settings() {
  return readJson(path.join(config.t3Userdata, "settings.json"), {}) ?? {};
}

// Fallback per-token rates (USD/token) used when T3's usage-model-rates.json is absent.
// T3's cached rate table always takes precedence when present.
const FALLBACK_MODEL_RATES = {
  "anthropic/claude-opus-4-6": { input_cost_per_token: 15e-6, output_cost_per_token: 75e-6, cache_read_input_token_cost: 1.5e-6, cache_creation_input_token_cost: 18.75e-6 },
  "anthropic/claude-opus-4-5": { input_cost_per_token: 15e-6, output_cost_per_token: 75e-6, cache_read_input_token_cost: 1.5e-6, cache_creation_input_token_cost: 18.75e-6 },
  "anthropic/claude-opus-5-5": { input_cost_per_token: 15e-6, output_cost_per_token: 75e-6, cache_read_input_token_cost: 1.5e-6, cache_creation_input_token_cost: 18.75e-6 },
  "anthropic/claude-sonnet-4-6": { input_cost_per_token: 3e-6, output_cost_per_token: 15e-6, cache_read_input_token_cost: 0.3e-6, cache_creation_input_token_cost: 3.75e-6 },
  "anthropic/claude-sonnet-4-5": { input_cost_per_token: 3e-6, output_cost_per_token: 15e-6, cache_read_input_token_cost: 0.3e-6, cache_creation_input_token_cost: 3.75e-6 },
  "anthropic/claude-sonnet-5-5": { input_cost_per_token: 3e-6, output_cost_per_token: 15e-6, cache_read_input_token_cost: 0.3e-6, cache_creation_input_token_cost: 3.75e-6 },
  "anthropic/claude-haiku-4-5": { input_cost_per_token: 1e-6, output_cost_per_token: 5e-6, cache_read_input_token_cost: 0.1e-6, cache_creation_input_token_cost: 1.25e-6 },
  "anthropic/claude-haiku-5-5": { input_cost_per_token: 1e-6, output_cost_per_token: 5e-6, cache_read_input_token_cost: 0.1e-6, cache_creation_input_token_cost: 1.25e-6 },
  "openai/gpt-5": { input_cost_per_token: 1.25e-6, output_cost_per_token: 10e-6, cache_read_input_token_cost: 0.125e-6 },
  "openai/gpt-5-codex": { input_cost_per_token: 1.25e-6, output_cost_per_token: 10e-6, cache_read_input_token_cost: 0.125e-6 },
  "openai/gpt-5.1-codex": { input_cost_per_token: 1.25e-6, output_cost_per_token: 10e-6, cache_read_input_token_cost: 0.125e-6 },
  "openai/gpt-5.1-codex-mini": { input_cost_per_token: 0.25e-6, output_cost_per_token: 2e-6, cache_read_input_token_cost: 0.025e-6 },
  "openai/gpt-5.2-codex": { input_cost_per_token: 1.75e-6, output_cost_per_token: 14e-6, cache_read_input_token_cost: 0.175e-6 },
  "openai/gpt-5.3-codex": { input_cost_per_token: 1.75e-6, output_cost_per_token: 14e-6, cache_read_input_token_cost: 0.175e-6 },
  "openai/gpt-5.4": { input_cost_per_token: 2.5e-6, output_cost_per_token: 15e-6, cache_read_input_token_cost: 0.25e-6 },
  "openai/o3": { input_cost_per_token: 2e-6, output_cost_per_token: 8e-6, cache_read_input_token_cost: 0.5e-6 },
  "openai/o4-mini": { input_cost_per_token: 1.1e-6, output_cost_per_token: 4.4e-6, cache_read_input_token_cost: 0.275e-6 },
  "gemini/gemini-2.5-pro": { input_cost_per_token: 1.25e-6, output_cost_per_token: 10e-6, cache_read_input_token_cost: 0.125e-6 },
  "gemini/gemini-2.5-flash": { input_cost_per_token: 0.3e-6, output_cost_per_token: 2.5e-6, cache_read_input_token_cost: 0.03e-6 },
  "moonshot/kimi-k2": { input_cost_per_token: 0.6e-6, output_cost_per_token: 2.5e-6, cache_read_input_token_cost: 0.15e-6 },
  "moonshot/kimi-k2.5": { input_cost_per_token: 0.6e-6, output_cost_per_token: 3e-6, cache_read_input_token_cost: 0.15e-6 },
  "zai/glm-4.7": { input_cost_per_token: 0.6e-6, output_cost_per_token: 2.2e-6, cache_read_input_token_cost: 0.11e-6 },
  "deepseek/deepseek-chat": { input_cost_per_token: 0.27e-6, output_cost_per_token: 1.1e-6, cache_read_input_token_cost: 0.07e-6 },
};

export function readPricing(settings) {
  const file = path.join(config.t3Userdata, "usage-model-rates.json");
  const cached = readJson(file, {});
  const mergedDoc = { ...FALLBACK_MODEL_RATES, ...(cached?.document && typeof cached.document === "object" ? cached.document : {}) };
  return {
    rates: parseRateTable(mergedDoc),
    overrides: overrideRateTable(settings.usagePriceOverrides),
    aliases: resolveAliases(settings.usageModelAliases),
    modelFilter: settings.usageModelFilter,
    fetchedAt: cached?.fetchedAtMs ? new Date(cached.fetchedAtMs).toISOString() : null,
    file,
  };
}

export function expandHome(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  if (trimmed === "~") return config.home;
  if (trimmed.startsWith("~/")) return path.join(config.home, trimmed.slice(2));
  return path.resolve(trimmed);
}

export function instanceEnvValue(instanceId, instance, name) {
  const entries = Array.isArray(instance?.environment) ? instance.environment : [];
  for (const entry of entries) {
    if (entry?.name !== name) continue;
    if (entry.valueRedacted === true) return readT3ProviderSecret(instanceId, name);
    if (typeof entry.value === "string" && entry.value.trim()) return entry.value;
  }
  return null;
}

function realpathOrResolve(dir) {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function buildAccountResolver(settings) {
  const byProvider = new Map();
  const configuredCount = new Map();
  const addMapping = (provider, dir, id, label) => {
    if (!dir) return false;
    const normalized = realpathOrResolve(dir);
    let list = byProvider.get(provider);
    if (!list) {
      list = [];
      byProvider.set(provider, list);
    }
    if (list.some((item) => item.dir === normalized)) return false;
    list.push({ dir: normalized, id, label });
    let set = configuredCount.get(provider);
    if (!set) {
      set = new Set();
      configuredCount.set(provider, set);
    }
    set.add(id);
    return true;
  };
  const countAccount = (provider, id) => {
    let set = configuredCount.get(provider);
    if (!set) {
      set = new Set();
      configuredCount.set(provider, set);
    }
    set.add(id);
  };

  const instances = settings?.providerInstances ?? {};
  // Default Claude and Codex instances may be omitted from settings.providerInstances.
  const defaultClaude = instances.claudeAgent;
  const defaultClaudeDir =
    expandHome(instanceEnvValue("claudeAgent", defaultClaude, "CLAUDE_CONFIG_DIR")) ??
    expandHome(defaultClaude?.config?.homePath) ??
    expandHome(process.env.CLAUDE_CONFIG_DIR) ??
    path.join(config.home, ".claude");
  addMapping("claude", defaultClaudeDir, "claudeAgent", defaultClaude?.displayName || "Claude");

  const defaultCodex = instances.codex;
  const defaultCodexDir =
    expandHome(instanceEnvValue("codex", defaultCodex, "CODEX_HOME")) ??
    expandHome(defaultCodex?.config?.homePath) ??
    expandHome(process.env.CODEX_HOME) ??
    path.join(config.home, ".codex");
  addMapping("codex", defaultCodexDir, "codex", defaultCodex?.displayName || "Codex");

  for (const [id, instance] of Object.entries(instances)) {
    if (!instance || typeof instance !== "object") continue;
    if (instance.driver === "claudeAgent") {
      const dir =
        expandHome(instanceEnvValue(id, instance, "CLAUDE_CONFIG_DIR")) ??
        expandHome(instance.config?.homePath);
      addMapping("claude", dir, id, instance.displayName || id);
    } else if (instance.driver === "codex") {
      const dir =
        expandHome(instanceEnvValue(id, instance, "CODEX_HOME")) ??
        expandHome(instance.config?.homePath);
      addMapping("codex", dir, id, instance.displayName || id);
    } else if (instance.driver === "acpRegistry" && instance.config?.agentId === "glm-acp-agent") {
      countAccount("zai", id);
    } else if (instance.driver === "antigravity") {
      countAccount("antigravity", id);
    } else if (instance.driver === "opencode") {
      countAccount("opencode", id);
    }
  }

  for (const list of byProvider.values()) {
    list.sort((a, b) => b.dir.length - a.dir.length);
  }

  const multiAccountProviders = new Set();
  for (const [provider, ids] of configuredCount) {
    if (ids.size > 1) multiAccountProviders.add(provider);
  }

  const signature = JSON.stringify(
    [...byProvider.entries()].map(([provider, list]) => [provider, list.map((item) => [item.dir, item.id, item.label])]),
  );

  const realpathCache = new Map();
  const canonicalPath = (filePath) => {
    const dir = path.dirname(filePath);
    if (!realpathCache.has(dir)) realpathCache.set(dir, realpathOrResolve(dir));
    return path.join(realpathCache.get(dir), path.basename(filePath));
  };

  const fallbackRoots = new Map();
  function fallbackAccount(provider, root, defaultName) {
    const key = `${provider}\0${root}`;
    if (fallbackRoots.has(key)) return fallbackRoots.get(key);
    const base = path.basename(root).replace(/^\.+/, "") || defaultName;
    const parent = path.basename(path.dirname(root));
    const existingLabels = new Set([
      ...(byProvider.get(provider) ?? []).map((item) => item.label.toLowerCase()),
      ...[...fallbackRoots.values()].filter((v) => v.provider === provider).map((v) => v.accountLabel.toLowerCase()),
    ]);
    const label = existingLabels.has(base.toLowerCase()) && parent ? `${base} (${parent})` : base;
    const entry = { provider, accountId: `${provider}:dir:${crypto.createHash("sha256").update(root).digest("hex").slice(0, 12)}`, accountLabel: label };
    fallbackRoots.set(key, entry);
    return entry;
  }

  function resolve(provider, filePath) {
    const list = byProvider.get(provider);
    if (!list || typeof filePath !== "string") return null;
    const normalized = canonicalPath(filePath);
    for (const item of list) {
      if (normalized === item.dir || normalized.startsWith(item.dir + path.sep)) {
        return { accountId: item.id, accountLabel: item.label };
      }
    }
    if (provider === "claude") {
      const marker = `${path.sep}projects${path.sep}`;
      const idx = normalized.lastIndexOf(marker);
      if (idx > 0) {
        const entry = fallbackAccount("claude", normalized.slice(0, idx), "Claude");
        return { accountId: entry.accountId, accountLabel: entry.accountLabel };
      }
    } else if (provider === "codex") {
      const marker = `${path.sep}sessions${path.sep}`;
      const idx = normalized.lastIndexOf(marker);
      if (idx > 0) {
        const entry = fallbackAccount("codex", normalized.slice(0, idx), "Codex");
        return { accountId: entry.accountId, accountLabel: entry.accountLabel };
      }
    }
    return null;
  }

  const dirs = (provider) => (byProvider.get(provider) ?? []).map((item) => item.dir);
  return { resolve, dirs, multiAccountProviders, signature };
}

// T3 rewrites its 46 MB usage cache only when it rescans, so reuse the decode until the file changes.
let t3UsageMemo = null;

// T3 puts the format version in the file name and deletes older files when it upgrades,
// so take the newest one instead of naming a version here.
export function findT3ScanCache(dir = config.t3Userdata) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    // Reported as missing below.
  }
  let best = null;
  for (const name of names) {
    const match = /^usage-scan-cache(?:-v(\d+))?\.json$/.exec(name);
    if (!match) continue;
    const version = Number(match[1] ?? 4);
    if (!best || version > best.version) best = { version, name };
  }
  return path.join(dir, best?.name ?? "usage-scan-cache.json");
}

export function readT3Usage(settings = {}, force = false) {
  const resolver = buildAccountResolver(settings);
  const file = findT3ScanCache();
  const info = stat(file);
  const changesInfo = stat(`${file}.changes`);
  const memoKey = info
    ? `${file}:${info.mtimeMs}:${info.size}:${changesInfo?.mtimeMs ?? 0}:${changesInfo?.size ?? 0}:${resolver.signature}`
    : null;
  let value;
  if (memoKey && t3UsageMemo?.key === memoKey) {
    value = t3UsageMemo.value;
  } else {
    value = decodeT3Usage(file, info, resolver);
    t3UsageMemo = memoKey && value.source.status !== "failed" ? { key: memoKey, value } : null;
  }
  const multiAccountProviders = new Set(resolver.multiAccountProviders);
  if ((value.claudeDirs?.length ?? 0) > 1) multiAccountProviders.add("claude");
  const cacheMtimeMs = value.savedAtMs ?? info?.mtimeMs ?? null;
  if (!value.scanned) return { ...value, multiAccountProviders, cacheMtimeMs };
  // T3 saves this cache only now and then, but its Usage page reads live transcripts.
  // Read what Claude wrote after the last save so both show the same numbers.
  const unsaved = readUnsavedClaudeUsage(value.scanned, value.claudeDirs, cacheMtimeMs, resolver, force);
  if (unsaved.length === 0) return { ...value, multiAccountProviders, cacheMtimeMs };
  return {
    ...value,
    records: [...value.records, ...unsaved],
    multiAccountProviders,
    cacheMtimeMs,
    source: { ...value.source, records: value.source.records + unsaved.length, unsavedRecords: unsaved.length },
  };
}

const claudeTailMemo = new Map();
let claudeListing = null;
let unsavedClaudeMemo = null;
const LISTING_TTL_MS = 15000;

function readUnsavedClaudeUsage(scanned, dirs, savedAtMs, resolver, force = false) {
  const memoKey = `${savedAtMs}:${resolver.signature}:${dirs.join("\0")}`;
  if (!force && unsavedClaudeMemo?.key === memoKey && Date.now() - unsavedClaudeMemo.at < LISTING_TTL_MS) {
    return unsavedClaudeMemo.records;
  }
  const records = [];
  const live = new Set();
  for (const [file, saved] of scanned) {
    const info = stat(file);
    // T3 saves size -1 for files it must re-read from the start; duplicates merge by request id.
    const scannedSize = Math.max(0, saved.size);
    if (info && (saved.size < 0 ? info.mtimeMs > saved.mtimeMs + 1 : info.size > scannedSize)) {
      live.add(file);
      const account = resolver.resolve("claude", file);
      for (const record of claudeTail(file, scannedSize, info.size)) {
        records.push(account ? { ...record, ...account } : record);
      }
    }
  }
  // New transcripts started after the save are not in the cache at all.
  for (const file of listClaudeTranscripts(dirs, force)) {
    if (scanned.has(file)) continue;
    const info = stat(file);
    if (!info || info.mtimeMs < savedAtMs - 60000) continue;
    live.add(file);
    const account = resolver.resolve("claude", file);
    for (const record of claudeTail(file, 0, info.size)) {
      records.push(account ? { ...record, ...account } : record);
    }
  }
  for (const file of claudeTailMemo.keys()) if (!live.has(file)) claudeTailMemo.delete(file);
  unsavedClaudeMemo = { key: memoKey, at: Date.now(), records };
  return records;
}

function listClaudeTranscripts(dirs, force = false) {
  const key = dirs.join("\0");
  if (!force && claudeListing?.key === key && Date.now() - claudeListing.at < LISTING_TTL_MS) return claudeListing.files;
  const files = [];
  for (const dir of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(dir, { recursive: true });
    } catch {
      continue;
    }
    for (const name of names) if (String(name).endsWith(".jsonl")) files.push(path.join(dir, String(name)));
  }
  claudeListing = { key, at: Date.now(), files };
  return files;
}

function claudeTail(file, from, size) {
  const held = claudeTailMemo.get(file);
  if (held?.from === from && held.size === size) return held.records;
  let text;
  try {
    const handle = fs.openSync(file, "r");
    try {
      const buffer = Buffer.alloc(size - from);
      fs.readSync(handle, buffer, 0, buffer.length, from);
      text = buffer.toString("utf8");
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return [];
  }
  const lines = text.split("\n");
  // A half-written last line is read again once Claude finishes it.
  lines.pop();
  const records = [];
  for (const line of lines) if (line.includes('"usage"')) records.push(...parseClaudeLine(line));
  claudeTailMemo.set(file, { from, size, records });
  return records;
}

function tokenCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

// Mirrors T3's parseClaudeLine (apps/server/src/provider/Drivers/claudeUsage.ts).
function parseClaudeLine(line) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return [];
  }
  const message = record?.message;
  const usage = message?.usage;
  if (record?.type !== "assistant" || typeof usage !== "object" || usage === null) return [];
  const timestampMs = Date.parse(record.timestamp);
  const model = typeof message.model === "string" ? message.model : "";
  if (!Number.isFinite(timestampMs) || !model || model === "<synthetic>") return [];
  const messageId = typeof message.id === "string" ? message.id : null;
  const requestId = typeof record.requestId === "string" ? record.requestId : null;
  const dedupeKey = messageId === null && requestId === null ? null : `${messageId ?? ""}:${requestId ?? ""}`;
  const sessionId = typeof record.sessionId === "string" ? record.sessionId : "";
  const speed = usage.speed === "fast" ? "fast" : "standard";
  const toRecord = (source, recordModel, key, reportedCostUsd) => ({
    provider: "claude",
    timestampMs,
    model: recordModel,
    sessionId,
    totals: {
      uncachedInputTokens: tokenCount(source.input_tokens),
      cachedInputTokens: tokenCount(source.cache_read_input_tokens),
      cacheCreationTokens: tokenCount(source.cache_creation_input_tokens),
      outputTokens: tokenCount(source.output_tokens),
      reasoningTokens: 0,
    },
    cacheCreation1hTokens: tokenCount(source.cache_creation?.ephemeral_1h_input_tokens),
    reportedCostUsd,
    speed,
    dedupeKey: key,
  });
  const cost = typeof record.costUSD === "number" && Number.isFinite(record.costUSD) ? record.costUSD : null;
  const records = [toRecord(usage, model, dedupeKey, cost)];
  // Advisor calls run on another model and appear only in `iterations`.
  for (const [index, iteration] of (Array.isArray(usage.iterations) ? usage.iterations : []).entries()) {
    if (iteration?.type !== "advisor_message") continue;
    const advisorModel = typeof iteration.model === "string" ? iteration.model : "";
    if (!advisorModel || advisorModel === "<synthetic>") continue;
    records.push(toRecord(iteration, advisorModel, dedupeKey === null ? null : `${dedupeKey}:advisor:${index}`, null));
  }
  return records;
}

// From v23, a forked Claude transcript stores [path, start, count] in place of records
// it shares with an earlier file. Returns null when such a reference cannot be followed.
function decodeCacheRows(entry, provider, doc, decodedByFile) {
  const sessionId = typeof entry.session === "number" ? doc.sessions[entry.session] : undefined;
  const rows = [];
  for (const row of entry.r) {
    if (sessionId !== undefined && Array.isArray(row) && row.length === 3) {
      const [source, start, count] = row;
      const shared = decodedByFile.get(source)?.slice(start, start + count);
      if (!shared || shared.length !== count) return null;
      for (const record of shared) rows.push(record ? { ...record, sessionId } : null);
    } else {
      // Keep undecodable rows as null so later references still line up.
      rows.push(decodeCacheRecord(row, provider, doc.models, doc.sessions, doc.version));
    }
  }
  return rows;
}

function decodeT3Usage(file, info, resolver) {
  const document = readJson(file);
  if (!document || !Array.isArray(document.models) || !Array.isArray(document.sessions)) {
    return {
      records: [],
      scannedFiles: new Set(),
      source: {
        id: "t3-cache",
        label: "T3 Code",
        status: info ? "failed" : "missing",
        message: info ? "The T3 usage cache could not be decoded." : "T3 Code not detected; reading standalone harnesses directly.",
        updatedAt: info?.mtime.toISOString() ?? null,
      },
    };
  }
  const records = [];
  const providers = {};
  const scanned = new Map();
  const scannedFiles = new Set();
  const claudeDirs = new Set();
  // Between full saves T3 writes only the files that changed, next to the snapshot they belong to.
  const changesFile = `${file}.changes`;
  const changes = document.baseId ? readJson(changesFile) : null;
  const usableChanges = changes && changes.baseId === document.baseId && Array.isArray(changes.models) && Array.isArray(changes.sessions) ? changes : null;
  const savedAtMs = Math.max(info?.mtimeMs ?? 0, usableChanges ? stat(changesFile)?.mtimeMs ?? 0 : 0);
  const entries = new Map();
  for (const doc of usableChanges ? [document, usableChanges] : [document]) {
    for (const [entryFile, entry] of Object.entries(doc.files ?? {})) entries.set(entryFile, { entry, doc });
    for (const [key, value] of Object.entries(doc.sources ?? {})) {
      if (key.startsWith("claude\0") && typeof value?.dir === "string") claudeDirs.add(value.dir);
    }
  }
  const decodedByFile = new Map();
  let malformedFiles = 0;
  for (const [entryFile, { entry, doc }] of entries) {
    if (!entry || !Array.isArray(entry.r) || !Array.isArray(entry.t) || !entry.p) {
      malformedFiles += 1;
      continue;
    }
    const provider = entry.p;
    const own = decodeCacheRows(entry, provider, doc, decodedByFile);
    if (!own) {
      malformedFiles += 1;
      continue;
    }
    if (typeof doc.version === "number" && doc.version >= 23 && provider === "claude") decodedByFile.set(entryFile, own);
    scannedFiles.add(realpathOrResolve(entryFile));
    if (provider === "claude" && Number.isFinite(entry.s)) scanned.set(entryFile, { size: entry.s, mtimeMs: entry.m ?? 0 });
    const account = resolver?.resolve(provider, entryFile) ?? null;
    providers[provider] ??= { files: 0, records: 0 };
    providers[provider].files += 1;
    let count = 0;
    const add = (record) => {
      if (!record) return;
      count += 1;
      records.push(account ? { ...record, ...account } : record);
    };
    for (const record of own) add(record);
    for (const row of entry.t) add(decodeCacheRecord(row, provider, doc.models, doc.sessions, doc.version));
    providers[provider].records += count;
  }
  return {
    records,
    scanned,
    scannedFiles,
    savedAtMs,
    claudeDirs: [...claudeDirs],
    source: {
      id: "t3-cache",
      label: "T3 supported providers",
      status: malformedFiles > 0 ? "partial" : "ok",
      message: malformedFiles > 0 ? `${malformedFiles} cache entries were skipped.` : null,
      updatedAt: savedAtMs ? new Date(savedAtMs).toISOString() : null,
      files: entries.size,
      records: records.length,
      providers,
    },
  };
}

function zaiInstanceIds(settings) {
  const ids = new Set();
  for (const [id, instance] of Object.entries(settings.providerInstances ?? {})) {
    if (instance?.driver === "acpRegistry" && instance?.config?.agentId === "glm-acp-agent") ids.add(id);
  }
  if (ids.size === 0) ids.add("acpRegistry_glm_agent");
  return ids;
}

// Mirrors T3's antigravityRateModel (AntigravityUsage/antigravityUsageReader.ts) and prefixes
// bare Gemini model IDs to match first-party `gemini/*` entries in usage-model-rates.json.
function antigravityRateModel(model) {
  const base =
    model.startsWith("gemini-") && /-[bh]$/.test(model)
      ? model.slice(0, -2)
      : model.replace(/(?:-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r))+$/, "");
  const special = {
    "gemini-3.7-flash-safety-le": "gemini-3.7-flash",
    "gemini-pro-orchestrator-neon": "gemini-4-neon",
    "gemini-pro-orchestrator-argon": "gemini-4-argon",
    "gemini-pro-orchestrator-g1-pro": "gemini-4-argon",
    "gemini-pro-orchestrator": "gemini-4-carbon",
  }[model];
  const normalized = /^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model)
    ? "gemini-3.5-flash"
    : special ?? (base === "gemini-3-flash" ? "gemini-3-flash-preview" : base);
  return normalized.startsWith("gemini-") ? `gemini/${normalized}` : normalized;
}

let antigravityMemo = null;

// T3 keeps Antigravity usage in its own cache, covering chats started outside T3 as well.
// One call can be saved under several ids and in several databases, so copies sharing any id merge.
export function readT3AntigravityUsage(file = path.join(config.t3Userdata, "usage-antigravity-cache-v1.json")) {
  const info = stat(file);
  if (!info) return null;
  const key = `${file}:${info.mtimeMs}:${info.size}`;
  if (antigravityMemo?.key === key) return antigravityMemo.value;
  const document = readJson(file);
  if (!Array.isArray(document?.strings) || typeof document.databases !== "object" || document.databases === null) return null;
  const { strings } = document;
  const learned = new Map();
  for (const entry of Object.values(document.databases)) {
    for (const [id, name] of entry?.m ?? []) {
      const model = name === null ? null : strings[name] ?? null;
      const held = learned.get(id);
      if (held === undefined) learned.set(id, model);
      else if (held !== model && (held === null || model === null || antigravityRateModel(held) !== antigravityRateModel(model))) learned.set(id, null);
    }
  }
  const groups = [];
  const byKey = new Map();
  const find = (group) => {
    while (group.parent) group = group.parent;
    return group;
  };
  const merge = (target, source) => {
    source.parent = target;
    if (source.modelQuality > target.modelQuality) {
      target.model = source.model;
      target.modelQuality = source.modelQuality;
    }
    if (source.timeQuality > target.timeQuality || (source.timeQuality === target.timeQuality && source.timestampMs < target.timestampMs)) {
      target.timestampMs = source.timestampMs;
      target.timeQuality = source.timeQuality;
    }
    for (const name of Object.keys(target.totals)) target.totals[name] = Math.max(target.totals[name], source.totals[name]);
  };
  let skipped = 0;
  for (const entry of Object.values(document.databases)) {
    for (const row of entry?.c ?? []) {
      if (!Array.isArray(row) || row.length < 13 || !Number.isFinite(row[0]) || !Array.isArray(row[12]) || !row.slice(3, 8).every(Number.isFinite)) {
        skipped += 1;
        continue;
      }
      const [timestampMs, modelIndex, sessionIndex, uncached, cached, created, output, reasoning, dedupeKey, modelId, quality, timeQuality, keys] = row;
      const known = learned.get(modelId);
      const saved = strings[modelIndex];
      let group = {
        parent: null,
        timestampMs,
        timeQuality,
        model: (quality === 4 && saved) || known || saved || (modelId > 0 ? `antigravity-model-${modelId}` : "antigravity-unknown"),
        modelQuality: quality === 4 ? 4 : known ? 3 : quality,
        sessionId: strings[sessionIndex] ?? "",
        dedupeKey,
        totals: {
          uncachedInputTokens: uncached,
          cachedInputTokens: cached,
          cacheCreationTokens: created,
          outputTokens: output,
          reasoningTokens: reasoning,
        },
      };
      groups.push(group);
      for (const id of keys) {
        const held = byKey.get(id);
        if (held) {
          const root = find(held);
          if (root !== group) {
            merge(root, group);
            group = root;
          }
        }
        byKey.set(id, group);
      }
    }
  }
  const records = groups
    .filter((group) => !group.parent)
    .map(({ timestampMs, model, sessionId, dedupeKey, totals }) => ({
      provider: "antigravity",
      timestampMs,
      model,
      rateModel: antigravityRateModel(model),
      sessionId,
      totals,
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: dedupeKey ?? null,
    }));
  const value = {
    records,
    savedAtMs: info.mtimeMs,
    source: {
      id: "antigravity-cache",
      label: "Antigravity",
      status: skipped > 0 ? "partial" : "ok",
      message: skipped > 0 ? `${skipped} Antigravity records could not be read.` : null,
      updatedAt: info.mtime.toISOString(),
      records: records.length,
    },
  };
  antigravityMemo = { key, value };
  return value;
}

function openCodeRateModel(model) {
  if (model.startsWith("opencode-go/")) return `opencode_go/${model.slice("opencode-go/".length)}`;
  if (model.startsWith("opencode/")) return model.slice("opencode/".length);
  return undefined;
}

let t3StateMemo = null;
const STATE_MEMO_TTL_MS = 15000;

export function readT3StateUsage(settings, sinceMs = 0, { coveredUntil = new Map() } = {}) {
  const file = path.join(config.t3Userdata, "statev2.sqlite");
  const info = stat(file);
  if (!info) {
    return {
      records: [],
      sources: [
        { id: "t3-state", label: "T3 state database", status: "missing", message: "T3 state database not found.", updatedAt: null },
      ],
    };
  }
  const wal = stat(`${file}-wal`);
  const zaiInstances = zaiInstanceIds(settings);
  const querySinceMs = Math.max(0, sinceMs - 36 * 3600000);
  const stateKey = [
    info.mtimeMs,
    info.size,
    wal?.mtimeMs ?? 0,
    wal?.size ?? 0,
    [...coveredUntil].sort().join(","),
    [...zaiInstances].sort().join(","),
  ].join("|");
  if (
    t3StateMemo &&
    t3StateMemo.key === stateKey &&
    Date.now() - t3StateMemo.at < STATE_MEMO_TTL_MS &&
    t3StateMemo.querySinceMs <= querySinceMs
  ) {
    return {
      records: t3StateMemo.records.filter((r) => r.timestampMs >= querySinceMs),
      sources: t3StateMemo.sources,
    };
  }
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 3000;");
    // Drive the join from provider_threads (small table) via CROSS JOIN so SQLite uses
    // provider_turns(provider_thread_id, ordinal) instead of full-scanning the multi-GB turns table.
    const rows = db.prepare(`
      SELECT t.provider_turn_id AS turn_id,
             t.provider_thread_id AS session_id,
             COALESCE(t.completed_at, t.started_at) AS happened_at,
             t.payload_json AS turn_json,
             r.payload_json AS run_json,
             th.driver AS driver,
             th.provider_instance_id AS instance_id
      FROM orchestration_v2_projection_provider_threads th
      CROSS JOIN orchestration_v2_projection_provider_turns t
        ON t.provider_thread_id = th.provider_thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts a
        ON a.attempt_id = t.run_attempt_id
      LEFT JOIN orchestration_v2_projection_runs r
        ON r.run_id = a.run_id
      WHERE th.driver IN ('acpRegistry', 'antigravity', 'opencode')
        AND json_extract(t.payload_json, '$.turnTokenUsage.usageStatus') IN ('complete', 'partial')
        AND COALESCE(t.completed_at, t.started_at) >= ?
    `).all(new Date(querySinceMs).toISOString());
    const records = [];
    const counts = {
      zai: { label: "Z.ai / GLM", records: 0, skipped: 0 },
      antigravity: { label: "Antigravity", records: 0, skipped: 0 },
      opencode: { label: "OpenCode", records: 0, skipped: 0 },
    };
    for (const row of rows) {
      let provider = null;
      if (row.driver === "acpRegistry") {
        if (zaiInstances.has(row.instance_id)) provider = "zai";
      } else if (row.driver === "antigravity") {
        provider = "antigravity";
      } else if (row.driver === "opencode") {
        provider = "opencode";
      }
      if (!provider) continue;

      const happenedAt = timestamp(row.happened_at);
      // Another source already has this provider's calls up to a point; only add later turns.
      const covered = coveredUntil.get(provider);
      if (covered !== undefined && (!happenedAt || happenedAt <= covered)) continue;

      const turn = JSON.parse(row.turn_json);
      const run = row.run_json ? JSON.parse(row.run_json) : {};
      const usage = turn.turnTokenUsage;
      const model = run.modelSelection?.model;
      if (!model || !happenedAt || !Number.isFinite(usage?.inputTokens) || !Number.isFinite(usage?.outputTokens)) {
        counts[provider].skipped += 1;
        continue;
      }
      const cached = Math.max(0, number(usage.cachedInputTokens));
      const created = Math.max(0, number(usage.cacheCreationTokens));
      const configuredName = settings.providerInstances?.[row.instance_id]?.displayName;
      const accountLabel = configuredName || (row.instance_id === provider || row.instance_id === "acpRegistry_glm_agent" ? counts[provider].label : row.instance_id);
      const rateModel =
        provider === "zai"
          ? `zai/${model}`
          : provider === "antigravity"
            ? antigravityRateModel(model)
            : openCodeRateModel(model);
      records.push({
        provider,
        accountId: row.instance_id,
        accountLabel,
        timestampMs: happenedAt,
        model,
        rateModel,
        sessionId: row.session_id,
        totals: {
          uncachedInputTokens: Math.max(0, usage.inputTokens - cached - created),
          cachedInputTokens: cached,
          cacheCreationTokens: created,
          outputTokens: Math.max(0, usage.outputTokens),
          reasoningTokens: Math.max(0, number(usage.reasoningTokens)),
        },
        reportedCostUsd: null,
        speed: "standard",
        dedupeKey: `${provider}:${row.turn_id}`,
      });
      counts[provider].records += 1;
    }
    const sources = Object.entries(counts)
      .filter(([id, entry]) => id === "zai" || entry.records > 0 || entry.skipped > 0)
      .map(([id, entry]) => ({
        id,
        label: entry.label,
        status: entry.skipped > 0 ? "partial" : "ok",
        message: entry.skipped > 0 ? `${entry.skipped} recorded turns lacked a model or complete counters.` : null,
        updatedAt: info.mtime.toISOString(),
        records: entry.records,
      }));
    t3StateMemo = { key: stateKey, at: Date.now(), querySinceMs, records, sources };
    return { records, sources };
  } catch (error) {
    return {
      records: [],
      sources: [
        { id: "t3-state", label: "T3 state database", status: "failed", message: safeError(error), updatedAt: info.mtime.toISOString() },
      ],
    };
  } finally {
    db?.close();
  }
}

// Kimi Code keeps each session's log at <workspace>/<session>/agents/main/wire.jsonl; probing that
// path skips walking ~2,000 file-history and log folders one await at a time.
async function listKimiCodeWireFiles(root, sinceMs, output, errors) {
  const listDirs = async (dir) =>
    (await fs.promises.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => path.join(dir, entry.name));
  let workspaces;
  try {
    workspaces = await listDirs(root);
  } catch (error) {
    if (error?.code !== "ENOENT") errors.push(`${root}: ${safeError(error)}`);
    return;
  }
  const sessions = (await Promise.all(workspaces.map((dir) => listDirs(dir).catch(() => [])))).flat();
  const found = await Promise.all(sessions.map(async (session) => {
    const file = path.join(session, "agents", "main", "wire.jsonl");
    const info = await fs.promises.stat(file).catch(() => null);
    return info?.isFile() && info.mtimeMs >= sinceMs - 36 * 3600000 ? file : null;
  }));
  for (const file of found) if (file) output.push(file);
}

async function listWireFiles(root, sinceMs, output, errors) {
  if (root === config.kimiSessions) return listKimiCodeWireFiles(root, sinceMs, output, errors);
  let entries;
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error?.code !== "ENOENT") errors.push(`${root}: ${safeError(error)}`);
    return;
  }
  for (const entry of entries) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) await listWireFiles(file, sinceMs, output, errors);
    else if (entry.isFile() && entry.name === "wire.jsonl") {
      const info = await fs.promises.stat(file).catch(() => null);
      if (info && info.mtimeMs >= sinceMs - 36 * 3600000) output.push(file);
    }
  }
}

// Kimi Code logs models as `kimi-code/<id>` (e.g. `kimi-code/k3.1-pro`); the shared rate
// table prices the same models under Moonshot's first-party names (`moonshot/kimi-k3.1-pro`).
function kimiRateModel(model) {
  const id = model.startsWith("kimi-code/") ? model.slice("kimi-code/".length) : model;
  if (id.includes("/")) return undefined;
  return `moonshot/${id.startsWith("kimi-") ? id : `kimi-${id}`}`;
}

async function readKimiFile(file, root, sinceMs, records) {
  const relative = path.relative(root, file).split(path.sep);
  const sessionId = relative.slice(0, 2).join("/");
  const input = fs.createReadStream(file, { encoding: "utf8" });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  try {
    for await (const line of lines) {
      lineNumber += 1;
      if (!line.includes('"usage.record"') || !line.includes('"turn"')) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type !== "usage.record" || event.usageScope !== "turn") continue;
      const happenedAt = timestamp(event.time);
      if (!happenedAt || happenedAt < sinceMs || !event.model) continue;
      const usage = event.usage ?? {};
      records.push({
        provider: "kimi",
        timestampMs: happenedAt,
        model: event.model,
        rateModel: kimiRateModel(event.model),
        sessionId,
        totals: {
          uncachedInputTokens: Math.max(0, number(usage.inputOther)),
          cachedInputTokens: Math.max(0, number(usage.inputCacheRead)),
          cacheCreationTokens: Math.max(0, number(usage.inputCacheCreation)),
          outputTokens: Math.max(0, number(usage.output)),
          reasoningTokens: 0,
        },
        reportedCostUsd: null,
        speed: "standard",
        // Keyed by session, not absolute path, so a log copied between Kimi homes is counted once.
        dedupeKey: `kimi:${sessionId}:${lineNumber}`,
      });
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

// Kimi appends to its session logs; a file whose size and mtime are unchanged has the same records.
const kimiFileMemo = new Map();
const kimiInFlight = new Map();

async function readKimiFileCached(file, root) {
  const info = stat(file);
  const key = info ? `${info.mtimeMs}:${info.size}` : null;
  let held = kimiFileMemo.get(file);
  if (key && held?.key === key) return held.records;
  const flightKey = key ? `${file}\0${key}` : null;
  if (flightKey && kimiInFlight.has(flightKey)) return kimiInFlight.get(flightKey);
  const task = (async () => {
    const parsed = [];
    await readKimiFile(file, root, 0, parsed);
    if (key) kimiFileMemo.set(file, { key, records: parsed });
    return parsed;
  })();
  if (flightKey) {
    kimiInFlight.set(flightKey, task);
    task.finally(() => { if (kimiInFlight.get(flightKey) === task) kimiInFlight.delete(flightKey); }).catch(() => {});
  }
  return task;
}

export async function readKimiUsage(sinceMs) {
  const roots = [...new Set([config.kimiSessions, config.legacyKimiSessions])];
  const files = [];
  const discoveryErrors = [];
  for (const root of roots) await listWireFiles(root, sinceMs, files, discoveryErrors);
  const records = [];
  const errors = [...discoveryErrors];
  const listed = new Set(files);
  for (const held of kimiFileMemo.keys()) if (!listed.has(held) && !fs.existsSync(held)) kimiFileMemo.delete(held);
  const CONCURRENCY = 8;
  for (let start = 0; start < files.length; start += CONCURRENCY) {
    const batch = files.slice(start, start + CONCURRENCY);
    await Promise.all(batch.map(async (file) => {
      const root = roots.find((candidate) => file.startsWith(candidate + path.sep)) ?? roots[0];
      try {
        const parsed = await readKimiFileCached(file, root);
        for (const record of parsed) if (record.timestampMs >= sinceMs) records.push(record);
      } catch (error) {
        errors.push(`${path.basename(path.dirname(path.dirname(file)))}: ${safeError(error)}`);
      }
    }));
  }
  const latest = files.map((file) => stat(file)?.mtimeMs ?? 0).sort((a, b) => b - a)[0] ?? 0;
  return {
    records,
    source: {
      id: "kimi",
      label: "Kimi Code",
      status: errors.length > 0 ? "partial" : files.length === 0 ? "missing" : "ok",
      message: errors.length > 0 ? errors[0] : files.length === 0 ? "No Kimi session logs found in the selected period." : null,
      updatedAt: latest > 0 ? new Date(latest).toISOString() : null,
      files: files.length,
      records: records.length,
    },
  };
}

/* ---------- Standalone multi-harness collectors (Claude Code, Codex CLI, OpenCode) ---------- */

const standaloneClaudeMemo = new Map();
const standaloneCodexMemo = new Map();
let standaloneOpenCodeMemo = null;

function listJsonlFiles(roots, sinceMs) {
  const files = [];
  const seen = new Set();
  for (const root of roots) {
    if (!root) continue;
    let names;
    try {
      names = fs.readdirSync(root, { recursive: true });
    } catch {
      continue;
    }
    for (const name of names) {
      const str = String(name);
      if (!str.endsWith(".jsonl")) continue;
      const full = realpathOrResolve(path.join(root, str));
      if (seen.has(full)) continue;
      const info = stat(full);
      if (!info?.isFile() || info.mtimeMs < sinceMs - 36 * 3600000) continue;
      seen.add(full);
      files.push({ file: full, info });
    }
  }
  return files;
}

export function readStandaloneClaudeUsage(sinceMs, settings = {}, { scannedFiles = new Set(), extraDirs = [], force = false } = {}) {
  const resolver = buildAccountResolver(settings);
  // Every configured Claude account, plus folders T3 once tracked but no longer scans.
  const roots = [...new Set([
    config.claudeProjects,
    ...resolver.dirs("claude").map((dir) => path.join(dir, "projects")),
    ...extraDirs,
  ].map(realpathOrResolve))];
  const entries = listJsonlFiles(roots, sinceMs);
  const records = [];
  let filesRead = 0;
  let latestMtime = 0;

  for (const { file, info } of entries) {
    if (scannedFiles.has(file)) continue;
    filesRead += 1;
    if (info.mtimeMs > latestMtime) latestMtime = info.mtimeMs;
    const key = `${info.mtimeMs}:${info.size}`;
    let parsed = !force ? standaloneClaudeMemo.get(file) : null;
    if (!parsed || parsed.key !== key) {
      const fileRecords = claudeTail(file, 0, info.size);
      parsed = { key, records: fileRecords };
      standaloneClaudeMemo.set(file, parsed);
    }
    const account = resolver.resolve("claude", file);
    for (const record of parsed.records) {
      if (record.timestampMs >= sinceMs) {
        records.push(account ? { ...record, ...account } : record);
      }
    }
  }

  return {
    records,
    source: {
      id: "claude-code",
      label: "Claude Code",
      status: filesRead > 0 ? "ok" : "missing",
      message: filesRead === 0 ? "No standalone Claude Code logs outside cache." : null,
      updatedAt: latestMtime > 0 ? new Date(latestMtime).toISOString() : null,
      files: filesRead,
      records: records.length,
    },
  };
}

function parseCodexFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const records = [];
  let sessionId = path.basename(file, ".jsonl");
  let currentModel = "";
  let prevTotalTokens = -1;
  let lineNumber = 0;

  for (const line of text.split("\n")) {
    lineNumber += 1;
    if (!line || (!line.includes('"token_count"') && !line.includes('"turn_context"') && !line.includes('"session_meta"'))) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj?.type === "session_meta" && typeof obj.payload?.id === "string") {
      sessionId = obj.payload.id;
      continue;
    }
    if (obj?.type === "turn_context" && typeof obj.payload?.model === "string" && obj.payload.model) {
      currentModel = obj.payload.model;
      continue;
    }
    if (obj?.type !== "event_msg" || obj.payload?.type !== "token_count") continue;
    const info = obj.payload?.info;
    const last = info?.last_token_usage;
    const total = info?.total_token_usage;
    if (!last || typeof last !== "object") continue;
    const totalTokensSeen = tokenCount(total?.total_tokens);
    if (totalTokensSeen > 0 && totalTokensSeen === prevTotalTokens) continue;
    if (totalTokensSeen > 0) prevTotalTokens = totalTokensSeen;

    const happenedAt = timestamp(obj.timestamp);
    if (!happenedAt) continue;
    const model = currentModel || "codex";
    const input = tokenCount(last.input_tokens);
    const cached = Math.min(input, tokenCount(last.cached_input_tokens));
    const cacheWrite = tokenCount(last.cache_write_input_tokens);
    const output = tokenCount(last.output_tokens);
    const reasoning = tokenCount(last.reasoning_output_tokens);
    if (input + output + cacheWrite === 0) continue;

    records.push({
      provider: "codex",
      timestampMs: happenedAt,
      model,
      rateModel: model.includes("/") ? model : `openai/${model}`,
      sessionId,
      totals: {
        uncachedInputTokens: Math.max(0, input - cached),
        cachedInputTokens: cached,
        cacheCreationTokens: cacheWrite,
        outputTokens: output,
        reasoningTokens: reasoning,
      },
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: `codex:${sessionId}:${lineNumber}:${totalTokensSeen || happenedAt}`,
    });
  }
  return records;
}

export function readStandaloneCodexUsage(sinceMs, settings = {}, { scannedFiles = new Set(), cacheMtimeMs = null, force = false } = {}) {
  const resolver = buildAccountResolver(settings);
  const roots = [...new Set([config.codexSessions, ...resolver.dirs("codex").map((dir) => path.join(dir, "sessions"))].map(realpathOrResolve))];
  const entries = listJsonlFiles(roots, sinceMs);
  const records = [];
  let filesRead = 0;
  let latestMtime = 0;

  for (const { file, info } of entries) {
    // For files T3 has cached, add only what was written after its last save.
    const cached = scannedFiles.has(file);
    if (cached && (cacheMtimeMs === null || info.mtimeMs <= cacheMtimeMs)) continue;
    const fromMs = cached ? Math.max(sinceMs, cacheMtimeMs + 1) : sinceMs;
    filesRead += 1;
    if (info.mtimeMs > latestMtime) latestMtime = info.mtimeMs;
    const key = `${info.mtimeMs}:${info.size}`;
    let parsed = !force ? standaloneCodexMemo.get(file) : null;
    if (!parsed || parsed.key !== key) {
      parsed = { key, records: parseCodexFile(file) };
      standaloneCodexMemo.set(file, parsed);
    }
    const account = resolver.resolve("codex", file);
    for (const record of parsed.records) {
      if (record.timestampMs >= fromMs) {
        records.push(account ? { ...record, ...account } : record);
      }
    }
  }

  return {
    records,
    source: {
      id: "codex-cli",
      label: "Codex CLI",
      status: filesRead > 0 ? "ok" : "missing",
      message: filesRead === 0 ? "No standalone Codex logs outside cache." : null,
      updatedAt: latestMtime > 0 ? new Date(latestMtime).toISOString() : null,
      files: filesRead,
      records: records.length,
    },
  };
}

const OPENCODE_GATEWAYS = new Set(["opencode", "opencode-go"]);
const OPENCODE_DB_NAME = /^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/;

function parseOpenCodeMessage(rawData, fallback = {}) {
  if (typeof rawData !== "string" || !rawData.includes('"tokens"')) return null;
  let d;
  try {
    d = JSON.parse(rawData);
  } catch {
    return null;
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  if (d.role !== undefined && d.role !== "assistant") return null;
  const tokens = d.tokens;
  if (!tokens || typeof tokens !== "object") return null;
  const modelId =
    (typeof d.model?.id === "string" && d.model.id) ||
    (typeof d.model?.modelID === "string" && d.model.modelID) ||
    (typeof d.modelID === "string" && d.modelID) ||
    "";
  const providerId =
    (typeof d.model?.providerID === "string" && d.model.providerID) ||
    (typeof d.providerID === "string" && d.providerID) ||
    "";
  if (!modelId) return null;
  const happenedAt =
    typeof d.time?.created === "number" && Number.isFinite(d.time.created)
      ? d.time.created
      : Number(fallback.timestampMs);
  if (!Number.isFinite(happenedAt)) return null;

  const input = tokenCount(tokens.input);
  const reasoning = tokenCount(tokens.reasoning);
  // OpenCode stores reasoning separately from output; total billed output includes reasoning.
  const output = tokenCount(tokens.output) + reasoning;
  const cacheRead = tokenCount(tokens.cache?.read);
  const cacheWrite = tokenCount(tokens.cache?.write);
  if (input + output + cacheRead + cacheWrite === 0) return null;

  const id = fallback.id || (typeof d.id === "string" ? d.id : "");
  const sessionId = fallback.sessionId || (typeof d.sessionID === "string" ? d.sessionID : "");
  const free = OPENCODE_GATEWAYS.has(providerId) && modelId.endsWith("-free");
  const rateModel = providerId === "opencode-go" && !modelId.includes("/") ? `opencode_go/${modelId}` : undefined;
  const cost = d.cost;

  return {
    provider: "opencode",
    timestampMs: happenedAt,
    model: modelId,
    ...(rateModel ? { rateModel } : {}),
    sessionId: String(sessionId),
    totals: {
      uncachedInputTokens: input,
      cachedInputTokens: cacheRead,
      cacheCreationTokens: cacheWrite,
      outputTokens: output,
      reasoningTokens: reasoning,
    },
    // OpenCode records 0 for both free models and subscriptions; only gateway *-free models are truly $0.
    reportedCostUsd:
      typeof cost === "number" && Number.isFinite(cost) && (cost > 0 || (free && cost === 0)) ? cost : null,
    speed: "standard",
    dedupeKey: id ? `opencode:${id}` : null,
  };
}

function listOpenCodeDbs() {
  const found = [];
  try {
    const names = fs
      .readdirSync(config.opencodeData)
      .filter((name) => OPENCODE_DB_NAME.test(name))
      .sort((a, b) => (a === "opencode.db" ? -1 : b === "opencode.db" ? 1 : a.localeCompare(b)));
    for (const name of names) {
      const file = path.join(config.opencodeData, name);
      const info = stat(file);
      if (info?.isFile()) found.push({ file, info });
    }
  } catch {
    // OpenCode data directory does not exist.
  }
  if (found.length === 0) {
    const info = stat(config.opencodeDb);
    if (info?.isFile()) found.push({ file: config.opencodeDb, info });
  }
  return found;
}

export function readStandaloneOpenCodeUsage(sinceMs, { cachedProviders = new Set(), cacheMtimeMs = null, force = false } = {}) {
  const dbFiles = listOpenCodeDbs();
  if (dbFiles.length === 0) {
    return {
      records: [],
      source: { id: "opencode-db", label: "OpenCode", status: "missing", message: "OpenCode database not found.", updatedAt: null },
    };
  }
  // If T3 cache already includes OpenCode, only read messages created after the cache save.
  const effectiveSinceMs = cachedProviders.has("opencode") && cacheMtimeMs ? Math.max(sinceMs, cacheMtimeMs + 1) : sinceMs;
  const key = dbFiles
    .map(({ file, info }) => {
      const wal = stat(`${file}-wal`);
      return `${file}:${info.mtimeMs}:${info.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`;
    })
    .join("|");
  if (!force && standaloneOpenCodeMemo?.key === key && standaloneOpenCodeMemo.sinceMs <= effectiveSinceMs) {
    const filtered = standaloneOpenCodeMemo.records.filter((r) => r.timestampMs >= effectiveSinceMs);
    return { records: filtered, source: { ...standaloneOpenCodeMemo.source, records: filtered.length } };
  }

  const records = [];
  const seenKeys = new Set();
  let newestMtimeMs = 0;
  let hadTable = false;
  let errorMessage = null;

  for (const { file, info } of dbFiles) {
    newestMtimeMs = Math.max(newestMtimeMs, info.mtimeMs);
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 3000;");
      const tables = new Set(
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
      );
      if (!tables.has("message") && !tables.has("session_message")) continue;
      hadTable = true;

      const columnsOf = (table) =>
        new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));

      // Resolve forked OpenCode 2 sessions to their original (session, seq) so copied history counts once.
      const forks = new Map();
      if (
        tables.has("session_v2") &&
        tables.has("session_message") &&
        columnsOf("session_message").has("seq") &&
        columnsOf("session_v2").has("fork_boundary")
      ) {
        const resolved = db
          .prepare(`
            SELECT fork.id, fork.fork_session_id AS parent, fork.time_created AS created,
              (SELECT MAX(copied.seq) FROM session_message AS copied
               WHERE copied.session_id = fork.fork_session_id
                 AND CASE json_extract(fork.fork_boundary, '$.type')
                   WHEN 'through' THEN copied.seq <= boundary.seq
                   WHEN 'before' THEN copied.seq < boundary.seq
                 END) AS last_copied_seq
            FROM session_v2 AS fork
            JOIN session_message AS boundary
              ON boundary.session_id = fork.fork_session_id
             AND boundary.id = json_extract(fork.fork_boundary, '$.messageID')
            WHERE fork.fork_session_id IS NOT NULL AND json_valid(fork.fork_boundary)
          `)
          .all();
        for (const row of resolved) {
          if (typeof row.last_copied_seq !== "number" || typeof row.created !== "number") continue;
          forks.set(String(row.id), {
            parent: String(row.parent),
            lastCopiedSeq: row.last_copied_seq,
            created: row.created,
          });
        }
      }
      const originalOf = (sessionId, seq, created) => {
        const visited = new Set();
        let session = sessionId;
        for (
          let fork = forks.get(session);
          fork !== undefined && seq <= fork.lastCopiedSeq && created < fork.created && !visited.has(session);
          fork = forks.get(session)
        ) {
          visited.add(session);
          session = fork.parent;
        }
        return `${session}:${seq}`;
      };
      const originals = new Set();

      for (const table of ["message", "session_message"]) {
        if (!tables.has(table)) continue;
        const cols = columnsOf(table);
        const hasTime = cols.has("time_created");
        const hasSeq = table === "session_message" && forks.size > 0 && cols.has("seq");
        const where = [];
        const params = [];
        if (table === "session_message") where.push("type IN ('assistant', 'compaction')");
        if (hasTime) {
          where.push("time_created >= ?");
          params.push(effectiveSinceMs);
        }
        const sql = `SELECT id, session_id, ${hasTime ? "time_created" : "NULL"} AS time_created,
          ${hasSeq ? "seq" : "NULL"} AS seq, data
          FROM ${table}
          ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
          ORDER BY rowid ASC`;
        const rows = db.prepare(sql).all(...params);
        for (const row of rows) {
          const record = parseOpenCodeMessage(row.data, {
            id: typeof row.id === "string" ? row.id : "",
            sessionId: typeof row.session_id === "string" ? row.session_id : "",
            timestampMs: row.time_created,
          });
          if (!record || record.timestampMs < effectiveSinceMs) continue;
          if (typeof row.seq === "number") {
            const copyOf = originalOf(record.sessionId, row.seq, record.timestampMs);
            if (originals.has(copyOf)) continue;
            originals.add(copyOf);
          }
          if (record.dedupeKey) {
            if (seenKeys.has(record.dedupeKey)) continue;
            seenKeys.add(record.dedupeKey);
          }
          records.push(record);
        }
      }
    } catch (error) {
      errorMessage = safeError(error);
    } finally {
      db?.close();
    }
  }

  const updatedAt = newestMtimeMs > 0 ? new Date(newestMtimeMs).toISOString() : null;
  if (!hadTable && !errorMessage) {
    return {
      records: [],
      source: { id: "opencode-db", label: "OpenCode", status: "missing", message: "OpenCode message table not found.", updatedAt },
    };
  }
  const source = {
    id: "opencode-db",
    label: "OpenCode",
    status: errorMessage ? (records.length > 0 ? "partial" : "failed") : "ok",
    message: errorMessage,
    updatedAt,
    records: records.length,
  };
  if (!errorMessage) standaloneOpenCodeMemo = { key, sinceMs: effectiveSinceMs, records, source };
  return { records, source };
}

export async function collectAllUsage(settings, sinceMs, force = false) {
  const t3 = readT3Usage(settings, force);
  const hasT3Cache = t3.source?.status === "ok" || t3.source?.status === "partial";
  const cachedProviders = new Set(
    Object.entries(t3.source?.providers ?? {})
      .filter(([, counts]) => (counts?.records ?? 0) > 0)
      .map(([provider]) => provider),
  );
  const scannedFiles = t3.scannedFiles ?? new Set();
  const antigravity = cachedProviders.has("antigravity") ? null : readT3AntigravityUsage();
  const standaloneClaude = readStandaloneClaudeUsage(sinceMs, settings, { scannedFiles, extraDirs: t3.claudeDirs ?? [], force });
  const standaloneCodex = readStandaloneCodexUsage(sinceMs, settings, { scannedFiles, cacheMtimeMs: t3.cacheMtimeMs, force });
  const standaloneOpenCode = readStandaloneOpenCodeUsage(sinceMs, {
    cachedProviders,
    cacheMtimeMs: t3.cacheMtimeMs,
    force,
  });
  const coveredUntil = new Map([...cachedProviders].map((provider) => [provider, t3.cacheMtimeMs ?? Infinity]));
  if (antigravity) coveredUntil.set("antigravity", antigravity.savedAtMs);
  // OpenCode's own database holds every call, including the ones T3 started.
  if (standaloneOpenCode.source.status === "ok") coveredUntil.set("opencode", Infinity);
  const t3State = readT3StateUsage(settings, sinceMs, { coveredUntil });
  const kimi = await readKimiUsage(sinceMs);

  const sources = [
    // A cache that exists but cannot be read must show up, not silently shrink the numbers.
    ...(t3.source?.status !== "missing" ? [t3.source] : []),
    ...(antigravity ? [antigravity.source] : []),
    ...t3State.sources.filter((s) => s.status !== "missing" || hasT3Cache),
    ...(standaloneClaude.records.length > 0 || !hasT3Cache ? [standaloneClaude.source] : []),
    ...(standaloneCodex.records.length > 0 || !hasT3Cache ? [standaloneCodex.source] : []),
    ...(standaloneOpenCode.records.length > 0 || !hasT3Cache ? [standaloneOpenCode.source] : []),
    kimi.source,
  ];
  const records = [
    ...t3.records,
    ...(antigravity?.records ?? []),
    ...t3State.records,
    ...standaloneClaude.records,
    ...standaloneCodex.records,
    ...standaloneOpenCode.records,
    ...kimi.records,
  ];

  return {
    records,
    sources,
    multiAccountProviders: t3.multiAccountProviders ?? new Set(),
  };
}
