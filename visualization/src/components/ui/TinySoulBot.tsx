import { useId } from "react";

export type TinySoulBotMood =
  | "idle"
  | "thinking"
  | "executing"
  | "waiting"
  | "offline";

export type TinySoulBotReaction = "happy" | "wink" | "sparkle";

function starPath(cx: number, cy: number, r: number, innerRatio = 0.34): string {
  const ir = r * innerRatio;
  return [
    `M ${cx} ${cy - r}`,
    `L ${cx + ir} ${cy - ir}`,
    `L ${cx + r} ${cy}`,
    `L ${cx + ir} ${cy + ir}`,
    `L ${cx} ${cy + r}`,
    `L ${cx - ir} ${cy + ir}`,
    `L ${cx - r} ${cy}`,
    `L ${cx - ir} ${cy - ir}`,
    "Z",
  ].join(" ");
}

/**
 * TinySoul's companion bot mark with a dimensional outer shell + inner visor
 * screen, expressive glossy capsule eyes, and a floating 4-point Soul Spark:
 *
 * - `mode="avatar"`: clean monochrome `currentColor` silhouette for muted
 *   secondary contexts (`AgentReason`).
 * - `mode="chat"`: aurora-tinted dimensional face for `AgentRow` message
 *   avatars (`size={21}` on a translucent micro-crystal plate); gently pulses
 *   its Soul Spark while `active` (live turn / streaming output).
 * - `mode="mascot"`: frameless interactive companion in `NavRail`, mirroring
 *   live runtime state and responding to hover/click Easter-egg reactions.
 */
