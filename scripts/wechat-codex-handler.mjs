import { mkdtemp, readFile, rm } from "node:fs/promises";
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

async function run() {
  const goalText = env("WECHAT_GOAL_TEXT").trim();
  if (!goalText) {
    console.log("我没收到有效文本。");
    return;
  }

  const cwd = env("WECHAT_AGENT_CODEX_CWD", env("WECHAT_AGENT_GOAL_CWD", process.cwd()));
  const model = env("WECHAT_AGENT_CODEX_MODEL");
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "wechat-codex-"));
  const finalPath = path.join(tmpDir, "final.txt");
  const args = [
    "exec",
    "-C",
    cwd,
    "--dangerously-bypass-approvals-and-sandbox",
    "--output-last-message",
    finalPath
  ];

  if (model) {
    args.push("--model", model);
  }

  args.push(buildPrompt(goalText));

  try {
    const result = await new Promise((resolve) => {
      const child = spawn("codex", args, {
        cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"]
      });

      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("close", (code) => {
        resolve({ code, stdout, stderr });
      });
    });

    const finalText = await readFile(finalPath, "utf8").catch(() => "");
    if (result.code !== 0) {
      const diagnostic = [finalText.trim(), result.stderr.trim(), result.stdout.trim()]
        .filter(Boolean)
        .join("\n");
      console.log(diagnostic || `Codex 执行失败，退出码 ${result.code}`);
      return;
    }

    const reply = finalText.trim() || result.stdout.trim() || "完成。";
    console.log(reply);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.log(`Codex handler failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
