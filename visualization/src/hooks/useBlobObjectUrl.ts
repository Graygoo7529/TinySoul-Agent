import { useEffect, useState } from "react";
import { apiErrorCode } from "../api/v2/errors";
import { protocolText } from "../i18n";

export interface BlobObjectUrl {
  url: string | null;
  mediaType: string | null;
  loading: boolean;
  error: string | null;
  rawError?: unknown;
}

/** Caller supplies a stable, authenticated read bound to its resource/connection. */
export function useBlobObjectUrl(read: ((signal: AbortSignal) => Promise<Response>) | null): BlobObjectUrl {
  const [state, setState] = useState<BlobObjectUrl>({ url: null, mediaType: null, loading: read !== null, error: null, rawError: null });
  useEffect(() => {
    if (!read) {
      setState({ url: null, mediaType: null, loading: false, error: null, rawError: null });
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setState({ url: null, mediaType: null, loading: true, error: null, rawError: null });
    read(controller.signal).then(async (response) => {
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setState({ url: objectUrl, mediaType: response.headers.get("Content-Type"), loading: false, error: null, rawError: null });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const code = apiErrorCode(error);
      const localized = code !== null ? protocolText(code) : undefined;
      setState({
        url: null,
        mediaType: null,
        loading: false,
        error: localized ?? (error instanceof Error ? error.message : String(error)),
        rawError: error,
      });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [read]);
  return state;
}
