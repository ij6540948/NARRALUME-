"""F09 (X06-08 / B41-17 / B41-18) real publication feedback binding, dedup, permission split & low-sample gate tests."""
from __future__ import annotations

import hashlib
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import db as dbm
from narralume_controller.models import (
    AssetModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    ProjectModel,
    WorkflowRunModel,
)
from narralume_controller.routers import publish as publish_router
from narralume_controller.routers import v3_viral_factory
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool


def _setup_run():
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    dbm.Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    app = FastAPI()
    app.include_router(publish_router.router)
    app.include_router(v3_viral_factory.router)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    client = TestClient(app)

    sha_v1 = hashlib.sha256(b"variant-1-final-mp4").hexdigest()
    sha_v2 = hashlib.sha256(b"variant-2-final-mp4").hexdigest()
    sha_other = hashlib.sha256(b"unrelated-other-project-mp4").hexdigest()
    with Session() as db:
        proj = ProjectModel(title="爆款批次")
        other_proj = ProjectModel(title="无关项目")
        db.add_all([proj, other_proj])
        db.flush()
        a1 = AssetModel(project_id=proj.id, sha256=sha_v1, size=1000, mime="video/mp4", original_name="v1.mp4")
        a2 = AssetModel(project_id=proj.id, sha256=sha_v2, size=1000, mime="video/mp4", original_name="v2.mp4")
        a_foreign = AssetModel(project_id=other_proj.id, sha256=sha_other, size=1000, mime="video/mp4", original_name="other.mp4")
        db.add_all([a1, a2, a_foreign])
        db.flush()
        plan = ProductionPlanModel(workflow_draft_id="wfd-1", project_id=proj.id, variants=[{"variant_id": "v001"}, {"variant_id": "v002"}])
        db.add(plan)
        db.flush()
        flow = WorkflowRunModel(workflow_id="auto", project_id=proj.id, state="SUCCEEDED", outputs=[a1.id, a2.id])
        db.add(flow)
        db.flush()
        run = ProductionRunModel(plan_id=plan.id, project_id=proj.id, state="SUCCEEDED", job_ids=[flow.id], artifacts=[{"asset_id": a1.id, "sha256": sha_v1}, {"asset_id": a2.id, "sha256": sha_v2}])
        db.add(run)
        pub_time = datetime.now(UTC) - timedelta(hours=48)
        pub_job = JobModel(
            project_id=proj.id,
            kind="publish.video",
            state="succeeded",
            input_assets=[a1.id],
            params={"mode": "post", "platform": "douyin", "account": "acc-1", "asset_sha256": sha_v1, "locale": "zh-CN", "platform_post_id": "dy-post-9001", "run_id": run.id, "variant_id": "v001"},
            idempotency_key=uuid.uuid4().hex,
            created_at=pub_time,
        )
        db.add(pub_job)
        db.commit()
        ctx = {"run_id": run.id, "a1": a1.id, "a2": a2.id, "a_foreign": a_foreign.id, "pub_job_id": pub_job.id, "pub_time": pub_time}
    return client, ctx


def test_f09_feedback_binds_publish_job_sha_variant_and_deduplicates():
    client, ctx = _setup_run()
    # Patch publish receipt endpoint
    patched = client.patch(f"/api/v1/publish/posts/{ctx['pub_job_id']}/receipt", json={"platform_post_id": "dy-post-9001", "locale": "zh-CN"})
    assert patched.status_code == 200

    # Wrong artifact SHA against publish job -> 409 sha_mismatch
    bad_sha = client.post(
        f"/api/v3/production/runs/{ctx['run_id']}/feedback",
        json={"publication_id": "dy-post-9001", "artifact_id": ctx["a2"], "variant_id": "v002", "actual_metric_snapshot": {"views": 100}, "source": "official_api"},
    )
    assert bad_sha.status_code == 409 and bad_sha.json()["detail"]["code"] == "sha_mismatch"

    # Valid publish_job binding + auto platform/account/language + exact dedup
    body = {
        "publication_id": "dy-post-9001",
        "artifact_id": ctx["a1"],
        "variant_id": "v001",
        "actual_metric_snapshot": {"views": 8800, "likes": 420},
        "source": "official_api",
        "exposure_hours": 24.0,
        "permission_scope": "public_only",
    }
    r1 = client.post(f"/api/v3/production/runs/{ctx['run_id']}/feedback", json=body)
    assert r1.status_code == 200 and r1.json()["binding_mode"] == "publish_job" and r1.json()["deduplicated"] is False
    r2 = client.post(f"/api/v3/production/runs/{ctx['run_id']}/feedback", json=body)
    assert r2.status_code == 200 and r2.json()["deduplicated"] is True and r2.json()["feedback_id"] == r1.json()["feedback_id"]
    assert "duplicate_ignored" in r2.json()["flags"]

    got = client.get(f"/api/v3/production/runs/{ctx['run_id']}/feedback").json()
    assert len(got["observations"]) == 1
    assert got["observations"][0]["platform"] == "douyin" and got["observations"][0]["account_id"] == "acc-1" and got["observations"][0]["language"] == "zh-CN"


