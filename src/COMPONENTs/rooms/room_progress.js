import { memo, useMemo } from "react";
import DOMPurify from "dompurify";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import {
  CONTROL_RADIUS,
  REGION_RADIUS,
  fillStrong,
  statusColor,
} from "../../BUILTIN_COMPONENTs/panel/panel_style";
import { RoomAvatar, RoomTag, useRoomPalette } from "./room_atoms";

/* Agent-defined progress. An agent keeps a tree of nodes (its own and its
   sub-agents'); the room adds them up. What a node looks like is the agent's
   business (`html`, drawn in a frame with no scripts and no network); what
   the room totals is the numbers and states. */

const PILL = 999;
const STALE_MS = 10 * 60 * 1000;
const STATE_TONES = { blocked: "wait", failed: "bad", done: "good" };

const average = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/* The room's arithmetic. A node's ratio is its own count; without one, the
   mean of its children's; without those, whole if done, else unknown. A
   member is the mean of its top nodes, the room the mean of its members, so
   an agent with many sub-agents does not outweigh one with none. */
export const rollUp = (nodes = []) => {
  const byMember = new Map();
  for (const node of nodes) {
    if (!byMember.has(node.member_id)) byMember.set(node.member_id, []);
    byMember.get(node.member_id).push(node);
  }
  const members = [...byMember].map(([memberId, own]) => {
    const keys = new Set(own.map((n) => n.key));
    const childrenOf = new Map();
    const roots = [];
    for (const node of own) {
      /* A child reported before its parent stands at the top until then. */
      if (node.parent_key && keys.has(node.parent_key)) {
        if (!childrenOf.has(node.parent_key)) childrenOf.set(node.parent_key, []);
        childrenOf.get(node.parent_key).push(node);
      } else roots.push(node);
    }
    const rows = [];
    const visit = (node, depth) => {
      const at = rows.length;
      rows.push(null);
      const below = (childrenOf.get(node.key) || []).map((child) => visit(child, depth + 1));
      const ratio =
        node.total > 0
          ? node.done / node.total
          : (average(below.filter((r) => r !== null)) ?? (node.state === "done" ? 1 : null));
      rows[at] = { node, depth, ratio };
      return ratio;
    };
    const ratios = roots.map((root) => visit(root, 0)).filter((r) => r !== null);
    return { memberId, rows, ratio: average(ratios) };
  });
  return { members, ratio: average(members.map((m) => m.ratio).filter((r) => r !== null)) };
};

export const percent = (ratio) => (ratio === null ? null : Math.round(ratio * 100));

/* An agent's markup made safe to draw: nothing that runs, navigates or loads.
   The frame's sandbox and content policy hold even if this misses. */
export const progressDocument = (html, { isDark, font, text, muted, accent, track }) => {
  const body = DOMPurify.sanitize(String(html), {
    FORCE_BODY: true,
    ADD_TAGS: ["style"],
    FORBID_TAGS: ["a", "form", "input", "button", "textarea", "select", "meta", "link", "base"],
  });
  return (
    "<!doctype html><html><head>" +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:\">" +
    `<style>:root{color-scheme:${isDark ? "dark" : "light"};--ob-text:${text};--ob-muted:${muted};` +
    `--ob-accent:${accent};--ob-track:${track}}` +
    `html,body{margin:0;padding:0;overflow:hidden;background:transparent;color:var(--ob-text);` +
    `font:12px/1.4 ${String(font).replace(/[<>{};]/g, "")}}</style></head><body>${body}</body></html>`
  );
};

const Bar = ({ ratio, height = 4, width = "100%" }) => {
  const c = useRoomPalette();
  const reducedMotion = useReducedMotion();
  const value = percent(ratio);
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value ?? undefined}
      style={{ display: "block", width, height, borderRadius: PILL, background: fillStrong(c.isDark), overflow: "hidden" }}
    >
      <span
        style={{
          display: "block",
          width: `${value ?? 0}%`,
          height: "100%",
          borderRadius: PILL,
          background: statusColor(value === 100 ? "good" : "busy", c.isDark),
          transition: reducedMotion ? "none" : "width 320ms cubic-bezier(0.2, 0, 0, 1)",
        }}
      />
    </span>
  );
};

const View = memo(({ node }) => {
  const c = useRoomPalette();
  const srcDoc = useMemo(
    () =>
      progressDocument(node.html, {
        isDark: c.isDark,
        font: c.font,
        text: c.text,
        muted: c.muted,
        accent: statusColor("busy", c.isDark),
        track: fillStrong(c.isDark),
      }),
    [node.html, c.isDark, c.font, c.text, c.muted],
  );
  return (
    <iframe
      data-testid="room-progress-view"
      title={node.title}
      sandbox=""
      srcDoc={srcDoc}
      tabIndex={-1}
      style={{ width: "100%", height: node.height || 80, border: "none", display: "block", pointerEvents: "none" }}
    />
  );
});

