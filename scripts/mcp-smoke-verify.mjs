let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  input += chunk;
}

const responses = input
  .trimEnd()
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));

const byId = new Map(responses.map((response) => [response.id, response]));
if (byId.get(1)?.error) {
  throw new Error(`initialize failed: ${JSON.stringify(byId.get(1).error)}`);
}
if (!Array.isArray(byId.get(2)?.result?.tools)) {
  throw new Error(`tools/list failed: ${JSON.stringify(byId.get(2))}; stdout=${input}`);
}
if (!Array.isArray(byId.get(3)?.result?.content)) {
  throw new Error(`wechat_status failed: ${JSON.stringify(byId.get(3))}; stdout=${input}`);
}

console.log(
  JSON.stringify(
    {
      ok: true,
      toolCount: byId.get(2).result.tools.length,
      status: JSON.parse(byId.get(3).result.content[0].text)
    },
    null,
    2
  )
);
