# Browser MCP

- 仓库：https://github.com/openliri/liri-browser-mcp
- 工具：`browser`（open_tab/click/fill_form/navigate/screenshot/get_tabs/get_content/back/reload/close）、`browser_vision`（截图 artifact 供宿主视觉分析）
- 资源：`browser://capabilities`；提示：`browser-task`
- HTTP：`MCP_HTTP_AUTH_TOKEN` / `/healthz` / 默认端口 3335
- 安全：PlaywrightDriver URL/SSRF 策略、会议隔离；宿主保留审批/profile/凭据/沙箱
