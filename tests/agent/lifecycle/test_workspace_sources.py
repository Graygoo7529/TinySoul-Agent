from __future__ import annotations
import asyncio
from io import BytesIO
from datetime import timedelta
from PIL import Image
import httpx
from pathlib import Path
import pytest
from tinysoul.agent import AgentServiceStaleError, UserTurnRequest
from tinysoul.agent.handles import RequestFailure
from tinysoul.infra.config import ConfigError, ConfigMutation
from tinysoul.kernel.loop.interaction.inbox import WaitReason
from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus
from tinysoul.llm.protocol.messages import TextPart, ImagePart, ToolResultMessage
from tinysoul.llm.adapter.history import tool_replay_plan
from tinysoul.gateway.endpoint.http import create_endpoint_app
from tinysoul.llm.protocol.responses import RawResponse, TaskResult
from tinysoul.llm.protocol.tools import ToolCallRecord, ToolKind
from tinysoul.plugins.reflection import (
    ReflectionRequest, ReflectionScope, ReflectionStatus, ReflectionTrigger,
)
from tinysoul.plugins.workspace import WorkspaceBundleWrite
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.runtime.sources import SourceState
from tests.agent.support import (
    _Clock,
    _LLM,
    _create,
)

pytestmark = pytest.mark.integration


def _image(width: int = 3) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, 2), "red").save(buf, format="PNG")
    return buf.getvalue()


async def test_queued_photo_uses_accepted_copy_across_midnight(tmp_path: Path) -> None:
    llm, clock = _LLM(), _Clock()
    llm.results.extend(_LLM().results)
    llm.results.extend(_LLM().results)
    agent = await _create(tmp_path, llm, clock=clock)
    await agent.start()
    try:
        first = await agent.submit_turn(UserTurnRequest("wait"))
        await asyncio.wait_for(llm.started.wait(), 5)
        owner = agent.services.get(WorkspaceService)
        original = "workspace:captures/design.png"
        await owner.write_bundle((WorkspaceBundleWrite(original, _image()),))
        await owner.pin((original,))
        request = UserTurnRequest(
            "", attachments=(original,), attachment_day=clock.today()
        )
        pending = await agent.submit_turn(request)
        assert pending.turn_id is None and pending.attachments != request.attachments
        source_ref = pending.attachments[0]
        assert source_ref.startswith("upload:")
        assert not (tmp_path / "project/runtime/workspace/inputs").exists()
        assert await agent.submit_turn(request) is pending
        await owner.write_text(original, "changed", overwrite=True)
        clock.value += timedelta(days=1)
        llm.release.set()
        assert (
            await asyncio.wait_for(first.wait(), 10)
        ).status is TurnOutcomeStatus.ANSWERED
        result = await asyncio.wait_for(pending.wait(), 10)
        assert result.status is TurnOutcomeStatus.ANSWERED
        assert pending.active_day == clock.today()
        assert pending.attachments[0] != source_ref
        assert pending.attachments == ("workspace:inputs/1200-T01-01.png",)
        assert await agent.submit_turn(request) is pending
        assert (
            await agent.services.get(WorkspaceService).read_image(
                pending.attachments[0]
            )
        ).data == _image()
        for call in llm.calls[3:6]:
            assert [
                (m.label, p.data)
                for m in call.messages.messages
                for p in m.parts
                if isinstance(p, ImagePart)
            ] == [("trace_input", _image())]
        followup = await agent.submit_turn(UserTurnRequest("next"))
        assert (
            await asyncio.wait_for(followup.wait(), 10)
        ).status is TurnOutcomeStatus.ANSWERED
        assert pending.attachments[0] in str(llm.calls[6].messages.messages)
        assert str(llm.calls[6].messages.messages).count(pending.attachments[0]) == 1
        assert not (tmp_path / "project/runtime/workspace/.tinysoul/input-staging/2026-09-15").exists()
        assert not any(
            isinstance(p, ImagePart)
            for m in llm.calls[6].messages.messages
            for p in m.parts
        )
    finally:
        await agent.shutdown()


