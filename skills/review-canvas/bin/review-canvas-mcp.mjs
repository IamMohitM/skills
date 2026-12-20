#!/usr/bin/env node
import { startMcpStdioServer } from "../server/mcp.mjs";

const { cleanup } = startMcpStdioServer();
const shutdown = async () => {
  await cleanup();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
