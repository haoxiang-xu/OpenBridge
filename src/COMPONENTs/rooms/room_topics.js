import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { CONTROL_RADIUS, REGION_RADIUS, statusColor } from "../../BUILTIN_COMPONENTs/panel/panel_style";
import { useRoomPalette } from "./room_atoms";
import { percent, rollUp } from "./room_progress";

/* Topics: the subjects a room carries, as tags on its messages. A tag is a
   way of looking at the one timeline, not a room of its own: picking a topic
   shows its messages, and each topic keeps one line saying where it stands. */

const PILL = 999;
/* An open topic nobody has touched for this long is folded away. */
export const QUIET_MS = 7 * 24 * 60 * 60 * 1000;

/* The roots of the threads that hold a reply on the topic. */
export const taggedThreadRoots = (events = [], tags = {}, topicId) => {
  const roots = new Set();
  for (const event of events) {
    const root = event?.payload?.thread_root;
    if (event?.type === "message.posted" && Number.isInteger(root) && tags[event.seq]?.includes(topicId)) {
      roots.add(root);
    }
  }
  return roots;
};

/* The timeline of one topic: its messages, the threads that touch it and
   what is still being sent. A row whose neighbour was taken out names its
   sender again. */
export const filterByTopic = (items, { topicId, tags = {}, threadRoots = new Set() }) => {
  const kept = [];
  let previousKept = false;
  for (const item of items) {
    const keep =
      item.type === "message" &&
      (item.seq == null || Boolean(tags[item.seq]?.includes(topicId)) || threadRoots.has(item.seq));
    if (keep) kept.push(!previousKept && item.grouped ? { ...item, grouped: false } : item);
    previousKept = keep;
  }
  return kept;
};

/* { [seq]: [{ id, name }] } for the chips under messages. */
export const chipsBySeq = (topics = [], tags = {}) => {
  const names = new Map(topics.map((topic) => [topic.topic_id, topic.name]));
  const out = {};
  for (const [seq, ids] of Object.entries(tags)) {
    const chips = ids.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id) }));
    if (chips.length) out[seq] = chips;
  }
  return out;
};

/* The progress nodes about a topic: those that name it, and what hangs under
   them without naming another. */
export const topicNodes = (nodes = [], topicId) => {
  const byKey = new Map(nodes.map((node) => [`${node.member_id}/${node.key}`, node]));
  return nodes.filter((node) => {
    const seen = new Set();
    for (let at = node; at && !seen.has(at.key); at = byKey.get(`${at.member_id}/${at.parent_key}`)) {
      if (at.topic_id) return at.topic_id === topicId;
      seen.add(at.key);
    }
    return false;
  });
};

/* Pinned first, then by latest activity; the quiet and the closed apart. */
export const groupTopics = (topics = [], now = Date.now()) => {
  const order = (a, b) => Number(b.pinned) - Number(a.pinned) || b.last_activity_at - a.last_activity_at;
  const sorted = [...topics].sort(order);
  const isQuiet = (topic) => !topic.pinned && now - topic.last_activity_at > QUIET_MS;
  return {
    active: sorted.filter((topic) => topic.status === "open" && !isQuiet(topic)),
    quiet: sorted.filter((topic) => topic.status === "open" && isQuiet(topic)),
    closed: sorted.filter((topic) => topic.status === "closed"),
  };
};

const useStyles = () => {
  const c = useRoomPalette();
  const button = {
    border: `1px solid ${c.border}`,
    background: c.bubble,
    color: c.text,
    borderRadius: CONTROL_RADIUS,
    fontFamily: c.font,
    fontSize: 12,
    padding: "4px 9px",
    cursor: "pointer",
  };
  return {
    c,
    button,
    plain: {
      border: "none",
      background: "transparent",
      padding: 0,
      color: c.muted,
      fontFamily: c.font,
      fontSize: 12,
      cursor: "pointer",
    },
    field: { ...button, cursor: "text", width: "100%", boxSizing: "border-box" },
    card: {
      borderRadius: REGION_RADIUS,
      background: c.card,
      border: `1px solid ${c.border}`,
      boxShadow: c.shadow,
      color: c.text,
      fontFamily: c.font,
    },
  };
};

/* The tags under a message; pressing one shows that topic. */
export const TopicChips = ({ topics, onOpen, align = "start" }) => {
  const c = useRoomPalette();
  if (!topics?.length) return null;
  return (
    <div
      data-testid="room-topic-chips"
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 4,
        marginTop: 4,
        justifyContent: align === "end" ? "flex-end" : "flex-start",
      }}
    >
      {topics.map((topic) => (
        <button
          key={topic.id}
          type="button"
          onClick={() => onOpen?.(topic.id)}
          style={{
            border: "none",
            borderRadius: PILL,
            padding: "1px 8px",
            background: c.bubble,
            color: c.muted,
            fontFamily: c.font,
            fontSize: 11,
            cursor: "pointer",
          }}
        >
          #{topic.name}
        </button>
      ))}
    </div>
  );
};