async def test_http_retained_content_and_dated_image_survive_rollover(
    tmp_path: Path,
) -> None:
    llm, clock = _LLM(), _Clock()
    llm.release.set()
    endpoints = []
    agent = await _create(tmp_path, llm, endpoints=endpoints, clock=clock)
    await agent.start()
    try:
        endpoint = endpoints[0]
        app = create_endpoint_app(endpoint, endpoint.settings)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            prior = str(clock.today())
            service = agent.services.get(WorkspaceService)
            await service.write_text("workspace:plan.md", "yesterday")
            await service.write_text("workspace:report.md", "report")
            await service.write_bundle(
                (WorkspaceBundleWrite("workspace:design.png", _image()),)
            )
            await service.pin(("workspace:plan.md", "workspace:design.png"))
            handle = await agent.submit_turn(
                UserTurnRequest("", attachments=("workspace:design.png",))
            )
            await handle.wait()
            saved = handle.attachments[0]
            clock.value += timedelta(days=1)
            llm.results.extend(_LLM().results)
            await (await agent.submit_turn(UserTurnRequest("tomorrow"))).wait()
            service = agent.services.get(WorkspaceService)
            await service.write_text("workspace:plan.md", "today", overwrite=True)
            await service.write_bundle(
                (WorkspaceBundleWrite("workspace:design.png", _image(9), True),)
            )
            old = (
                await client.get("/v2/workspace/manifest", params={"day": prior})
            ).json()
            assert old["schema_version"] == 7
            items = {item["ref"]: item for item in old["resources"]}
            assert items["workspace:plan.md"]["body_status"] == "not_archived"
            assert items[saved]["body_status"] == "stored"
            params = {"ref": "workspace:plan.md", "day": prior}
            for url, query in (
                ("resource", params),
                ("resource", {**params, "full": "true"}),
                ("blob", {**params, "ref": "workspace:design.png"}),
            ):
                denied = await client.get(
                    "/v2/workspace/" + url, params=query, headers={"Range": "bytes=0-1"}
                )
                assert (
                    denied.status_code == 409
                    and "workspace.content_not_archived" in denied.text
                )
            stored = await client.get(
                "/v2/workspace/blob",
                params={"ref": saved, "day": prior},
                headers={"Range": "bytes=0-15"},
            )
            assert stored.status_code == 206 and stored.content == _image()[:16]
            assert (
                await client.get(
                    "/v2/workspace/blob", params={"ref": saved, "day": prior}
                )
            ).content == _image()
            assert (
                await client.get(
                    "/v2/workspace/resource", params={"ref": "workspace:plan.md"}
                )
            ).json()["text"] == "today"
            assert (
                await client.get(
                    "/v2/workspace/resource",
                    params={**params, "ref": "workspace:report.md"},
                )
            ).json()["text"] == "report"
            assert (
                await client.get(
                    "/v2/workspace/resource",
                    params={**params, "ref": "workspace:missing.md"},
                )
            ).status_code == 404
            archived = f"workspace_archive:{prior}/"
            target = "workspace:design/reference.png"
            body = {"source_ref": archived + saved.removeprefix("workspace:"), "target_ref": target}
            copied = await client.post("/v2/workspace/copy", json=body)
            assert copied.status_code == 200 and copied.json()["record"]["ref"] == target
            assert (await client.get("/v2/workspace/blob", params={"ref": target})).content == _image()
            assert (await client.post("/v2/workspace/copy", json=body)).status_code == 409
            retained = await client.post(
                "/v2/workspace/copy",
                json={"source_ref": archived + "design.png", "target_ref": "workspace:other.png"},
            )
            assert retained.status_code == 409 and "content_not_archived" in retained.text
            assert (await client.post("/v2/workspace/move", json=body)).status_code == 409
    finally:
        await agent.shutdown()


