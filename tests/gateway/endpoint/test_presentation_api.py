from pathlib import Path
import json

from fastapi.testclient import TestClient

from tests.gateway.endpoint.test_endpoint_api import _auth, _engine
from tinysoul.gateway.endpoint.http import create_endpoint_app
from tinysoul.gateway.endpoint.http.schemas.responses import (
    PresentationAssetsResponse,
    PresentationConfigResponse,
    PresentationShortcutsResponse,
)


def test_presentation_works_without_agent_binding_and_preserves_values(
    tmp_path: Path,
) -> None:
    engine, _, _ = _engine(tmp_path)
    engine.unbind()
    with TestClient(create_endpoint_app(engine, engine.settings)) as client:
        path = "/v2/presentation/configs/interface"
        assert client.get(path).status_code == 401
        initial = client.get(path, headers=_auth())
        assert initial.status_code == 200
        assert not initial.json()["exists"]
        response = client.patch(
            path,
            headers=_auth(),
            json={
                "changes": {
                    "locale": "en-US",
                    "theme": "light",
                    "component_style": "etched",
                    "backdrop": "blueprint",
                    "backdrop_motion": "vivid",
                    "chrome_style": "aurora",
                    "font_prose": "inherit",
                    "code_font_size": 14,
                    "paragraph_spacing": 0.9,
                }
            },
        )
        assert response.status_code == 200
        parsed = PresentationConfigResponse.model_validate_json(
            response.text, strict=True
        )
        assert parsed.exists
        assert parsed.values.theme == "light"
        assert parsed.values.locale == "en-US"
        assert parsed.values.component_style == "etched"
        assert parsed.values.backdrop == "blueprint"
        assert parsed.values.backdrop_motion == "vivid"
        assert parsed.values.chrome_style == "aurora"
        assert parsed.values.font_prose == "inherit"
        assert parsed.values.code_font_size == 14
        assert parsed.values.paragraph_spacing == 0.9
        assert parsed.defaults.theme == "dark"
        assert parsed.defaults.component_style == "luminous"
        assert parsed.defaults.backdrop == "starfield"
        assert parsed.defaults.backdrop_motion == "subtle"
        assert parsed.defaults.chrome_style == "starfield"
        assert parsed.defaults.font_sans == "noto_serif"
        assert parsed.defaults.font_prose == "noto_serif"
        assert parsed.defaults.font_size == 15
        assert parsed.defaults.code_font_size == 13
        assert parsed.defaults.line_height == 1.7
        assert parsed.defaults.paragraph_spacing == 0.75
        assert (tmp_path / "presentation/configs/interface.toml").is_file()
        second = client.patch(
            path, headers=_auth(), json={"changes": {"font_size": 16}}
        )
        assert second.json()["values"]["theme"] == "light"
        assert second.json()["values"]["component_style"] == "etched"
        assert second.json()["values"]["backdrop"] == "blueprint"
        assert second.json()["values"]["backdrop_motion"] == "vivid"
        assert second.json()["values"]["chrome_style"] == "aurora"
        assert second.json()["values"]["font_prose"] == "inherit"
        assert client.get(path, headers=_auth()).json()["values"]["font_size"] == 16
        assert (
            client.get("/v2/presentation/configs/unknown", headers=_auth()).status_code
            == 404
        )
        for changes in (
            {"locale": "fr-FR"},
            {"theme": None},
            {"component_style": "neon"},
            {"component_style": None},
            {"backdrop": "follow"},
            {"backdrop": None},
            {"backdrop_motion": "turbo"},
            {"backdrop_motion": None},
            {"chrome_style": "unknown"},
            {"chrome_style": None},
            {"font_prose": "comic"},
            {"font_prose": None},
            {"paragraph_spacing": 0.1},
            {"paragraph_spacing": 2.0},
            {"paragraph_spacing": True},
            {"font_size": True},
            {"font_size": 30},
            {"code_font_size": True},
            {"code_font_size": 9},
            {"code_font_size": 24},
            {"unknown": 1},
            {},
        ):
            invalid = client.patch(path, headers=_auth(), json={"changes": changes})
            assert invalid.status_code == 422
            assert invalid.json()["error"]["code"] == "request.invalid"
        schema = client.get("/openapi.json", headers=_auth()).json()
        assert schema["paths"][path.replace("interface", "{document_id}")]["patch"][
            "responses"
        ]["200"]["content"]["application/json"]["schema"]["$ref"]

        shortcuts_path = "/v2/presentation/configs/shortcuts"
        shortcuts_init = client.get(shortcuts_path, headers=_auth())
        assert shortcuts_init.status_code == 200
        parsed_shortcuts = PresentationShortcutsResponse.model_validate_json(
            shortcuts_init.text, strict=True
        )
        assert not parsed_shortcuts.exists
        assert parsed_shortcuts.values.editor_heading_1 == "Mod+1"
        patched_shortcuts = client.patch(
            shortcuts_path,
            headers=_auth(),
            json={"changes": {"editor_heading_1": "Mod+Alt+1", "workspace_rename": ""}},
        )
        assert patched_shortcuts.status_code == 200
        assert patched_shortcuts.json()["values"]["editor_heading_1"] == "Mod+Alt+1"
        assert patched_shortcuts.json()["values"]["workspace_rename"] == ""
        for bad_shortcuts in (
            {"editor_heading_1": "a"},
            {"editor_heading_1": None},
            {"unknown": "F8"},
            {},
        ):
            rejected = client.patch(
                shortcuts_path, headers=_auth(), json={"changes": bad_shortcuts}
            )
            assert rejected.status_code == 422
            assert rejected.json()["error"]["code"] == "request.invalid"
        conflict = client.patch(
            shortcuts_path,
            headers=_auth(),
            json={"changes": {"editor_heading_2": "Mod+Alt+1"}},
        )
        assert conflict.status_code == 422
        assert conflict.json()["error"]["code"] == "presentation.invalid_config"


def test_presentation_assets_use_authenticated_binary_route(tmp_path: Path) -> None:
    engine, _, _ = _engine(tmp_path)
    image = tmp_path / "presentation/assets/images/test.png"
    image.parent.mkdir(parents=True)
    image.write_bytes(b"\x89PNG\r\n\x1a\n")
    with TestClient(create_endpoint_app(engine, engine.settings)) as client:
        listing = client.get("/v2/presentation/assets", headers=_auth())
        assert listing.status_code == 200
        assets = PresentationAssetsResponse.model_validate_json(
            listing.text, strict=True
        )
        relative = assets.items[0].path
        url = "/v2/presentation/assets/content"
        assert client.get(url, params={"path": relative}).status_code == 401
        response = client.get(url, params={"path": relative}, headers=_auth())
        assert response.content == image.read_bytes()
        assert response.headers["content-type"] == "image/png"
        assert "attachment" in response.headers["content-disposition"]
        invalid = client.get(url, params={"path": "../../secret"}, headers=_auth())
        assert invalid.status_code == 422
        assert invalid.json()["error"]["code"] == "presentation.invalid_path"
        assert str(tmp_path) not in json.dumps(invalid.json())
