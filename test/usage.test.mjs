import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { COMPLIANCE, TERMS_REFERENCES } from "../compliance.mjs";
import * as pluginModule from "../index.mjs";
import { createUsageFetcher, parseAgyUsage, toMagpieUsage } from "../usage.mjs";

const SAMPLE_STDOUT = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.6,
              reset_time: "2026-12-13T03:26:46Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.9793,
              reset_time: "2026-12-09T11:53:55Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.5,
              reset_time: "2026-12-11T18:51:47Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
});

describe("hardcoded compliance policy", () => {
  it("freezes all policy constants and official ToS links", () => {
    assert.equal(Object.isFrozen(COMPLIANCE), true);
    assert.equal(Object.isFrozen(COMPLIANCE.allowedArgs), true);
    assert.equal(Object.isFrozen(COMPLIANCE.emptyModels), true);
    assert.equal(Object.isFrozen(TERMS_REFERENCES), true);

    assert.deepEqual([...COMPLIANCE.allowedArgs], ["usage", "--json"]);
    assert.ok(COMPLIANCE.minRefreshIntervalMs >= 120_000);
    assert.equal(TERMS_REFERENCES.antigravityAdditionalTerms, "https://antigravity.google/terms");
    assert.deepEqual(COMPLIANCE.emptyModels, {});
  });

  it("exports exactly one plugin function and zero proxy/model capabilities", async () => {
    const exportedFunctions = Object.entries(pluginModule).filter(([, v]) => typeof v === "function");
    assert.deepEqual(
      exportedFunctions.map(([k]) => k),
      ["AgyUsagePlugin"],
    );

    const hooks = await pluginModule.AgyUsagePlugin();
    const cfg = {};
    await hooks.config(cfg);

    assert.deepEqual(cfg.provider[COMPLIANCE.providerId].models, {});
    assert.deepEqual(await hooks.provider.models(), {});
    assert.deepEqual(await hooks.auth.loader(async () => ({ key: COMPLIANCE.localSentinelKey })), {});
  });
});

describe("agy usage parsing and mapping", () => {
  it("maps official agy usage --json groups into Magpie overview windows", () => {
    const parsed = parseAgyUsage(SAMPLE_STDOUT);
    const usage = toMagpieUsage(parsed);

    assert.equal(usage.plan, "CLI");
    assert.equal(usage.user, "本机 agy CLI");
    assert.deepEqual(usage.windows, [
      {
        name: "Gemini 7天",
        used: 40,
        resetsAt: "2026-12-13T03:26:46Z",
        span: 7 * 86400,
      },
      {
        name: "Gemini 5小时",
        used: 2.1,
        resetsAt: "2026-12-09T11:53:55Z",
        span: 5 * 3600,
      },
      {
        name: "Claude & GPT 7天",
        used: 50,
        resetsAt: "2026-12-11T18:51:47Z",
        span: 7 * 86400,
      },
      {
        name: "Claude & GPT 5小时",
        used: 0,
        span: 5 * 3600,
      },
    ]);
  });
});

describe("rate-limit floor, deduplication, and failure backoff", () => {
  it("enforces minRefreshIntervalMs even under rapid 5s overview polling", async () => {
    const dir = mkdtempSync(join(tmpdir(), "magpie-agy-insights-usage-test-"));
    try {
      let clock = 1_000_000;
      let calls = 0;
      const fetcher = createUsageFetcher({
        cachePath: join(dir, "cache.json"),
        now: () => clock,
        execUsage: async () => {
          calls += 1;
          return SAMPLE_STDOUT;
        },
      });

      const first = await fetcher.getUsage();
      assert.equal(calls, 1);
      assert.equal(first.windows.length, 4);

      clock += 5_000;
      await fetcher.getUsage();
      clock += 60_000;
      await fetcher.getUsage();
      assert.equal(calls, 1);

      clock += 60_000;
      await fetcher.getUsage();
      assert.equal(calls, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("deduplicates concurrent calls into a single CLI execution", async () => {
    const dir = mkdtempSync(join(tmpdir(), "magpie-agy-insights-usage-test-"));
    try {
      let calls = 0;
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const fetcher = createUsageFetcher({
        cachePath: join(dir, "cache.json"),
        now: () => 2_000_000,
        execUsage: async () => {
          calls += 1;
          await gate;
          return SAMPLE_STDOUT;
        },
      });

      const p1 = fetcher.getUsage();
      const p2 = fetcher.getUsage();
      const p3 = fetcher.getUsage();
      release();

      const results = await Promise.all([p1, p2, p3]);
      assert.equal(calls, 1);
      assert.equal(results[0].windows.length, 4);
      assert.deepEqual(results[1], results[0]);
      assert.deepEqual(results[2], results[0]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("backs off on failure and falls back to stale cache without re-running CLI", async () => {
    const dir = mkdtempSync(join(tmpdir(), "magpie-agy-insights-usage-test-"));
    try {
      let clock = 3_000_000;
      let calls = 0;
      let shouldFail = false;
      const fetcher = createUsageFetcher({
        cachePath: join(dir, "cache.json"),
        now: () => clock,
        execUsage: async () => {
          calls += 1;
          if (shouldFail) throw new Error("network down");
          return SAMPLE_STDOUT;
        },
      });

      await fetcher.getUsage();
      assert.equal(calls, 1);

      shouldFail = true;
      clock += COMPLIANCE.minRefreshIntervalMs + 1;
      const failed = await fetcher.getUsage();
      assert.equal(calls, 2);
      assert.equal(failed.windows.length, 4);
      assert.match(failed.error, /network down/);

      clock += 30_000;
      const duringBackoff = await fetcher.getUsage();
      assert.equal(calls, 2);
      assert.equal(duringBackoff.windows.length, 4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