async def test_workspace_expiry_preserves_session_and_trash_but_never_revives_files(
    tmp_path: Path,
) -> None:
    llm, clock = _LLM(), _Clock()
    llm.release.set()
    endpoints = []
    agent = await _create(tmp_path, llm, endpoints=endpoints, clock=clock)
    await agent.start()

    async def set_retention(days: int) -> None:
        await agent.patch_config((
            ConfigMutation(
                source_id="project:configs/reflection.toml",
                path="reflection.archived_workspace_retention_days",
                op="set",
                value=days,
            ),
        ))
        await agent.reload_config()

    try:
        source_day = clock.today()
        prior = str(source_day)
        await set_retention(1)
        service = agent.services.get(WorkspaceService)
        await service.write_text("workspace:plan.md", "old")
        await service.write_text("workspace:removed.md", "temporary")
        await service.trash_resource("workspace:removed.md")
        image = await service.stage_input_image(_image())
        original = await agent.submit_turn(
            UserTurnRequest("keep this discussion", attachments=(image.ticket,))
        )
        await original.wait()
        saved = original.attachments[0]
        clock.value += timedelta(days=120)
        llm.results.extend(_LLM().results)
        await (await agent.submit_turn(UserTurnRequest("continue"))).wait()
        endpoint = endpoints[0]
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_endpoint_app(endpoint, endpoint.settings)),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            selection = {"ref": "workspace:plan.md", "day": prior}
            copy = {
                "source_ref": f"workspace_archive:{prior}/plan.md",
                "target_ref": "workspace:recovered.md",
            }
            assert (await client.get("/v2/workspace/resource", params=selection)).json()["text"] == "old"
            clock.value += timedelta(days=1)
            llm.results.extend(_LLM().results)
            await (await agent.submit_turn(UserTurnRequest("continue again"))).wait()
            await agent.services.get(WorkspaceService).write_text("workspace:plan.md", "new")
            days = (await client.get("/v2/days")).json()["items"]
            assert {"day": prior, "active": False} in days
            for url, params in (
                ("/v2/workspace/manifest", {"day": prior}),
                ("/v2/workspace/blob", {"day": prior, "ref": saved}),
                ("/v2/workspace/resource", selection),
            ):
                response = await client.get(url, params=params)
                assert response.status_code == 410 and "workspace.archive_expired" in response.text
            assert (await client.post("/v2/workspace/copy", json=copy)).status_code == 410
            trash = await client.get("/v2/workspace/trash", params={"day": prior})
            assert trash.json()["items"][0]["original"]["ref"] == "workspace:removed.md"
            history = await client.get(f"/v2/session/turns/{original.turn_id}")
            message = history.json()["items"][0]
            assert message["attachments"] == [saved] and message["attachment_status"] == "expired"
            assert message["text"] == "keep this discussion"
            assert message["attachment_locators"] == [{"ref": saved, "day": prior}]
            llm.calls.clear()
            llm.results.extend(_LLM().results)
            review = await agent.submit_turn(
                ReflectionRequest(
                    scope=ReflectionScope.MEMORY, trigger=ReflectionTrigger.MANUAL,
                    target_day=source_day,
                )
            )
            assert (await review.wait()).status is ReflectionStatus.COMPLETED
            history_text = "\n".join(
                part.text for m in llm.calls[0].messages.messages
                if m.label.startswith("session:") for part in m.parts if isinstance(part, TextPart)
            )
            assert "keep this discussion" in history_text and saved not in history_text
            assert not any(
                isinstance(p, ImagePart) for call in llm.calls for m in call.messages.messages
                for p in m.parts
            )
            await set_retention(0)
            history = await client.get("/v2/session/turns", params={"day": prior})
            assert history.status_code == 200 and history.json()["items"]
            assert (await client.post("/v2/workspace/copy", json=copy)).status_code == 410
            service = agent.services.get(WorkspaceService)
            assert (await service.read_text("workspace:plan.md")).text == "new"
    finally:
        await agent.shutdown()


