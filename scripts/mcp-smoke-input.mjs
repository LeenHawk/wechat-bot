const messages = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "wechat-mcp-smoke", version: "0.1.0" }
    }
  },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "wechat_status", arguments: {} }
  },
  { jsonrpc: "2.0", id: 4, method: "shutdown", params: {} }
];

process.stdout.write(`${messages.map((message) => JSON.stringify(message)).join("\n")}\n`);