export function TinySoulBot({
  mode = "avatar",
  mood = "idle",
  reaction = null,
  active = false,
  size = 16,
  className = "",
}: {
  mode?: "avatar" | "chat" | "mascot";
  mood?: TinySoulBotMood;
  reaction?: TinySoulBotReaction | null;
  active?: boolean;
  size?: number;
  className?: string;
}) {
  const uid = useId();

  if (mode === "avatar") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        data-tinysoul-bot="avatar"
        className={`shrink-0 ${className}`}
      >
        <path d={starPath(12, 2.95, 2.3, 0.35)} fill="currentColor" />
        <rect x="1.35" y="11.45" width="1.45" height="3.8" rx="0.72" fill="currentColor" opacity="0.65" />
        <rect x="21.2" y="11.45" width="1.45" height="3.8" rx="0.72" fill="currentColor" opacity="0.65" />
        <rect
          x="3.1"
          y="6.8"
          width="17.8"
          height="13.0"
          rx="6.0"
          stroke="currentColor"
          strokeWidth="1.7"
        />
        <rect
          x="5.15"
          y="8.85"
          width="13.7"
          height="8.9"
          rx="4.1"
          fill="currentColor"
          opacity="0.1"
        />
        <rect x="7.95" y="11.45" width="2.3" height="3.7" rx="1.15" fill="currentColor" />
        <rect x="13.75" y="11.45" width="2.3" height="3.7" rx="1.15" fill="currentColor" />
        <circle cx="8.75" cy="12.4" r="0.52" fill="var(--bg-elev)" opacity="0.75" />
        <circle cx="14.55" cy="12.4" r="0.52" fill="var(--bg-elev)" opacity="0.75" />
      </svg>
    );
  }

  if (mode === "chat") {
    const strokePaint = `url(#${uid}-chat-stroke)`;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        data-tinysoul-bot="chat"
        data-active={active ? "true" : undefined}
        className={`soul-bot-svg shrink-0 overflow-visible text-accent ${className}`}
      >
        <defs>
          <linearGradient id={`${uid}-chat-stroke`} x1="2" y1="2" x2="22" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--soul-stop-1, var(--accent))" }} />
            <stop offset="52%" style={{ stopColor: "var(--soul-stop-2, var(--hue-violet))" }} />
            <stop offset="100%" style={{ stopColor: "var(--soul-stop-3, var(--info))" }} />
          </linearGradient>
          <linearGradient id={`${uid}-chat-shell`} x1="3" y1="7" x2="21" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.08 }} />
            <stop offset="100%" style={{ stopColor: "var(--info)", stopOpacity: 0.03 }} />
          </linearGradient>
          <linearGradient id={`${uid}-chat-screen`} x1="5" y1="9" x2="19" y2="18" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.13 }} />
            <stop offset="100%" style={{ stopColor: "var(--hue-violet)", stopOpacity: 0.07 }} />
          </linearGradient>
        </defs>
        <g className={`soul-bot-spark ${active ? "soul-bot-spark-thinking" : "soul-bot-spark-idle"}`}>
          <path d={starPath(12, 2.95, 2.35, 0.35)} fill={strokePaint} />
        </g>
        <g className="soul-bot-head">
          <rect x="1.35" y="11.45" width="1.45" height="3.8" rx="0.72" fill={strokePaint} opacity="0.62" />
          <rect x="21.2" y="11.45" width="1.45" height="3.8" rx="0.72" fill={strokePaint} opacity="0.62" />
          <rect
            x="3.1"
            y="6.8"
            width="17.8"
            height="13.0"
            rx="6.0"
            className="soul-bot-visor"
            fill={`url(#${uid}-chat-shell)`}
            stroke={strokePaint}
            strokeWidth="1.6"
          />
          <rect
            x="5.15"
            y="8.85"
            width="13.7"
            height="8.9"
            rx="4.15"
            className="soul-bot-screen"
            fill={`url(#${uid}-chat-screen)`}
            stroke={strokePaint}
            strokeOpacity="0.22"
            strokeWidth="0.75"
          />
          <rect x="7.95" y="11.4" width="2.35" height="3.8" rx="1.18" fill={strokePaint} />
          <rect x="13.7" y="11.4" width="2.35" height="3.8" rx="1.18" fill={strokePaint} />
          <circle className="soul-bot-glint" cx="8.78" cy="12.35" r="0.58" fill="var(--bg-elev)" opacity="0.82" />
          <circle className="soul-bot-glint" cx="14.53" cy="12.35" r="0.58" fill="var(--bg-elev)" opacity="0.82" />
        </g>
      </svg>
    );
  }

  const offline = mood === "offline" && reaction === null;
  const strokePaint = offline ? "currentColor" : `url(#${uid}-stroke)`;
  const shellFill = offline ? "none" : `url(#${uid}-visor)`;
  const screenFill = offline ? "none" : `url(#${uid}-screen)`;

  const headStateClass =
    reaction === "happy"
      ? "soul-bot-react-happy"
      : reaction === "wink"
        ? "soul-bot-react-wink"
        : reaction === "sparkle"
          ? "soul-bot-react-sparkle"
          : mood === "waiting"
            ? "soul-bot-mood-waiting"
            : mood === "executing"
              ? "soul-bot-mood-executing"
              : "";

  const sparkStateClass =
    reaction === "sparkle"
      ? "soul-bot-spark-spin"
      : reaction !== null
        ? "soul-bot-spark-bright"
        : mood === "thinking" || mood === "executing"
          ? "soul-bot-spark-thinking"
          : mood === "waiting"
            ? "soul-bot-spark-waiting"
            : offline
              ? "opacity-30"
              : "soul-bot-spark-idle";

  const eyesAnimClass =
    reaction !== null
      ? ""
      : mood === "idle"
        ? "soul-bot-eyes-idle"
        : mood === "thinking"
          ? "soul-bot-eyes-thinking"
          : "";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-tinysoul-bot="mascot"
      data-mood={mood}
      data-reaction={reaction ?? undefined}
      className={`soul-bot-svg shrink-0 overflow-visible ${
        offline ? "text-fg-faint" : "text-accent"
      } ${className}`}
    >
      {!offline && (
        <defs>
          <linearGradient id={`${uid}-stroke`} x1="2" y1="2" x2="22" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--soul-stop-1, var(--accent))" }} />
            <stop offset="52%" style={{ stopColor: "var(--soul-stop-2, var(--hue-violet))" }} />
            <stop offset="100%" style={{ stopColor: "var(--soul-stop-3, var(--info))" }} />
          </linearGradient>
          <linearGradient id={`${uid}-visor`} x1="3" y1="7" x2="21" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.08 }} />
            <stop offset="100%" style={{ stopColor: "var(--info)", stopOpacity: 0.03 }} />
          </linearGradient>
          <linearGradient id={`${uid}-screen`} x1="5" y1="9" x2="19" y2="18" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.13 }} />
            <stop offset="100%" style={{ stopColor: "var(--hue-violet)", stopOpacity: 0.07 }} />
          </linearGradient>
        </defs>
      )}

      {/* Floating 4-point Soul Spark above the crown */}
      <g className={`soul-bot-spark ${sparkStateClass}`}>
        <path d={starPath(12, 2.95, 2.35, 0.35)} fill={strokePaint} />
      </g>

      {/* Dimensional outer shell + inner visor screen */}
      <g className={`soul-bot-head ${headStateClass}`}>
        <rect
          x="1.35"
          y="11.45"
          width="1.45"
          height="3.8"
          rx="0.72"
          fill={strokePaint}
          opacity={offline ? "0.45" : "0.62"}
        />
        <rect
          x="21.2"
          y="11.45"
          width="1.45"
          height="3.8"
          rx="0.72"
          fill={strokePaint}
          opacity={offline ? "0.45" : "0.62"}
        />
        <rect
          x="3.1"
          y="6.8"
          width="17.8"
          height="13.0"
          rx="6.0"
          className="soul-bot-visor"
          fill={shellFill}
          stroke={strokePaint}
          strokeWidth="1.6"
        />
        <rect
          x="5.15"
          y="8.85"
          width="13.7"
          height="8.9"
          rx="4.15"
          className="soul-bot-screen"
          fill={screenFill}
          stroke={strokePaint}
          strokeOpacity={offline ? "0.14" : "0.22"}
          strokeWidth="0.75"
        />

        <g className={`soul-bot-eyes ${eyesAnimClass}`}>
          {reaction === "happy" ? (
            <>
              <path
                d="M 7.55 14.1 Q 9.12 11.75 10.7 14.1"
                stroke={strokePaint}
                strokeWidth="1.85"
                strokeLinecap="round"
              />
              <path
                d="M 13.3 14.1 Q 14.88 11.75 16.45 14.1"
                stroke={strokePaint}
                strokeWidth="1.85"
                strokeLinecap="round"
              />
            </>
          ) : reaction === "wink" ? (
            <>
              <path
                d="M 7.55 14.0 Q 9.12 11.85 10.7 14.0"
                stroke={strokePaint}
                strokeWidth="1.85"
                strokeLinecap="round"
              />
              <rect x="13.7" y="11.4" width="2.35" height="3.8" rx="1.18" fill={strokePaint} />
              <circle className="soul-bot-glint" cx="14.53" cy="12.35" r="0.58" fill="var(--bg-elev)" opacity="0.82" />
            </>
          ) : reaction === "sparkle" ? (
            <>
              <path d={starPath(9.12, 13.35, 2.15, 0.35)} fill={strokePaint} />
              <path d={starPath(14.88, 13.35, 2.15, 0.35)} fill={strokePaint} />
            </>
          ) : offline ? (
            <>
              <path
                d="M 7.8 13.35 Q 9.12 14.65 10.45 13.35"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <path
                d="M 13.55 13.35 Q 14.88 14.65 16.2 13.35"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </>
          ) : mood === "thinking" ? (
            <>
              <rect x="7.95" y="11.95" width="2.35" height="2.85" rx="1.1" fill={strokePaint} />
              <rect x="13.7" y="11.95" width="2.35" height="2.85" rx="1.1" fill={strokePaint} />
            </>
          ) : mood === "waiting" ? (
            <>
              <rect x="8.25" y="11.35" width="2.4" height="3.85" rx="1.2" fill={strokePaint} />
              <rect x="14.0" y="11.35" width="2.4" height="3.85" rx="1.2" fill={strokePaint} />
              <circle className="soul-bot-glint" cx="9.1" cy="12.3" r="0.6" fill="var(--bg-elev)" opacity="0.82" />
              <circle className="soul-bot-glint" cx="14.85" cy="12.3" r="0.6" fill="var(--bg-elev)" opacity="0.82" />
            </>
          ) : (
            <>
              <rect x="7.95" y="11.4" width="2.35" height="3.8" rx="1.18" fill={strokePaint} />
              <rect x="13.7" y="11.4" width="2.35" height="3.8" rx="1.18" fill={strokePaint} />
              <circle className="soul-bot-glint" cx="8.78" cy="12.35" r="0.58" fill="var(--bg-elev)" opacity="0.82" />
              <circle className="soul-bot-glint" cx="14.53" cy="12.35" r="0.58" fill="var(--bg-elev)" opacity="0.82" />
            </>
          )}
        </g>
      </g>
    </svg>
  );
}