@pytest.mark.parametrize("loss", ["session", "workspace", "record", "journal"])
async def test_local_archive_loss_does_not_prevent_active_work(tmp_path: Path, loss: str) -> None:
    clock, llm = _Clock(), _LLM()
    endpoints = []
    agent = await _create(tmp_path, llm, endpoints=endpoints, clock=clock)
    llm.release.set()
    await agent.start()
    try:
        prior = str(clock.today())
        await agent.services.get(WorkspaceService).write_text("workspace:old.md", "old")
        await (await agent.submit_turn(UserTurnRequest("preserve my words"))).wait()
        clock.value += timedelta(days=1)
        llm.results.extend(_LLM().results)
        await (await agent.submit_turn(UserTurnRequest("new day"))).wait()
        root, = (p for p in (tmp_path / "project/archive").iterdir() if p.is_dir())
        if loss in {"session", "workspace"}:
            (root / loss).rename(root / "external")
        elif loss == "record":
            (root / "session/turns/1.json").write_text("{")
        else:
            (root / "transition.json").write_text("{")
        await agent.reload_config()
        llm.results.extend(_LLM().results)
        current = await agent.submit_turn(UserTurnRequest("still running"))
        assert (await current.wait()).status is TurnOutcomeStatus.ANSWERED
        endpoint = endpoints[0]
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_endpoint_app(endpoint, endpoint.settings)),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            history = await client.get("/v2/session/turns", params={"day": prior})
            resource = await client.get(
                "/v2/workspace/resource", params={"day": prior, "ref": "workspace:old.md"}
            )
            if loss == "workspace":
                assert history.status_code == 200 and "preserve my words" in history.text
            else:
                assert history.status_code == (503 if loss == "record" else 404)
            if loss in {"session", "record"}:
                assert resource.status_code == 200 and resource.json()["text"] == "old"
            else:
                assert resource.status_code == 404
    finally:
        await agent.shutdown()


async def test_user_revisits_only_selected_archived_pixels_and_copies_file(tmp_path: Path) -> None:
    llm, clock = _LLM(), _Clock()
    llm.release.set()
    agent = await _create(tmp_path, llm, clock=clock)
    await agent.start()
    try:
        old_day = clock.today()
        service = agent.services.get(WorkspaceService)
        await service.write_bundle((WorkspaceBundleWrite("workspace:before.png", _image()),))
        first = await agent.submit_turn(
            UserTurnRequest("login layout", attachments=("workspace:before.png",))
        )
        assert (await first.wait()).status is TurnOutcomeStatus.ANSWERED
        source = first.attachments[0].removeprefix("workspace:")
        dated = f"workspace_archive:{old_day}/{source}"
        leaf = f"session:turn/{first.turn_id}#input/0"
        clock.value += timedelta(days=1)
        llm.calls.clear()
        for index, (action, args) in enumerate((
            ("core.context.inspect", {"ref": f"session:history/{old_day}", "query": "login"}),
            ("core.context.inspect", {"ref": leaf}),
            ("core.context.inspect", {"ref": dated}),
            ("workspace.copy", {"source_ref": dated, "target_ref": "workspace:review.png"}),
        )):
            for call in (
                ToolCallRecord(
                    f"domain-{index}", "select_action_domains",
                    {"domains": [action.partition(".")[0]]}, ToolKind.CONTROL,
                ),
                ToolCallRecord(f"read-{index}", action, {**args}, ToolKind.ACTION),
            ):
                llm.results.append(TaskResult.success(
                    raw_response=RawResponse("", "fake", "fake", tool_calls=(call,)),
                    answer=None, tool_calls=(call,),
                ))
        llm.results.extend(_LLM().results)
        current = await agent.submit_turn(UserTurnRequest("compare yesterday's design"))
        assert (await asyncio.wait_for(current.wait(), 15)).status is TurnOutcomeStatus.ANSWERED
        assert current.active_day == clock.today()
        assert all(
            not isinstance(p, ImagePart)
            for call in llm.calls[:6] for m in call.messages.messages for p in m.parts
        )
        assert old_day != current.active_day and source not in str(llm.calls[0].messages)
        for index, expected in ((0, leaf), (1, dated)):
            message = next(
                m for m in llm.calls[2 * index + 2].messages.messages
                if isinstance(m, ToolResultMessage) and m.call_id == f"read-{index}"
            )
            assert expected in str(message.parts)
        visual = next(m for m in llm.calls[6].messages.messages if m.label == "trace_visual")
        assert dated in str(visual.parts[0])
        assert [p.data for p in visual.parts if isinstance(p, ImagePart)] == [_image()]
        active = agent.services.get(WorkspaceService)
        assert (await active.read_image("workspace:review.png")).data == _image()
        assert not (tmp_path / "project/runtime/workspace/inputs").exists()
    finally:
        await agent.shutdown()


