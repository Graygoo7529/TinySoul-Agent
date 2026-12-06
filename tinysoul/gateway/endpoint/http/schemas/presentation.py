"""Typed interface settings mutations."""

from pydantic import BaseModel, ConfigDict, Field
from pydantic_core import PydanticCustomError

from tinysoul.gateway.presentation import (
    ComponentStyle,
    InterfaceLocale,
    InterfaceDensity,
    InterfaceSettingsPatch,
    MonoFont,
    ProseFont,
    SansFont,
    ThemeMode,
)


class InterfaceChangesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locale: InterfaceLocale | None = None
    theme: ThemeMode | None = None
    component_style: ComponentStyle | None = None
    font_sans: SansFont | None = None
    font_prose: ProseFont | None = None
    font_mono: MonoFont | None = None
    font_size: int | None = Field(default=None, strict=True, ge=12, le=18)
    code_font_size: int | None = Field(default=None, strict=True, ge=11, le=18)
    line_height: float | None = Field(default=None, strict=True, ge=1.3, le=2.0)
    paragraph_spacing: float | None = Field(default=None, strict=True, ge=0.25, le=1.4)
    density: InterfaceDensity | None = None
    reduced_motion: bool | None = Field(default=None, strict=True)

    def model_post_init(self, __context: object) -> None:
        if not self.model_fields_set or any(
            getattr(self, name) is None for name in self.model_fields_set
        ):
            raise PydanticCustomError(
                "interface_changes", "Changes require non-null field values"
            )

    def to_patch(self) -> InterfaceSettingsPatch:
        return InterfaceSettingsPatch(
            locale=self.locale,
            theme=self.theme,
            component_style=self.component_style,
            font_sans=self.font_sans,
            font_prose=self.font_prose,
            font_mono=self.font_mono,
            font_size=self.font_size,
            code_font_size=self.code_font_size,
            line_height=self.line_height,
            paragraph_spacing=self.paragraph_spacing,
            density=self.density,
            reduced_motion=self.reduced_motion,
        )


class PresentationPatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changes: InterfaceChangesRequest
