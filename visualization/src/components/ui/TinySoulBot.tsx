import { useId } from "react";

export type TinySoulBotMood =
  | "idle"
  | "thinking"
  | "executing"
  | "waiting"
  | "offline";

export type TinySoulBotReaction = "happy" | "wink" | "sparkle";

function starPath(cx: number, cy: number, r: number, innerRatio = 0.32): string {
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
 * TinySoul's companion bot mark.
 *
 * - `mode="avatar"`: clean monochrome `currentColor` silhouette for 14–16px
 *   message avatars in `ConversationRows`.
 * - `mode="mascot"`: frameless aurora-tinted companion in `NavRail`, mirroring
 *   live runtime state (`idle` / `thinking` / `executing` / `waiting` /
 *   `offline`) and responding to hover/click Easter-egg interactions.
 */
export function TinySoulBot({
  mode = "avatar",
  mood = "idle",
  reaction = null,
  size = 16,
  className = "",
}: {
  mode?: "avatar" | "mascot";
  mood?: TinySoulBotMood;
  reaction?: TinySoulBotReaction | null;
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
        <path d={starPath(12, 3.0, 2.25, 0.34)} fill="currentColor" />
        <rect x="1.6" y="11.6" width="1.4" height="3.4" rx="0.7" fill="currentColor" opacity="0.72" />
        <rect x="21.0" y="11.6" width="1.4" height="3.4" rx="0.7" fill="currentColor" opacity="0.72" />
        <rect
          x="3.5"
          y="7.1"
          width="17"
          height="12.4"
          rx="5.6"
          stroke="currentColor"
          strokeWidth="1.85"
        />
        <rect x="8.1" y="11.65" width="2.2" height="3.5" rx="1.1" fill="currentColor" />
        <rect x="13.7" y="11.65" width="2.2" height="3.5" rx="1.1" fill="currentColor" />
      </svg>
    );
  }

  const offline = mood === "offline" && reaction === null;
  const strokePaint = offline ? "currentColor" : `url(#${uid}-stroke)`;
  const fillPaint = offline ? "none" : `url(#${uid}-visor)`;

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
          <linearGradient id={`${uid}-visor`} x1="4" y1="7" x2="20" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--accent)", stopOpacity: 0.09 }} />
            <stop offset="100%" style={{ stopColor: "var(--info)", stopOpacity: 0.03 }} />
          </linearGradient>
        </defs>
      )}

      {/* Floating 4-point Soul Spark above the crown */}
      <g className={`soul-bot-spark ${sparkStateClass}`}>
        <path d={starPath(12, 3.0, 2.25, 0.33)} fill={strokePaint} />
      </g>

      {/* Expressive rounded visor head */}
      <g className={`soul-bot-head ${headStateClass}`}>
        <rect
          x="1.65"
          y="11.55"
          width="1.4"
          height="3.5"
          rx="0.7"
          fill={strokePaint}
          opacity={offline ? "0.45" : "0.62"}
        />
        <rect
          x="20.95"
          y="11.55"
          width="1.4"
          height="3.5"
          rx="0.7"
          fill={strokePaint}
          opacity={offline ? "0.45" : "0.62"}
        />
        <rect
          x="3.4"
          y="7.0"
          width="17.2"
          height="12.6"
          rx="5.8"
          className="soul-bot-visor"
          fill={fillPaint}
          stroke={strokePaint}
          strokeWidth="1.65"
        />

        <g className={`soul-bot-eyes ${eyesAnimClass}`}>
          {reaction === "happy" ? (
            <>
              <path
                d="M 7.65 14.05 Q 9.15 11.8 10.65 14.05"
                stroke={strokePaint}
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M 13.35 14.05 Q 14.85 11.8 16.35 14.05"
                stroke={strokePaint}
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </>
          ) : reaction === "wink" ? (
            <>
              <path
                d="M 7.65 13.95 Q 9.15 11.9 10.65 13.95"
                stroke={strokePaint}
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <rect x="13.75" y="11.7" width="2.2" height="3.5" rx="1.1" fill={strokePaint} />
              <circle className="soul-bot-glint" cx="14.5" cy="12.55" r="0.52" fill="var(--bg-elev)" opacity="0.7" />
            </>
          ) : reaction === "sparkle" ? (
            <>
              <path d={starPath(9.15, 13.45, 2.05, 0.34)} fill={strokePaint} />
              <path d={starPath(14.85, 13.45, 2.05, 0.34)} fill={strokePaint} />
            </>
          ) : offline ? (
            <>
              <path
                d="M 7.85 13.35 Q 9.15 14.6 10.45 13.35"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <path
                d="M 13.55 13.35 Q 14.85 14.6 16.15 13.35"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </>
          ) : mood === "thinking" ? (
            <>
              <rect x="8.05" y="12.1" width="2.2" height="2.75" rx="1.05" fill={strokePaint} />
              <rect x="13.75" y="12.1" width="2.2" height="2.75" rx="1.05" fill={strokePaint} />
            </>
          ) : mood === "waiting" ? (
            <>
              <rect x="8.35" y="11.6" width="2.3" height="3.65" rx="1.15" fill={strokePaint} />
              <rect x="14.05" y="11.6" width="2.3" height="3.65" rx="1.15" fill={strokePaint} />
              <circle className="soul-bot-glint" cx="9.15" cy="12.5" r="0.55" fill="var(--bg-elev)" opacity="0.72" />
              <circle className="soul-bot-glint" cx="14.85" cy="12.5" r="0.55" fill="var(--bg-elev)" opacity="0.72" />
            </>
          ) : (
            <>
              <rect x="8.05" y="11.7" width="2.2" height="3.5" rx="1.1" fill={strokePaint} />
              <rect x="13.75" y="11.7" width="2.2" height="3.5" rx="1.1" fill={strokePaint} />
              <circle className="soul-bot-glint" cx="8.8" cy="12.55" r="0.52" fill="var(--bg-elev)" opacity="0.7" />
              <circle className="soul-bot-glint" cx="14.5" cy="12.55" r="0.52" fill="var(--bg-elev)" opacity="0.7" />
            </>
          )}
        </g>
      </g>
    </svg>
  );
}