/* Which topics one message carries, beside the button that asked. */
export const TopicPicker = ({ anchor, topics = [], tagged = [], onToggle, onClose }) => {
  const { c, field, card } = useStyles();
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const ref = useRef(null);
  useEffect(() => {
    const onDown = (event) => {
      if (!ref.current?.contains(event.target)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose]);
  const shown = topics.filter((topic) => topic.status === "open" || tagged.includes(topic.topic_id));
  const toggle = async (topic, on) => {
    setError("");
    try {
      await onToggle(topic, on);
      return true;
    } catch (err) {
      setError(err?.message || t("rooms.topics.failed"));
      return false;
    }
  };
  const width = 220;
  const rect = anchor.rect;
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, anchor.align === "right" ? rect.right - width : rect.left));
  const below = rect.bottom + 260 < window.innerHeight;
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={t("rooms.topics.tag")}
      data-testid="room-topic-picker"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      style={{
        ...card,
        position: "fixed",
        left,
        ...(below ? { top: rect.bottom + 4 } : { bottom: window.innerHeight - rect.top + 4 }),
        width,
        maxHeight: 250,
        overflowY: "auto",
        boxSizing: "border-box",
        padding: 8,
        display: "flex",
        flexDirection: "column",
        gap: 4,
        fontSize: 12,
        zIndex: Z.APP_CHROME + 1,
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (name.trim() && (await toggle(name.trim(), true))) setName("");
        }}
      >
        <input
          autoFocus
          aria-label={t("rooms.topics.new_placeholder")}
          placeholder={t("rooms.topics.new_placeholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={field}
        />
      </form>
      {error && <div role="alert" style={{ color: statusColor("bad", c.isDark) }}>{error}</div>}
      {shown.map((topic) => (
        <label key={topic.topic_id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "2px 0" }}>
          <input
            type="checkbox"
            checked={tagged.includes(topic.topic_id)}
            onChange={(e) => toggle(topic.name, e.target.checked)}
          />
          <span style={{ overflowWrap: "anywhere" }}>#{topic.name}</span>
        </label>
      ))}
    </div>,
    document.body,
  );
};

/* Over the timeline while it shows one topic: which, where it stands, and
   the way back. */
export const TopicBar = ({ topic, onClear, style }) => {
  const { c, button, card } = useStyles();
  const { t } = useTranslation();
  return (
    <div
      data-testid="room-topic-bar"
      style={{
        ...card,
        borderRadius: PILL,
        display: "flex",
        alignItems: "center",
        gap: 10,
        maxWidth: "min(640px, calc(100% - 32px))",
        padding: "5px 6px 5px 14px",
        fontSize: 12,
        ...style,
      }}
    >
      <strong style={{ whiteSpace: "nowrap" }}>#{topic.name}</strong>
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: c.muted }}>
        {topic.summary || t("rooms.topics.no_summary")}
      </span>
      <button type="button" onClick={onClear} style={{ ...button, borderRadius: PILL, whiteSpace: "nowrap" }}>
        {t("rooms.topics.show_all")}
      </button>
    </div>
  );
};

/* The owner's changes to one topic, under its row. */
const TopicEditor = ({ topic, others, onUpdate, onDone }) => {
  const { c, button, field } = useStyles();
  const { t } = useTranslation();
  const [summary, setSummary] = useState(topic.summary || "");
  const [name, setName] = useState(topic.name);
  const [into, setInto] = useState("");
  const [error, setError] = useState("");
  const run = async (change) => {
    setError("");
    try {
      await onUpdate({ name: topic.name, ...change });
      onDone();
    } catch (err) {
      setError(err?.message || t("rooms.topics.failed"));
    }
  };
  return (
    <form
      data-testid="room-topic-editor"
      onSubmit={(e) => {
        e.preventDefault();
        run({
          summary: summary.trim(),
          ...(name.trim() && name.trim() !== topic.name ? { rename: name.trim() } : {}),
        });
      }}
      style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}
    >
      <input
        autoFocus
        maxLength={200}
        aria-label={t("rooms.topics.summary_field")}
        placeholder={t("rooms.topics.summary_field")}
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
        style={field}
      />
      <input
        maxLength={33}
        aria-label={t("rooms.topics.name_field")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        style={field}
      />
      {others.length > 0 && (
        <div style={{ display: "flex", gap: 6 }}>
          <select aria-label={t("rooms.topics.merge_into")} value={into} onChange={(e) => setInto(e.target.value)} style={field}>
            <option value="">{t("rooms.topics.merge_into")}</option>
            {others.map((other) => (
              <option key={other.topic_id} value={other.name}>
                #{other.name}
              </option>
            ))}
          </select>
          <button type="button" disabled={!into} onClick={() => run({ merge_into: into })} style={button}>
            {t("rooms.topics.merge")}
          </button>
        </div>
      )}
      {error && <div role="alert" style={{ color: statusColor("bad", c.isDark) }}>{error}</div>}
      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button type="button" onClick={() => run({ pinned: !topic.pinned })} style={button}>
          {t(topic.pinned ? "rooms.topics.unpin" : "rooms.topics.pin")}
        </button>
        <button type="button" onClick={() => run({ status: topic.status === "open" ? "closed" : "open" })} style={button}>
          {t(topic.status === "open" ? "rooms.topics.close_topic" : "rooms.topics.reopen")}
        </button>
        <button type="submit" style={{ ...button, background: c.accent, borderColor: c.accent, color: "#fff" }}>
          {t("rooms.topics.save")}
        </button>
      </div>
    </form>
  );
};

