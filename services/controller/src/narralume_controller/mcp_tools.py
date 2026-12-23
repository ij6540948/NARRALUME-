"""Official MCP (`modelcontextprotocol`) Tool Server for NARRALUME Master Controller.

Exposes full studio operations so any authorized single-subscription AI client
(Antigravity, Claude Code, Codex, Gemini CLI) can inspect projects, generate scripts
and storyboards, edit shots, run AI Director plans, trigger GPU generation/auto-film,
analyze viral references, adapt cross-market scripts, and export finished media.
"""
from __future__ import annotations

from typing import Any

try:
    from mcp.server.mcpserver import MCPServer as _MCPServer
except ImportError:
    from mcp.server.fastmcp import FastMCP as _MCPServer  # type: ignore


def build_mcp_server(controller_base_url: str = "http://127.0.0.1:8000") -> Any:
    """Create a full-capability MCP server bound to local NARRALUME Controller."""
    import httpx

    mcp_app = _MCPServer("narralume-controller")
    base = controller_base_url.rstrip("/")

    @mcp_app.tool()
    def narralume_health() -> dict[str, Any]:
        """Return Master Controller health, bundled engines, cognition capabilities, and GPU cluster honesty."""
        return httpx.get(f"{base}/api/v1/health", timeout=10.0).json()

    @mcp_app.tool()
    def narralume_list_projects() -> dict[str, Any]:
        """List all short-drama / film projects stored in NARRALUME."""
        return httpx.get(f"{base}/api/v1/projects", timeout=10.0).json()

    @mcp_app.tool()
    def narralume_get_project(project_id: str) -> dict[str, Any]:
        """Get full project details including script, shots, character locks, and multi-track timeline."""
        return httpx.get(f"{base}/api/v1/projects/{project_id}", timeout=10.0).json()

    @mcp_app.tool()
    def narralume_create_project(title: str, prompt: str, active_mode: str = "guided") -> dict[str, Any]:
        """Create a new NARRALUME project with prompt-grounded shots and multi-track timeline."""
        return httpx.post(f"{base}/api/v1/projects", json={"title": title, "prompt": prompt, "active_mode": active_mode}, timeout=15.0).json()

    @mcp_app.tool()
    def narralume_generate_script(project_id: str, genre: str = "short_drama", duration_seconds: int = 60, mood: str = "电影质感") -> dict[str, Any]:
        """Generate structured multi-scene script and cast bible using vendored screenwriting-skills."""
        return httpx.post(
            f"{base}/api/v1/projects/{project_id}/ai/generate-script",
            json={"genre": genre, "duration_seconds": duration_seconds, "mood": mood},
            timeout=45.0,
        ).json()

    @mcp_app.tool()
    def narralume_generate_storyboard(project_id: str, duration_seconds: int = 60, aspect: str = "16:9") -> dict[str, Any]:
        """Break project script into duration-balanced storyboard shots and sync V1/T1 timeline tracks."""
        return httpx.post(
            f"{base}/api/v1/projects/{project_id}/ai/generate-storyboard",
            json={"duration_seconds": duration_seconds, "aspect": aspect},
            timeout=45.0,
        ).json()

    @mcp_app.tool()
    def narralume_director_chat(project_id: str, instruction: str, planning_depth: str = "normal") -> dict[str, Any]:
        """Run the 5-node multi-role AI Director to propose executable shot/script/color/character changes."""
        sess = httpx.post(f"{base}/api/v1/agent/sessions", json={"project_id": project_id, "mode": "assisted"}, timeout=15.0).json()
        return httpx.post(
            f"{base}/api/v1/agent/sessions/{sess['id']}/messages",
            json={"text": instruction, "planning_depth": planning_depth},
            timeout=45.0,
        ).json()

    @mcp_app.tool()
    def narralume_apply_plan(plan_id: str, option_id: str = "opt-a") -> dict[str, Any]:
        """Apply an approved AI Director proposal with locked-shot protection and revision snapshot."""
        return httpx.post(
            f"{base}/api/v1/agent/plans/{plan_id}/apply",
            json={"approval_id": "mcp-approved", "option_id": option_id},
            timeout=20.0,
        ).json()

    @mcp_app.tool()
    def narralume_queue_shot_take(project_id: str, shot_id: str, capability: str = "video.generate", engine: str = "auto") -> dict[str, Any]:
        """Queue a real GPU image/video/retake/extend take (ComfyUI or WanGP) for a specific shot."""
        return httpx.post(
            f"{base}/api/v1/projects/{project_id}/shots/{shot_id}/takes",
            json={"capability": capability, "params": {"engine": engine}},
            timeout=15.0,
        ).json()

    @mcp_app.tool()
    def narralume_start_auto_film(project_id: str, auto_approve: bool = False) -> dict[str, Any]:
        """Start a real persistent end-to-end auto-film DAG run (idea->script->storyboard->video/audio->QC->export)."""
        return httpx.post(
            f"{base}/api/v1/workflows/auto-film-v1/runs",
            json={"project_id": project_id, "inputs": {"auto_approve": auto_approve}},
            timeout=45.0,
        ).json()

    @mcp_app.tool()
    def narralume_collect_trends(market: str = "US", limit: int = 8) -> dict[str, Any]:
        """Collect real live trends from local RSSHub / Google Trends / authorized feeds."""
        return httpx.post(f"{base}/api/v3/trends/collect", json={"market": market, "limit": limit}, timeout=20.0).json()

    @mcp_app.tool()
    def narralume_search_assets(query: str, top_k: int = 8) -> dict[str, Any]:
        """Semantic vector search across projects, shots, and uploaded media assets."""
        return httpx.get(f"{base}/api/v1/assets/search", params={"query": query, "top_k": top_k}, timeout=10.0).json()

    @mcp_app.tool()
    def narralume_export_project(project_id: str, format: str = "mp4", preset: str = "1080p_rec709") -> dict[str, Any]:
        """Export project timeline as real multi-track MP4/MOV/WebM, OpenTimelineIO (.otio), SRT, or VTT."""
        return httpx.post(f"{base}/api/v1/projects/{project_id}/exports", json={"format": format, "preset": preset}, timeout=180.0).json()

    return mcp_app


if __name__ == "__main__":
    build_mcp_server().run()