async def test_missing_queued_input_does_not_block_next_request(tmp_path: Path) -> None:
    clock, llm = _Clock(), _LLM()
    llm.results.extend(_LLM().results)
    agent = await _create(tmp_path, llm, clock=clock)
    await agent.start()
    try:
        first = await agent.submit_turn(UserTurnRequest("wait"))
        await asyncio.wait_for(llm.started.wait(), 5)
        service = agent.services.get(WorkspaceService)
        image = await service.stage_input_image(_image())
        pending = await agent.submit_turn(UserTurnRequest("", attachments=(image.ticket,)))
        # A host edit is outside the owner mutation API. Never substitute it.
        staging = tmp_path / "project/runtime/workspace/.tinysoul/input-staging"
        (staging / str(image.day) / image.ticket.split("/")[-1]).write_bytes(_image(7))
        clock.value += timedelta(days=1)
        llm.release.set()
        assert (await first.wait()).status is TurnOutcomeStatus.ANSWERED
        result = await asyncio.wait_for(pending.wait(), 10)
        assert result.request_failure is RequestFailure.FAILED and not pending.turn_id
        assert result.error_type == "attachment_unavailable"
        followup = await agent.submit_turn(UserTurnRequest("next"))
        assert (await followup.wait()).status is TurnOutcomeStatus.ANSWERED
    finally:
        llm.release.set()
        await agent.shutdown()


async def test_http_images_pin_and_tool_replay(tmp_path: Path) -> None:
    llm = _LLM()
    for calls in reversed(
        (
            (
                ToolCallRecord(
                    "domain",
                    "select_action_domains",
                    {"domains": ["workspace"]},
                    ToolKind.CONTROL,
                ),
            ),
            (
                ToolCallRecord(
                    "picture",
                    "workspace.inspect",
                    {"ref": "workspace:chart.png"},
                    ToolKind.ACTION,
                ),
                ToolCallRecord(
                    "note",
                    "workspace.inspect",
                    {"ref": "workspace:note.md"},
                    ToolKind.ACTION,
                ),
            ),
        )
    ):
        llm.results.appendleft(
            TaskResult.success(
                raw_response=RawResponse("", "fake", "fake", tool_calls=calls),
                answer=None,
                tool_calls=calls,
            )
        )
    endpoints = []
    agent = await _create(tmp_path, llm, endpoints=endpoints)
    await agent.start()
    try:
        endpoint = endpoints[0]
        app = create_endpoint_app(endpoint, endpoint.settings)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            headers = {"Content-Type": "application/octet-stream"}
            response = await client.post(
                "/v2/workspace/inputs", content=_image(), headers=headers
            )
            assert response.status_code == 200, response.text
            ref = response.json()["ticket"]
            day = response.json()["day"]
            assert ref.startswith("upload:")
            assert not (tmp_path / "project/runtime/workspace/inputs").exists()
            repeated = await client.post(
                "/v2/workspace/inputs",
                content=_image(),
                headers=headers,
            )
            assert repeated.json()["ticket"] == ref
            assert (
                await client.post(
                    "/v2/workspace/inputs", content=_image()[:8], headers=headers
                )
            ).status_code == 400
            pin = await client.post("/v2/workspace/pin", json={"refs": [ref]})
            assert pin.status_code == 409
            wrong = {"attachments": [ref], "attachment_day": "1999-12-31"}
            conflict = await client.post("/v2/requests", json=wrong)
            assert conflict.status_code == 409
            assert "turn.attachment_day_mismatch" in conflict.text
            assert (
                await client.post(
                    "/v2/requests", json={"attachments": ["workspace:missing.png"]}
                )
            ).status_code == 400
            await client.put(
                "/v2/workspace/blob",
                params={"ref": "workspace:chart.png"},
                content=_image(4),
                headers=headers,
            )
            await agent.services.get(WorkspaceService).write_text(
                "workspace:note.md", "body"
            )
            pin = await client.post(
                "/v2/workspace/pin", json={"refs": ["workspace:chart.png"]}
            )
            assert pin.json()["records"][0]["pin_sources"] == ["explicit"]
            created = await client.post(
                "/v2/requests",
                json={
                    "attachments": [ref, ref],
                    "command_id": "photo",
                    "attachment_day": day,
                },
            )
            assert created.status_code == 202, created.text
            await asyncio.wait_for(llm.started.wait(), 5)
            assert (
                await client.post("/v2/requests/photo/input", json=wrong)
            ).status_code == 409
            payload = {"attachments": [ref], "attachment_day": day, "input_id": "extra"}
            added = await client.post("/v2/requests/photo/input", json=payload)
            assert added.status_code == 200 and added.json()["accepted"], added.text
            retry = await client.post("/v2/requests/photo/input", json=payload)
            assert retry.status_code == 200 and not retry.json()["accepted"]
            llm.release.set()
            handle = agent.commands.request("photo")
            assert handle is not None
            outcome = await asyncio.wait_for(handle.wait(), 10)
            assert outcome.status is TurnOutcomeStatus.ANSWERED, outcome
            messages = llm.calls[2].messages.messages
            replay = tool_replay_plan(messages)
            assert len(replay.result_indices) == 2
            visual = messages[max(replay.result_indices) + 1]
            assert visual.label == "trace_visual"
            assert [p.data for p in visual.parts if isinstance(p, ImagePart)] == [
                _image(4)
            ]
            interactions = (await client.get("/v2/requests/photo/interactions")).json()
            users = [i for i in interactions["items"] if i["role"].startswith("user.")]
            assert len(users) == 2 and all(i["text"] == "" for i in users)
            assert users[0]["attachment_locators"][0]["day"] == str(handle.active_day)
            assert users[0]["attachments"] == list(handle.attachments)
            assert len(handle.attachments) == 2
            prefix = handle.attachments[0].removesuffix("-01.png")
            assert prefix.startswith("workspace:inputs/") and prefix.endswith("-T01")
            assert handle.attachments[1] == prefix + "-02.png"
            assert users[1]["attachments"] == [prefix + "-03.png"]
            assert "upload:" not in str(interactions)
            assert len(list((tmp_path / "project/runtime/workspace/inputs").iterdir())) == 3
    finally:
        await agent.shutdown()


