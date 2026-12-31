import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BROWSER_MCP_TOOL_NAMES,
  executeBrowserMcpTool,
  getBrowserMcpToolDefinitions,
  resolveArtifactsDir,
} from '@openliri/browser-mcp/server';

describe('browser-mcp', () => {
  it('exposes browser and browser_vision tool contracts', () => {
    const defs = getBrowserMcpToolDefinitions();
    expect(defs.map((def) => def.name)).toEqual([...BROWSER_MCP_TOOL_NAMES]);
    for (const def of defs) {
      expect(def.description?.length ?? 0).toBeLessThanOrEqual(800);
      expect(def.inputSchema.type).toBe('object');
    }
    const browserSchema = defs.find((def) => def.name === 'browser')
      ?.inputSchema as { properties?: Record<string, { enum?: string[] }> };
    expect(browserSchema.properties?.action?.enum).toContain('navigate');
  });

  it('returns structured invalid_tool for unknown tool', async () => {
    const result = await executeBrowserMcpTool('browser_unknown', {});
    expect(result.isError).toBe(true);
    const payload = JSON.parse(
      String((result.content[0] as { text?: string }).text)
    ) as { failureKind?: string };
    expect(payload.failureKind).toBe('invalid_tool');
  });

  it('returns structured tool failure for invalid browser input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-mcp-test-'));
    try {
      const result = await executeBrowserMcpTool(
        'browser',
        { action: 'not-a-real-action' },
        { workspaceRoot: dir }
      );
      expect(result.isError).toBe(true);
      const payload = JSON.parse(
        String((result.content[0] as { text?: string }).text)
      ) as { ok?: boolean; failureKind?: string };
      expect(payload.ok).toBe(false);
      expect(payload.failureKind).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves artifacts dir inside workspace and rejects escape', () => {
    const dir = mkdtempSync(join(tmpdir(), 'browser-mcp-test-'));
    try {
      expect(resolveArtifactsDir(dir, 'shots')).toBe(join(dir, 'shots'));
      expect(resolveArtifactsDir(dir)).toBe(join(dir, 'artifacts'));
      expect(() => resolveArtifactsDir(dir, '../escape')).toThrow(
        /escapes workspace/
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
