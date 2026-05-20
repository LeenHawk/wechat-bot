#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";

const dirname = path.dirname(fileURLToPath(import.meta.url));
await import(path.resolve(dirname, "../../../dist/mcp-server.js"));