@pytest.mark.parametrize("origin", ("external", "sdk"))
async def test_workspace_change_resumes_same_turn_with_current_model_state(
    tmp_path: Path, origin: str
) -> None:
    llm = _LLM()
    for call in reversed(
        (
            ToolCallRecord(
                "select_wait",
                "select_action_domains",
                {"domains": ["core"]},
                ToolKind.CONTROL,
            ),
            ToolCallRecord(
                "wait", "core.wait", {"topic": "workspace.changed"}, ToolKind.ACTION
            ),
        )
    ):
        llm.results.appendleft(
            TaskResult.success(
                raw_response=RawResponse("", "fake", "fake", tool_calls=(call,)),
                answer=None,
                tool_calls=(call,),
            )
        )
    llm.release.set()
    agent = await _create(tmp_path, llm, watch_workspace=origin == "external")
    await agent.start()
    try:
        active = await agent.submit_turn(UserTurnRequest("Wait for a resource"))
        async with asyncio.timeout(5):
            while active.wait_reason is not WaitReason.EVENT:
                assert not active.done
                await asyncio.sleep(0.01)
        if origin == "external":
            (tmp_path / "project/runtime/workspace/new.md").write_text(
                "private resource body", encoding="utf-8"
            )
        else:
            await agent.services.get(WorkspaceService).write_text(
                "workspace:new.md", "private resource body"
            )
        result = await asyncio.wait_for(active.wait(), 5)
        assert result.status is TurnOutcomeStatus.ANSWERED
        assert len(llm.calls) == 5
        state = next(
            message
            for message in llm.calls[2].messages.messages
            if message.label == "workspace"
        )
        part = state.parts[0]
        assert isinstance(part, TextPart)
        assert "workspace:new.md" in part.text
        assert "private resource body" not in part.text
        expected_source = "workspace.owner" if origin == "sdk" else "workspace.fswatch"
        assert any(
            isinstance(part, TextPart)
            and expected_source in part.text
            and "workspace:new.md" in part.text
            and "event_id" not in part.text
            for msg in llm.calls[2].messages.messages
            if msg.label == "phase_note"
            for part in msg.parts
        )
    finally:
        await agent.shutdown()


