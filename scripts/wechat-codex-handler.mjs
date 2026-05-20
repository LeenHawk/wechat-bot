import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

function env(name, fallback = "") {
  return process.env[name] ?? fallback;
}

function buildPrompt(goalText) {
  return [
    "你正在通过微信和用户对话。",
    "直接完成用户请求；如果是简单问答，回复要简洁。",
    "如果需要修改代码或运行命令，可以直接执行。",
    "不要提到内部环境变量或实现细节，除非用户问。",
    "",
    `微信用户消息: ${goalText}`
  ].join("\n");
}

function resolveStateDir() {
  const configured = env("WECHAT_BOT_STATE_DIR", path.join(os.homedir(), ".wechat-bot"));
  if (configured === "~") {
    return os.homedir();
  }

  if (configured.startsWith("~/")) {
    return path.join(os.homedir(), configured.slice(2));
  }

  return path.resolve(configured);
}

function safeRunId() {
  const raw =
    env("WECHAT_RUN_ID") ||
    env("WECHAT_MESSAGE_ID") ||
    `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return raw.replace(/[^A-Za-z0-9_.:-]/g, "_");
}

function summarizeEvent(event) {
  const type = typeof event?.type === "string" ? event.type : undefined;
  if (!type) {
    return undefined;
  }

  const message = event?.message;
  if (typeof message === "string") {
    return `${type}: ${message}`;
  }

  const delta = event?.delta;
  if (typeof delta === "string" && delta.trim()) {
    return `${type}: ${delta.trim().slice(0, 160)}`;
  }

  const item = event?.item;
  if (item && typeof item === "object") {
    const itemType = typeof item.type === "string" ? item.type : "item";
    const name = typeof item.name === "string" ? ` ${item.name}` : "";
    if (typeof item.text === "string" && item.text.trim()) {
      return `${type}: ${itemType}: ${item.text.trim().slice(0, 160)}`;
    }

    return `${type}: ${itemType}${name}`;
  }

  const usage = event?.usage;
  if (usage && typeof usage === "object") {
    const input = Number.isFinite(usage.input_tokens) ? usage.input_tokens : "?";
    const output = Number.isFinite(usage.output_tokens) ? usage.output_tokens : "?";
    return `${type}: input=${input} output=${output}`;
  }

  return type;
}

function summarizeStderr(chunk) {
  const text = chunk.trim();
  if (!text) {
    return undefined;
  }

  const isWarning = /\bWARN(?:ING)?\b/i.test(text);
  if (!isWarning && /error|failed|fatal/i.test(text)) {
    return `stderr: ${text.slice(0, 180)}`;
  }

  return undefined;
}

async function writeRunState(paths, patch) {
  const next = {
    ...paths.state,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  paths.state = next;
  await writeFile(paths.statePath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  await writeFile(paths.latestPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

async function createRunPaths(goalText, cwd) {
  const stateDir = resolveStateDir();
  const runsDir = path.join(stateDir, "runs");
  await mkdir(runsDir, { recursive: true, mode: 0o700 });

  const runId = safeRunId();
  const paths = {
    runId,
    runsDir,
    jsonlPath: path.join(runsDir, `${runId}.jsonl`),
    statePath: path.join(runsDir, `${runId}.json`),
    latestPath: path.join(runsDir, "latest.json"),
    writeQueue: Promise.resolve(),
    state: {
      runId,
      status: "starting",
      goalText,
      cwd,
      accountId: env("WECHAT_ACCOUNT_ID"),
      peerId: env("WECHAT_PEER_ID"),
      messageId: env("WECHAT_MESSAGE_ID"),
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      eventCount: 0,
      lastEvent: "starting"
    }
  };

  await writeRunState(paths, {});
  return paths;
}

function queueRunState(paths, patch) {
  paths.writeQueue = paths.writeQueue
    .catch(() => undefined)
    .then(() => writeRunState(paths, patch));
  return paths.writeQueue;
}

async function run() {
  const goalText = env("WECHAT_GOAL_TEXT").trim();
  if (!goalText) {
    console.log("我没收到有效文本。");
    return;
  }

  const cwd = env("WECHAT_AGENT_CODEX_CWD", env("WECHAT_AGENT_GOAL_CWD", process.cwd()));
  const model = env("WECHAT_AGENT_CODEX_MODEL");
  const paths = await createRunPaths(goalText, cwd);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "wechat-codex-"));
  const finalPath = path.join(tmpDir, "final.txt");
  const args = [
    "exec",
    "-C",
    cwd,
    "--dangerously-bypass-approvals-and-sandbox",
    "--json",
    "--output-last-message",
    finalPath
  ];

  if (model) {
    args.push("--model", model);
  }

  args.push(buildPrompt(goalText));

  try {
    await queueRunState(paths, { status: "running", lastEvent: "codex starting" });
    const result = await new Promise((resolve) => {
      const child = spawn("codex", args, {
        cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"]
      });

      let stdout = "";
      let stderr = "";
      let buffer = "";
      let eventCount = 0;
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) {
            continue;
          }

          eventCount += 1;
          void appendFile(paths.jsonlPath, `${trimmed}\n`, "utf8");
          try {
            const event = JSON.parse(trimmed);
            const summary = summarizeEvent(event);
            if (summary) {
              void queueRunState(paths, {
                status: "running",
                eventCount,
                lastEvent: summary
              });
            }
          } catch {
            void queueRunState(paths, {
              status: "running",
              eventCount,
              lastEvent: trimmed.slice(0, 180)
            });
          }
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
        void appendFile(paths.jsonlPath, JSON.stringify({ type: "stderr", text: chunk }) + "\n", "utf8");
        const summary = summarizeStderr(chunk);
        if (summary) {
          void queueRunState(paths, {
            status: "running",
            lastEvent: summary
          });
        }
      });
      child.on("close", (code) => {
        resolve({ code, stdout, stderr, eventCount });
      });
    });

    const finalText = await readFile(finalPath, "utf8").catch(() => "");
    await paths.writeQueue;
    if (result.code !== 0) {
      const diagnostic = [finalText.trim(), result.stderr.trim(), result.stdout.trim()]
        .filter(Boolean)
        .join("\n");
      await queueRunState(paths, {
        status: "failed",
        exitCode: result.code,
        eventCount: result.eventCount,
        finalText: diagnostic || `Codex 执行失败，退出码 ${result.code}`,
        finishedAt: new Date().toISOString()
      });
      console.log(diagnostic || `Codex 执行失败，退出码 ${result.code}`);
      return;
    }

    const reply = finalText.trim() || result.stdout.trim() || "完成。";
    await queueRunState(paths, {
      status: "completed",
      exitCode: result.code,
      eventCount: result.eventCount,
      finalText: reply,
      finishedAt: new Date().toISOString(),
      lastEvent: "completed"
    });
    console.log(reply);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.log(`Codex handler failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
