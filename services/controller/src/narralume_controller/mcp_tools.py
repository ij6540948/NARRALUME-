"""Official MCP (`modelcontextprotocol`) Tool Server bridge for NARRALUME Master Controller.

Allows any authorized single-subscription AI client (Antigravity, Claude Code, Codex) to invoke
NARRALUME projects, shots, exports, live trends, and cluster status via standard MCP tools.
"""
from __future__ import annotations

from typing import Any

try:
    from mcp.server.mcpserver import MCPServer as _MCPServer
except ImportError:
    from mcp.server.fastmcp import FastMCP as _MCPServer  # type: ignore


def build_mcp_server(controller_base_url: str = "http://127.0.0.1:8000") -> Any:
    """Create a real MCP server (v2 MCPServer / v1 FastMCP) bound to local NARRALUME Controller."""
    import httpx

    mcp_app = _MCPServer("narralume-controller")
    base = controller_base_url.rstrip("/")

    @mcp_app.tool()
    def narralume_health() -> dict[str, Any]:
        """Return NARRALUME Master Controller health, bundled engines, and GPU cluster honesty state."""
        return httpx.get(f"{base}/api/v1/health", timeout=10.0).json()

    @mcp_app.tool()
    def narralume_list_projects() -> dict[str, Any]:
        """List all short-drama / film projects stored in NARRALUME."""
        return httpx.get(f"{base}/api/v1/projects", timeout=10.0).json()

    @mcp_app.tool()
    def narralume_create_project(title: str, prompt: str, active_mode: str = "guided") -> dict[str, Any]:
        """Create a new NARRALUME project with initial storyboard shots and synchronized multi-track timeline."""
        return httpx.post(f"{base}/api/v1/projects", json={"title": title, "prompt": prompt, "active_mode": active_mode}, timeout=15.0).json()

    @mcp_app.tool()
    def narralume_queue_shot_take(project_id: str, shot_id: str, capability: str = "video.generate", engine: str = "auto") -> dict[str, Any]:
        """Queue a real GPU image/video generation take (ComfyUI or WanGP) for a specific shot."""
        return httpx.post(
            f"{base}/api/v1/projects/{project_id}/shots/{shot_id}/takes",
            json={"capability": capability, "params": {"engine": engine}},
            timeout=15.0,
        ).json()

    @mcp_app.tool()
    def narralume_collect_trends(market: str = "US", limit: int = 8) -> dict[str, Any]:
        """Collect real live trends from local RSSHub / Google Trends / authorized feeds."""
        return httpx.post(f"{base}/api/v3/trends/collect", json={"market": market, "limit": limit}, timeout=20.0).json()

    @mcp_app.tool()
    def narralume_export_project(project_id: str, format: str = "mp4", preset: str = "1080p_rec709") -> dict[str, Any]:
        """Export project timeline as real MP4, OpenTimelineIO (.otio), or SRT subtitles."""
        return httpx.post(f"{base}/api/v1/projects/{project_id}/exports", json={"format": format, "preset": preset}, timeout=120.0).json()

    return mcp_app


if __name__ == "__main__":
    build_mcp_server().run()