async def test_watcher_binding_survives_rejected_reload_and_changes_on_success(
    tmp_path: Path,
) -> None:
    llm = _LLM()
    agent = await _create(tmp_path, llm, watch_workspace=True)
    assert all(item.state is SourceState.STOPPED for item in agent.status().sources)
    await agent.start()
    try:
        original = agent.services.get(WorkspaceService)
        active = await agent.submit_turn(UserTurnRequest("work"))
        await asyncio.wait_for(llm.started.wait(), 3)
        with pytest.raises(ConfigError):
            await agent.reload_config()
        assert (
            next(
                item
                for item in agent.status().sources
                if item.source == "workspace.fswatch"
            ).state
            is SourceState.RUNNING
        )
        llm.release.set()
        assert (await active.wait()).status is TurnOutcomeStatus.ANSWERED
        await agent.patch_config(
            (
                ConfigMutation(
                    source_id="project:configs/workspace.toml",
                    path="workspace.watch.enabled",
                    op="set",
                    value=False,
                ),
            )
        )
        await agent.reload_config()
        assert (
            next(
                item
                for item in agent.status().sources
                if item.source == "workspace.fswatch"
            ).state
            is SourceState.DISABLED
        )
        with pytest.raises(AgentServiceStaleError):
            await original.snapshot()
        await agent.services.get(WorkspaceService).write_text(
            "workspace:after.md", "still writable"
        )
    finally:
        llm.release.set()
        await agent.shutdown()


async def test_failed_split_does_not_resume_watcher_on_partial_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tinysoul.runtime import RuntimeException

    clock = _Clock()
    agent = await _create(tmp_path, _LLM(), clock=clock, watch_workspace=True)
    await agent.start()
    try:
        service = agent.services.get(WorkspaceService)
        await service.write_text("workspace:a.md", "first")
        await service.write_text("workspace:b.md", "second")
        original = Path.rename

        def interrupt(path: Path, target: Path) -> Path:
            if path.name == "b.md":
                raise OSError("interrupted")
            return original(path, target)

        clock.value += timedelta(days=1)
        with monkeypatch.context() as patch:
            patch.setattr(Path, "rename", interrupt)
            with pytest.raises(RuntimeException):
                await agent.reload_config()
        assert (
            next(
                item
                for item in agent.status().sources
                if item.source == "workspace.fswatch"
            ).state
            is SourceState.STOPPED
        )
        workspace = tmp_path / "project/runtime/workspace"
        assert not (workspace / "a.md").exists() and (workspace / "b.md").exists()
        await agent.reload_config()
        assert (
            next(
                item
                for item in agent.status().sources
                if item.source == "workspace.fswatch"
            ).state
            is SourceState.RUNNING
        )
        assert not (workspace / "b.md").exists()
        with pytest.raises(AgentServiceStaleError):
            await service.snapshot()
    finally:
        await agent.shutdown()


async def test_source_start_failure_keeps_previous_generation_and_listener(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from tinysoul.environment.errors import EnvironmentError
    from tinysoul.plugins.workspace.events import WorkspaceRuntime
    from tinysoul.runtime import RuntimeException
    from tinysoul.runtime.sources import EventSink

    agent = await _create(tmp_path, _LLM(), watch_workspace=True)
    await agent.start()
    original_start = WorkspaceRuntime.start
    reject_candidate = True

    async def start(source: WorkspaceRuntime, publish: EventSink) -> None:
        nonlocal reject_candidate
        if reject_candidate:
            reject_candidate = False
            raise EnvironmentError("Test candidate source could not start")
        await original_start(source, publish)

    monkeypatch.setattr(WorkspaceRuntime, "start", start)
    try:
        service = agent.services.get(WorkspaceService)
        with pytest.raises(RuntimeException) as failed:
            await agent.reload_config()
        assert failed.value.payload["source"] == "workspace.fswatch"
        assert failed.value.payload["error_type"] == "EnvironmentError"
        assert (
            next(
                item
                for item in agent.status().sources
                if item.source == "workspace.fswatch"
            ).state
            is SourceState.RUNNING
        )
        (tmp_path / "project/runtime/workspace/recovered.md").write_text(
            "observed by the original owner", encoding="utf-8"
        )
        async with asyncio.timeout(5):
            while not (await service.snapshot()).resources:
                await asyncio.sleep(0.01)
        assert (await service.stat("workspace:recovered.md")).size > 0
    finally:
        await agent.shutdown()
