/**
 * browser-mcp stdio server（B1）：包装 PlaywrightDriver 的 host-neutral 浏览器执行面。
 *
 * 不依赖 app 层/模型层：导航 URL 策略、SSRF、会话隔离由 PlaywrightDriver 负责；
 * 截图写入宿主 workspace 的 artifacts 目录，仅返回路径；宿主保留审批、profile、
 * 凭据、沙箱和网络策略。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Tool as McpToolDefinition,
} from '@modelcontextprotocol/sdk/types.js';
import { getBrowserSessionDriver } from '@openliri/tool-browser/PlaywrightDriver';

const MAX_DESCRIPTION_CHARS = 800;
const SESSION_ID = 'browser-mcp';

export interface BrowserMcpServerOptions {
  workspaceRoot?: string;
  /** 截图 artifact 目录；默认 <workspace>/artifacts，必须位于 workspace 内 */
  artifactsDir?: string;
}

export function resolveArtifactsDir(
  workspaceRoot: string,
  configured?: string
): string {
  const root = resolve(workspaceRoot);
  const raw = configured?.trim();
  const candidate = raw
    ? isAbsolute(raw)
      ? resolve(raw)
      : resolve(root, raw)
    : resolve(root, 'artifacts');
  const rel = relative(root, candidate);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`BROWSER_MCP_ARTIFACTS_DIR escapes workspace: ${raw}`);
  }
  return candidate;
}

export const BROWSER_MCP_TOOL_NAMES = ['browser', 'browser_vision'] as const;

const BROWSER_TOOL_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [
        'open_tab',
        'click',
        'fill_form',
        'navigate',
        'screenshot',
        'get_tabs',
        'get_content',
        'back',
        'reload',
        'close',
      ],
      description: 'Browser action to execute',
    },
    url: { type: 'string', description: 'URL for open_tab/navigate' },
    tab_id: { type: 'string', description: 'Target tab id' },
    selector: { type: 'string', description: 'CSS selector for click/fill_form' },
    form_data: {
      type: 'object',
      description: 'Form fields map ({selector: value}) for fill_form',
      additionalProperties: { type: 'string' },
    },
    text: { type: 'string', description: 'Text for fill_form' },
    full_page: { type: 'boolean', description: 'Capture full page screenshot' },
    max_chars: { type: 'number', description: 'Max chars for get_content' },
    analyze: {
      type: 'boolean',
      description: 'Return screenshot path for host vision analysis',
    },
  },
  required: ['action'],
};

const BROWSER_VISION_TOOL_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    prompt: { type: 'string', description: 'Optional host vision prompt' },
    quality: { type: 'number', description: 'Screenshot quality 0-100' },
    returnScreenshot: {
      type: 'boolean',
      description: 'Return screenshot artifact path (default true)',
    },
  },
};

export function getBrowserMcpToolDefinitions(): McpToolDefinition[] {
  const specs: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }> = [
    {
      name: 'browser',
      description:
        'Automate a real browser (Playwright + system Chrome/Edge): open tabs, navigate, click, fill forms, read content, take screenshots. Returns artifact paths, never inline base64. Host owns permissions, approvals, profile and network policy.',
      inputSchema: BROWSER_TOOL_SCHEMA,
    },
    {
      name: 'browser_vision',
      description:
        'Capture the current browser page as a workspace artifact for host-side vision analysis; returns screenshotPath and metadata, never inline base64. Host owns model credentials and approval.',
      inputSchema: BROWSER_VISION_TOOL_SCHEMA,
    },
  ];
  return specs.map((spec) => ({
    name: spec.name,
    description:
      spec.description.length > MAX_DESCRIPTION_CHARS
        ? `${spec.description.slice(0, MAX_DESCRIPTION_CHARS - 1)}…`
        : spec.description,
    inputSchema: spec.inputSchema as {
      type: 'object';
      properties?: Record<string, object>;
      required?: string[];
    },
  })) as McpToolDefinition[];
}

function okResult(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function errorResult(
  tool: string,
  message: string,
  failureKind = 'tool_failure',
  retryable = false
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: false,
          tool,
          error: message,
          failureKind,
          retryable,
        }),
      },
    ],
  };
}