/* The room's topics: what each is, where it stands and how far along. */
export const TopicPanel = ({ topics = [], nodes = [], meetings = [], activeId = null, onFilter, onUpdate, onClose, style }) => {
  const { c, plain, field, card } = useStyles();
  const { t, locale } = useTranslation();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [shown, setShown] = useState({ quiet: false, closed: false });
  const groups = useMemo(() => groupTopics(topics), [topics]);

  const create = async (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    setError("");
    try {
      await onUpdate({ name: name.trim() });
      setName("");
    } catch (err) {
      setError(err?.message || t("rooms.topics.failed"));
    }
  };

  const row = (topic) => {
    const ratio = rollUp(topicNodes(nodes, topic.topic_id)).ratio;
    const next = meetings
      .filter((m) => m.topic_id === topic.topic_id && (m.status === "scheduled" || m.status === "live"))
      .sort((a, b) => a.starts_at - b.starts_at)[0];
    const facts = [
      t("rooms.topics.messages", { count: topic.message_count }),
      percent(ratio) === null ? null : `${percent(ratio)}%`,
      next
        ? t("rooms.topics.next_meeting", {
            time: new Date(next.starts_at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }),
          })
        : null,
      topic.pinned ? t("rooms.topics.pinned") : null,
    ].filter(Boolean);
    return (
      <div key={topic.topic_id} data-testid="room-topic-row" style={{ borderTop: `1px solid ${c.hairline}`, padding: "8px 0" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <button
            type="button"
            aria-pressed={activeId === topic.topic_id}
            onClick={() => onFilter(topic.topic_id)}
            style={{
              ...plain,
              flex: 1,
              minWidth: 0,
              textAlign: "left",
              color: activeId === topic.topic_id ? c.accent : c.text,
              fontSize: 13,
              fontWeight: 600,
              overflowWrap: "anywhere",
            }}
          >
            #{topic.name}
          </button>
          <button
            type="button"
            aria-label={t("rooms.topics.edit", { name: topic.name })}
            aria-expanded={editing === topic.topic_id}
            onClick={() => setEditing((prev) => (prev === topic.topic_id ? null : topic.topic_id))}
            style={plain}
          >
            ⋯
          </button>
        </div>
        <div style={{ fontSize: 12, marginTop: 2, overflowWrap: "anywhere", color: topic.summary ? c.text : c.muted }}>
          {topic.summary || t("rooms.topics.no_summary")}
        </div>
        <div style={{ fontSize: 11, color: c.muted, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>
          {facts.join(" · ")}
        </div>
        {editing === topic.topic_id && (
          <TopicEditor
            topic={topic}
            others={topics.filter((other) => other.topic_id !== topic.topic_id)}
            onUpdate={onUpdate}
            onDone={() => setEditing(null)}
          />
        )}
      </div>
    );
  };

  const folded = (key) =>
    groups[key].length > 0 && (
      <>
        <button
          type="button"
          aria-expanded={shown[key]}
          onClick={() => setShown((prev) => ({ ...prev, [key]: !prev[key] }))}
          style={{ ...plain, textAlign: "left", padding: "8px 0", borderTop: `1px solid ${c.hairline}` }}
        >
          {shown[key] ? "▾" : "▸"} {t(`rooms.topics.${key}`, { count: groups[key].length })}
        </button>
        {shown[key] && groups[key].map(row)}
      </>
    );

  return (
    <div
      role="dialog"
      aria-label={t("rooms.topics.title")}
      data-testid="room-topic-panel"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
      style={{
        ...card,
        display: "flex",
        flexDirection: "column",
        width: 340,
        maxWidth: "calc(100% - 24px)",
        maxHeight: "70%",
        ...style,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", padding: "10px 12px 6px" }}>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{t("rooms.topics.title")}</span>
        <button type="button" aria-label={t("rooms.topics.close")} onClick={onClose} style={{ ...plain, fontSize: 15 }}>
          ×
        </button>
      </div>
      <form onSubmit={create} style={{ padding: "0 12px 8px" }}>
        <input
          autoFocus
          aria-label={t("rooms.topics.new_placeholder")}
          placeholder={t("rooms.topics.new_placeholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={field}
        />
        {error && <div role="alert" style={{ marginTop: 4, fontSize: 12, color: statusColor("bad", c.isDark) }}>{error}</div>}
      </form>
      <div className="scrollable" style={{ overflowY: "auto", padding: "0 12px 8px", minHeight: 0, display: "flex", flexDirection: "column" }}>
        {!topics.length && (
          <div style={{ fontSize: 12, color: c.muted, padding: "4px 0 10px", lineHeight: 1.6 }}>{t("rooms.topics.empty")}</div>
        )}
        {groups.active.map(row)}
        {folded("quiet")}
        {folded("closed")}
      </div>
    </div>
  );
};