def test_f09_feedback_rejects_foreign_artifact_unknown_variant_and_bad_window():
    client, ctx = _setup_run()
    url = f"/api/v3/production/runs/{ctx['run_id']}/feedback"
    # Non-existent artifact -> 404
    assert client.post(url, json={"publication_id": "ext-1", "artifact_id": "missing", "variant_id": "v001", "actual_metric_snapshot": {"views": 10}, "source": "user_export"}).status_code == 404
    # Foreign artifact belonging to another project -> 422 artifact_not_in_run
    r_foreign = client.post(url, json={"publication_id": "ext-1", "artifact_id": ctx["a_foreign"], "variant_id": "v001", "actual_metric_snapshot": {"views": 10}, "source": "user_export"})
    assert r_foreign.status_code == 422 and r_foreign.json()["detail"]["code"] == "artifact_not_in_run"
    # Unknown variant not in ProductionPlanModel.variants -> 422 unknown_variant
    r_var = client.post(url, json={"publication_id": "ext-1", "artifact_id": ctx["a1"], "variant_id": "v999", "actual_metric_snapshot": {"views": 10}, "source": "user_export"})
    assert r_var.status_code == 422 and r_var.json()["detail"]["code"] == "unknown_variant"
    # Invalid window end <= start
    now = datetime.now(UTC)
    r_win = client.post(url, json={"publication_id": "ext-1", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": 10}, "source": "user_export", "window_start": now.isoformat(), "window_end": (now - timedelta(hours=1)).isoformat()})
    assert r_win.status_code == 422 and r_win.json()["detail"]["code"] == "invalid_window"
    # Window before publish time
    before_pub = ctx["pub_time"] - timedelta(hours=5)
    r_before = client.post(url, json={"publication_id": "dy-post-9001", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": 10}, "source": "official_api", "window_start": before_pub.isoformat(), "window_end": now.isoformat()})
    assert r_before.status_code == 422 and r_before.json()["detail"]["code"] == "window_before_publish"
    # Negative metric rejected
    assert client.post(url, json={"publication_id": "ext-1", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": -5}, "source": "user_export"}).status_code == 422


def test_f09_feedback_separates_public_owner_metrics_and_blocks_low_sample_promotion():
    client, ctx = _setup_run()
    url = f"/api/v3/production/runs/{ctx['run_id']}/feedback"

    # public_only forbids owner metrics (ctr/retention/revenue)
    forbid = client.post(url, json={"publication_id": "ext-p", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": 1000, "ctr": 5}, "source": "user_export", "permission_scope": "public_only"})
    assert forbid.status_code == 422 and forbid.json()["detail"]["code"] == "owner_metrics_forbidden"

    # unavailable forbids non-null fabricated values, accepts nulls with reason
    assert client.post(url, json={"publication_id": "ext-u", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": 99}, "source": "user_export", "permission_scope": "unavailable"}).status_code == 422
    unavail = client.post(url, json={"publication_id": "ext-u", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": None}, "source": "user_export", "permission_scope": "unavailable", "unavailable_reason": "账号未授权数据接口"})
    assert unavail.status_code == 200

    # Single viral hit with < 3 samples MUST NOT allow auto-promotion
    client.post(url, json={"publication_id": "ext-s1", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": 999999, "ctr": 12}, "source": "official_api", "platform": "douyin", "language": "zh-CN", "exposure_hours": 24, "permission_scope": "owner_authorized"})
    low = client.get(url).json()
    assert low["promotion_eligible"] is False and "样本不足" in low["reason"]
    obs_auth = next(o for o in low["observations"] if o["permission_scope"] == "owner_authorized")
    assert obs_auth["public_metrics"] == {"views": 999999} and obs_auth["owner_metrics"] == {"ctr": 12}

    # Add matched-condition samples so both v001 and v002 reach >= 3 samples
    for idx in range(2):
        assert client.post(url, json={"publication_id": f"ext-v1-{idx}", "artifact_id": ctx["a1"], "variant_id": "v001", "actual_metric_snapshot": {"views": 5000 + idx * 100}, "source": "user_export", "platform": "douyin", "language": "zh-CN", "exposure_hours": 24}).status_code == 200
    for idx in range(3):
        assert client.post(url, json={"publication_id": f"ext-v2-{idx}", "artifact_id": ctx["a2"], "variant_id": "v002", "actual_metric_snapshot": {"views": 3000 + idx * 100}, "source": "user_export", "platform": "douyin", "language": "zh-CN", "exposure_hours": 24}).status_code == 200
    ready = client.get(url).json()
    assert ready["promotion_eligible"] is True
    assert len(ready["variant_comparison"]) == 1
    assert ready["variant_comparison"][0]["promotion_eligible"] is True
