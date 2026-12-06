import type {
  InterfaceSettings,
  PresentationAssets,
  PresentationConfig,
  ShortcutSettings,
  ShortcutsConfig,
} from "../presentation";
import type { RequestOptions, V2Transport } from "../transport";

export class PresentationClient {
  constructor(private readonly transport: V2Transport) {}

  configuration(options?: RequestOptions): Promise<PresentationConfig> {
    return this.transport.get("/presentation/configs/interface", options);
  }

  saveConfiguration(changes: Partial<InterfaceSettings>, options?: RequestOptions): Promise<PresentationConfig> {
    return this.transport.patch("/presentation/configs/interface", { ...options, body: { changes } });
  }

  shortcuts(options?: RequestOptions): Promise<ShortcutsConfig> {
    return this.transport.get("/presentation/configs/shortcuts", options);
  }

  saveShortcuts(changes: Partial<ShortcutSettings>, options?: RequestOptions): Promise<ShortcutsConfig> {
    return this.transport.patch("/presentation/configs/shortcuts", { ...options, body: { changes } });
  }

  assets(options?: RequestOptions): Promise<PresentationAssets> {
    return this.transport.get("/presentation/assets", options);
  }

  readBlob(path: string, options?: RequestOptions): Promise<Response> {
    return this.transport.readBlob("/presentation/assets/content", { ...options, query: { path } });
  }
}