const Node = ({ row, onRemove, now }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const { node, depth, ratio } = row;
  const quiet = node.state === "working" && now - node.updated_at > STALE_MS;
  return (
    <div
      data-testid="room-progress-node"
      data-key={node.key}
      style={{ paddingLeft: Math.min(depth, 4) * 14, display: "flex", flexDirection: "column", gap: 3 }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {node.title}
          {node.topic && <span style={{ color: c.muted }}> #{node.topic}</span>}
        </span>
        {node.state !== "working" && (
          <RoomTag tone={STATE_TONES[node.state]}>{t(`rooms.progress.state.${node.state}`)}</RoomTag>
        )}
        {percent(ratio) !== null && (
          <span style={{ color: c.muted, fontVariantNumeric: "tabular-nums" }}>
            {node.total > 0 && node.total !== 100 ? `${node.done} / ${node.total}` : `${percent(ratio)}%`}
          </span>
        )}
        <button
          type="button"
          aria-label={t("rooms.progress.remove", { name: node.title })}
          title={t("rooms.progress.remove", { name: node.title })}
          onClick={() => onRemove(node)}
          style={{ border: "none", background: "transparent", color: c.muted, cursor: "pointer", padding: "0 2px" }}
        >
          ×
        </button>
      </div>
      {percent(ratio) !== null && <Bar ratio={ratio} />}
      {(node.note || quiet) && (
        <span style={{ fontSize: 11, color: c.muted, overflowWrap: "anywhere" }}>
          {[node.note, quiet && t("rooms.progress.quiet", { minutes: Math.floor((now - node.updated_at) / 60000) })]
            .filter(Boolean)
            .join(" · ")}
        </span>
      )}
      {node.html ? <View node={node} /> : null}
    </div>
  );
};

/* The room's summary: the whole, then each agent's tree. */
export const ProgressPanel = ({
  nodes = [],
  settings,
  membersById = {},
  onRemove,
  onToggleViews,
  onClose,
  style,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const summary = useMemo(() => rollUp(nodes), [nodes]);
  const now = Date.now();
  return (
    <div
      role="dialog"
      aria-label={t("rooms.progress.title")}
      data-testid="room-progress-panel"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      style={{
        display: "flex",
        flexDirection: "column",
        width: 380,
        maxWidth: "calc(100% - 24px)",
        maxHeight: "70%",
        borderRadius: REGION_RADIUS,
        background: c.card,
        border: `1px solid ${c.border}`,
        boxShadow: c.shadow,
        color: c.text,
        fontFamily: c.font,
        ...style,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px 8px" }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{t("rooms.progress.title")}</span>
        <span style={{ flex: 1 }}>{summary.ratio !== null && <Bar ratio={summary.ratio} height={6} />}</span>
        {summary.ratio !== null && (
          <span style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>{percent(summary.ratio)}%</span>
        )}
        <button
          type="button"
          autoFocus
          aria-label={t("rooms.progress.close")}
          onClick={onClose}
          style={{ border: "none", background: "transparent", color: c.muted, cursor: "pointer", fontSize: 15 }}
        >
          ×
        </button>
      </div>
      <div className="scrollable" style={{ overflowY: "auto", padding: "0 12px 8px", minHeight: 0 }}>
        {!summary.members.length && (
          <div style={{ fontSize: 12, color: c.muted, padding: "8px 0 12px", lineHeight: 1.6 }}>
            {t("rooms.progress.empty")}
          </div>
        )}
        {summary.members.map(({ memberId, rows, ratio }) => {
          const member = membersById[memberId] || { member_id: memberId, display_name: "" };
          return (
            <section key={memberId} style={{ borderTop: `1px solid ${c.hairline}`, padding: "8px 0" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, fontSize: 12 }}>
                <RoomAvatar member={member} size={18} dot={false} />
                <span style={{ flex: 1, fontWeight: 500 }}>{member.display_name}</span>
                {ratio !== null && (
                  <span style={{ color: c.muted, fontVariantNumeric: "tabular-nums" }}>{percent(ratio)}%</span>
                )}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {rows.map((row) => (
                  <Node key={row.node.key} row={row} now={now} onRemove={onRemove} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 12px",
          borderTop: `1px solid ${c.hairline}`,
          fontSize: 12,
          color: c.muted,
          borderRadius: CONTROL_RADIUS,
        }}
      >
        <input
          type="checkbox"
          checked={settings?.custom_views !== false}
          onChange={(e) => onToggleViews(e.target.checked)}
        />
        {t("rooms.progress.custom_views")}
      </label>
    </div>
  );
};