interface DriverResultLike {
  success: boolean;
  action: string;
  url?: string;
  title?: string;
  content?: string;
  screenshot?: Buffer;
  tabs?: unknown[];
  error?: string;
  failureKind?: string;
  durationMs?: number;
}

function saveArtifact(
  artifactsDir: string,
  buffer: Buffer,
  ext: string
): string {
  mkdirSync(artifactsDir, { recursive: true });
  const file = join(
    artifactsDir,
    `browser-shot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
  );
  writeFileSync(file, buffer);
  return file;
}

function mapFillForm(
  args: Record<string, unknown>
): Array<{ action: 'fill'; selector: string; value: string }> {
  const formData = args['form_data'];
  if (formData && typeof formData === 'object' && !Array.isArray(formData)) {
    const entries = Object.entries(formData as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    );
    if (entries.length > 0) {
      return entries.map(([selector, value]) => ({
        action: 'fill' as const,
        selector,
        value,
      }));
    }
  }
  const selector = typeof args['selector'] === 'string' ? args['selector'] : '';
  const text = typeof args['text'] === 'string' ? args['text'] : '';
  return selector ? [{ action: 'fill', selector, value: text }] : [];
}

export async function executeBrowserMcpTool(
  name: string,
  args: Record<string, unknown>,
  options: { workspaceRoot?: string; artifactsDir?: string } = {}
): Promise<CallToolResult> {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());
  let artifactsDir: string;
  try {
    artifactsDir = resolveArtifactsDir(workspaceRoot, options.artifactsDir);
  } catch (error) {
    return errorResult(
      name,
      error instanceof Error ? error.message : String(error),
      'workspace_escape'
    );
  }
  try {
    const driver = getBrowserSessionDriver(SESSION_ID);
    let result: DriverResultLike;

    if (name === 'browser') {
      const action = typeof args['action'] === 'string' ? args['action'] : '';
      const valid = [
        'open_tab',
        'click',
        'fill_form',
        'navigate',
        'screenshot',
        'get_tabs',
        'get_content',
        'back',
        'reload',
        'close',
      ];
      if (!valid.includes(action)) {
        return errorResult(
          name,
          `Invalid action. Must be one of: ${valid.join(', ')}`,
          'invalid_args'
        );
      }
      if (action === 'fill_form') {
        const fills = mapFillForm(args);
        if (fills.length === 0) {
          return errorResult(
            name,
            'fill_form requires selector+text or form_data ({selector: value})',
            'invalid_args'
          );
        }
        let last: DriverResultLike = {
          success: true,
          action: 'fill_form',
        };
        for (const fill of fills) {
          last = (await driver.execute(fill)) as DriverResultLike;
          if (!last.success) break;
        }
        result = { ...last, action: 'fill_form' };
      } else {
        result = (await driver.execute({
          action: action as never,
          url: typeof args['url'] === 'string' ? args['url'] : undefined,
          selector:
            typeof args['selector'] === 'string'
              ? args['selector']
              : undefined,
          fullPage: args['full_page'] === true,
          maxChars:
            typeof args['max_chars'] === 'number'
              ? args['max_chars']
              : undefined,
        })) as DriverResultLike;
      }
    } else if (name === 'browser_vision') {
      result = (await driver.execute({
        action: 'screenshot',
        format: 'jpeg',
        quality:
          typeof args['quality'] === 'number' ? args['quality'] : undefined,
      })) as DriverResultLike;
    } else {
      return errorResult(name, `Unknown browser tool: ${name}`, 'invalid_tool');
    }

    if (!result.success) {
      return errorResult(
        name,
        result.error ?? `browser ${name} failed`,
        result.failureKind ?? 'tool_failure'
      );
    }

    if (result.screenshot) {
      const ext = name === 'browser_vision' ? 'jpg' : 'png';
      const path = saveArtifact(artifactsDir, result.screenshot, ext);
      return okResult({
        ok: true,
        tool: name,
        backend: 'mcp',
        data: {
          success: true,
          message: `Screenshot saved: ${path}`,
          screenshotPath: path,
          size: result.screenshot.length,
          url: result.url,
          title: result.title,
          ...(name === 'browser_vision'
            ? {
                analysis: null,
                note: 'Host must perform vision analysis on screenshotPath',
              }
            : {}),
        },
      });
    }

    return okResult({
      ok: true,
      tool: name,
      backend: 'mcp',
      data: {
        success: true,
        action: result.action,
        url: result.url,
        title: result.title,
        content: result.content,
        tabs: result.tabs,
        durationMs: result.durationMs,
      },
    });
  } catch (error) {
    return errorResult(
      name,
      error instanceof Error ? error.message : String(error)
    );
  }
}

function readBrowserResource(uri: string): string | null {
  if (uri !== 'browser://capabilities') return null;
  return JSON.stringify(
    {
      tools: [...BROWSER_MCP_TOOL_NAMES],
      actions: [
        'open_tab',
        'click',
        'fill_form',
        'navigate',
        'screenshot',
        'get_tabs',
        'get_content',
        'back',
        'reload',
        'close',
      ],
      screenshots: 'workspace artifacts path returned; no inline base64',
      browser:
        'Playwright + system Chrome/Edge; URL/SSRF policy enforced by PlaywrightDriver; host owns profile, credentials, approval and sandbox',
    },
    null,
    2
  );
}

const BROWSER_MCP_PROMPTS = [
  {
    name: 'browser-task',
    description: 'Guided workflow for browser automation via MCP tools.',
    arguments: [{ name: 'goal', description: 'Task goal', required: true }],
  },
] as const;

function buildBrowserPrompt(
  name: string,
  args: Record<string, string | undefined>
): string | null {
  if (name !== 'browser-task') return null;
  return [
    `Goal: ${args.goal ?? '<goal>'}`,
    'Use browser to open/navigate/interact; use browser_vision to capture a screenshot artifact for host analysis.',
    'Screenshots return artifact paths, never inline base64.',
  ].join('\n');
}

export function createBrowserMcpServer(options: BrowserMcpServerOptions = {}) {
  const workspaceRoot =
    options.workspaceRoot ??
    process.env['BROWSER_MCP_WORKSPACE_ROOT'] ??
    process.cwd();
  const artifactsDir = resolveArtifactsDir(
    workspaceRoot,
    options.artifactsDir ?? process.env['BROWSER_MCP_ARTIFACTS_DIR']
  );
  const server = new McpServer(
    { name: 'openliri-browser-mcp', version: '0.1.1' },
    {
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions:
        'Browser automation tools. Host owns permissions, approvals, browser profile, credentials, sandbox and network policy. Screenshots use workspace artifact paths; never inline base64.',
    }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: getBrowserMcpToolDefinitions(),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    executeBrowserMcpTool(
      request.params.name,
      (request.params.arguments ?? {}) as Record<string, unknown>,
      { workspaceRoot, artifactsDir }
    )
  );
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: 'browser://capabilities',
        name: 'Browser MCP capabilities and security contract',
        description:
          'Browser actions, screenshot artifact contract, host security boundaries.',
        mimeType: 'application/json',
      },
    ],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const text = readBrowserResource(request.params.uri);
    if (text === null) {
      throw new Error(`Resource not found: ${request.params.uri}`);
    }
    return {
      contents: [
        { uri: request.params.uri, mimeType: 'application/json', text },
      ],
    };
  });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: [...BROWSER_MCP_PROMPTS],
  }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const text = buildBrowserPrompt(
      request.params.name,
      (request.params.arguments ?? {}) as Record<string, string | undefined>
    );
    if (text === null) {
      throw new Error(`Prompt not found: ${request.params.name}`);
    }
    return {
      description: BROWSER_MCP_PROMPTS.find(
        (p) => p.name === request.params.name
      )?.description,
      messages: [
        { role: 'user' as const, content: { type: 'text' as const, text } },
      ],
    };
  });
  return server;
}

export async function startBrowserMcpServer(
  options: BrowserMcpServerOptions = {}
): Promise<McpServer> {
  const server = createBrowserMcpServer(options);
  await server.connect(new StdioServerTransport());
  return server;
}

if (import.meta.main) {
  startBrowserMcpServer().catch((error) => {
    // eslint-disable-next-line no-console
    console.error(
      '[browser-mcp] failed to start:',
      error instanceof Error ? error.message : String(error)
    );
    process.exit(1);
  });
}

