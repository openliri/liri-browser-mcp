/**
 * browser-mcp 可部署 Streamable HTTP 入口（B1）。
 */
import {
  startMcpHttpServer,
  type HttpMcpServerHandle,
  type HttpMcpServerOptions,
} from '@openliri/mcp-http';

import { createBrowserMcpServer } from './server';

export interface BrowserMcpHttpServerOptions
  extends Omit<HttpMcpServerOptions, 'createServer' | 'name'> {
  workspaceRoot?: string;
}

function parsePort(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

export async function startBrowserHttpMcpServer(
  options: BrowserMcpHttpServerOptions = {}
): Promise<HttpMcpServerHandle> {
  const port =
    options.port ??
    parsePort(process.env['BROWSER_MCP_HTTP_PORT']) ??
    parsePort(process.env['MCP_HTTP_PORT']) ??
    3335;
  return startMcpHttpServer({
    ...options,
    name: 'browser-mcp',
    host: options.host ?? process.env['MCP_HTTP_HOST']?.trim() ?? '127.0.0.1',
    port,
    path:
      options.path ??
      process.env['BROWSER_MCP_HTTP_PATH']?.trim() ??
      '/mcp',
    createServer: () =>
      createBrowserMcpServer({ workspaceRoot: options.workspaceRoot }),
  });
}

if (import.meta.main) {
  startBrowserHttpMcpServer()
    .then((handle) => {
      // eslint-disable-next-line no-console
      console.log(`[browser-mcp] HTTP MCP listening at ${handle.url}`);
    })
    .catch((error) => {
      // eslint-disable-next-line no-console
      console.error(
        '[browser-mcp] failed to start HTTP server:',
        error instanceof Error ? error.message : String(error)
      );
      process.exit(1);
    });
}
