import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { CONTROL_RADIUS, REGION_RADIUS, statusColor } from "../../BUILTIN_COMPONENTs/panel/panel_style";
import { RoomAvatar, useRoomPalette } from "./room_atoms";

/* The room's meetings as a week, the way a work calendar draws them: days
   across, hours down, a block per meeting. An empty slot starts a new one;
   a block opens its details. The talk itself stays in the room, in the
   meeting's thread. */

const HOUR_PX = 44;
const GUTTER = 52;
const MINUTE_MS = 60 * 1000;
const DURATIONS = [5, 15, 30, 45, 60];
const REPEATS = [0, 30, 60, 120, 240, 1440];
/* Repeats closer than this show only their next time: a block every few
   minutes would bury the week. */
const PROJECT_FROM_MINUTES = 60;

export const startOfWeek = (ms) => {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return day.getTime();
};

const addDays = (ms, days) => {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime();
};

/* The week's blocks per day, with the later times of repeating meetings
   drawn as previews, and overlapping ones side by side. */
export const weekBlocks = (meetings = [], weekStart) => {
  const weekEnd = addDays(weekStart, 7);
  const all = [];
  for (const meeting of meetings) {
    all.push({ meeting, at: meeting.starts_at, preview: false });
    const step = meeting.repeat_minutes;
    if (meeting.status !== "scheduled" || !step || step < PROJECT_FROM_MINUTES) continue;
    let at = meeting.starts_at + step * MINUTE_MS;
    if (at < weekStart) at += Math.ceil((weekStart - at) / (step * MINUTE_MS)) * step * MINUTE_MS;
    for (; at < weekEnd; at += step * MINUTE_MS) all.push({ meeting, at, preview: true });
  }
  return Array.from({ length: 7 }, (_, index) => {
    const from = addDays(weekStart, index);
    const to = addDays(weekStart, index + 1);
    const day = all.filter((b) => b.at >= from && b.at < to).sort((a, b) => a.at - b.at);
    /* A block is at least 20 minutes tall, so it overlaps as drawn. */
    const endOf = (b) => b.at + Math.max(20, b.meeting.duration_minutes) * MINUTE_MS;
    let group = [];
    let groupEnd = 0;
    let lanes = [];
    const close = () => {
      for (const block of group) block.lanes = lanes.length;
      group = [];
      lanes = [];
    };
    for (const block of day) {
      if (block.at >= groupEnd) close();
      let lane = lanes.findIndex((end) => end <= block.at);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = endOf(block);
      block.lane = lane;
      group.push(block);
      groupEnd = Math.max(groupEnd, endOf(block));
    }
    close();
    return { start: from, blocks: day };
  });
};

const toLocalInput = (ms) => {
  const date = new Date(ms - new Date(ms).getTimezoneOffset() * MINUTE_MS);
  return date.toISOString().slice(0, 16);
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
    padding: "5px 10px",
    cursor: "pointer",
  };
  return {
    c,
    button,
    primary: { ...button, background: c.accent, borderColor: c.accent, color: "#fff" },
    field: { ...button, cursor: "text", width: "100%", boxSizing: "border-box", colorScheme: c.isDark ? "dark" : "light" },
    sheet: {
      position: "absolute",
      top: 56,
      right: 16,
      width: 320,
      maxHeight: "calc(100% - 72px)",
      overflowY: "auto",
      boxSizing: "border-box",
      padding: 14,
      display: "flex",
      flexDirection: "column",
      gap: 10,
      borderRadius: REGION_RADIUS,
      background: c.card,
      border: `1px solid ${c.border}`,
      boxShadow: c.shadow,
      fontSize: 12,
      zIndex: 2,
    },
  };
};

const MeetingForm = ({ at, agents, topics, onCreate, onCancel }) => {
  const { c, button, primary, field, sheet } = useStyles();
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [agenda, setAgenda] = useState("");
  const [when, setWhen] = useState(() => toLocalInput(at));
  const [duration, setDuration] = useState(15);
  const [repeat, setRepeat] = useState(0);
  const [topic, setTopic] = useState("");
  const [excluded, setExcluded] = useState(() => new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const chosen = agents.filter((m) => !excluded.has(m.member_id));

  const submit = async (event) => {
    event.preventDefault();
    const startsAt = new Date(when).getTime();
    setBusy(true);
    setError("");
    try {
      await onCreate({
        title: title.trim(),
        ...(agenda.trim() ? { agenda: agenda.trim() } : {}),
        ...(Number.isFinite(startsAt) && startsAt > Date.now() ? { starts_at: startsAt } : {}),
        duration_minutes: duration,
        ...(repeat ? { repeat_minutes: repeat } : {}),
        ...(topic ? { topic } : {}),
        /* Everyone picked means "the agents of the room", so one added
           later attends the next occurrence too. */
        ...(excluded.size ? { attendees: chosen.map((m) => m.member_id) } : {}),
      });
    } catch (err) {
      setError(err?.message || t("rooms.meeting.failed"));
      setBusy(false);
    }
  };

  return (
    <form data-testid="room-meeting-form" onSubmit={submit} style={sheet}>
      <strong style={{ fontSize: 13 }}>{t("rooms.meeting.new")}</strong>
      <input
        autoFocus
        required
        maxLength={120}
        aria-label={t("rooms.meeting.title_field")}
        placeholder={t("rooms.meeting.title_field")}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        style={field}
      />
      <textarea
        maxLength={2000}
        rows={3}
        aria-label={t("rooms.meeting.agenda")}
        placeholder={t("rooms.meeting.agenda")}
        value={agenda}
        onChange={(e) => setAgenda(e.target.value)}
        style={{ ...field, resize: "vertical" }}
      />
      <label>
        {t("rooms.meeting.when")}
        <input type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} style={field} />
      </label>
      <label>
        {t("rooms.meeting.duration")}
        <select value={duration} onChange={(e) => setDuration(Number(e.target.value))} style={field}>
          {DURATIONS.map((minutes) => (
            <option key={minutes} value={minutes}>
              {t("rooms.meeting.minutes", { count: minutes })}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("rooms.meeting.repeat")}
        <select value={repeat} onChange={(e) => setRepeat(Number(e.target.value))} style={field}>
          {REPEATS.map((minutes) => (
            <option key={minutes} value={minutes}>
              {minutes ? t("rooms.meeting.every_minutes", { count: minutes }) : t("rooms.meeting.once")}
            </option>
          ))}
        </select>
      </label>
      {topics.length > 0 && (
        <label>
          {t("rooms.meeting.topic")}
          <select value={topic} onChange={(e) => setTopic(e.target.value)} style={field}>
            <option value="">{t("rooms.meeting.no_topic")}</option>
            {topics.map((each) => (
              <option key={each.topic_id} value={each.name}>
                #{each.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <fieldset style={{ border: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <legend style={{ padding: 0, marginBottom: 4 }}>{t("rooms.meeting.attendees")}</legend>
        {agents.map((member) => (
          <label key={member.member_id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              checked={!excluded.has(member.member_id)}
              onChange={() =>
                setExcluded((prev) => {
                  const next = new Set(prev);
                  if (!next.delete(member.member_id)) next.add(member.member_id);
                  return next;
                })
              }
            />
            <RoomAvatar member={member} size={16} dot={false} />
            {member.display_name}
          </label>
        ))}
      </fieldset>
      {error && <div role="alert" style={{ color: statusColor("bad", c.isDark) }}>{error}</div>}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button type="button" onClick={onCancel} style={button}>
          {t("rooms.meeting.close")}
        </button>
        <button type="submit" disabled={busy || !title.trim() || !chosen.length} style={primary}>
          {t("rooms.meeting.schedule")}
        </button>
      </div>
    </form>
  );
};

const MeetingDetail = ({ meeting, membersById, onCancelMeeting, onOpenThread, onClose }) => {
  const { c, button, sheet } = useStyles();
  const { t, locale } = useTranslation();
  const name = (id) => membersById[id]?.display_name || t("rooms.unknown_member");
  const open = meeting.status === "scheduled" || meeting.status === "live";
  return (
    <div data-testid="room-meeting-detail" style={sheet}>
      <strong style={{ fontSize: 13, overflowWrap: "anywhere" }}>{meeting.title}</strong>
      <span style={{ color: c.muted }}>
        {new Date(meeting.starts_at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
        {" · "}
        {t("rooms.meeting.minutes", { count: meeting.duration_minutes })}
        {meeting.repeat_minutes ? ` · ${t("rooms.meeting.every_minutes", { count: meeting.repeat_minutes })}` : ""}
      </span>
      <span>{t(`rooms.meeting.status.${meeting.status}`)}</span>
      {meeting.topic && <span style={{ color: c.muted }}>#{meeting.topic}</span>}
      {meeting.agenda && <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{meeting.agenda}</div>}
      <span style={{ color: c.muted }}>{t("rooms.meeting.organizer", { name: name(meeting.organizer_member_id) })}</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {meeting.attendees.map((id) => (
          <span key={id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <RoomAvatar member={membersById[id] || { member_id: id }} size={16} dot={false} />
            <span style={{ flex: 1 }}>{name(id)}</span>
            {meeting.checked_in.includes(id) && (
              <span style={{ color: statusColor("good", c.isDark) }}>{t("rooms.meeting.checked_in")}</span>
            )}
          </span>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button type="button" onClick={onClose} style={button}>
          {t("rooms.meeting.close")}
        </button>
        {open && (
          <button type="button" onClick={() => onCancelMeeting(meeting.meeting_id)} style={button}>
            {meeting.status === "live" ? t("rooms.meeting.end") : t("rooms.meeting.cancel")}
          </button>
        )}
        {meeting.root_seq != null && (
          <button type="button" onClick={() => onOpenThread(meeting.root_seq)} style={button}>
            {t("rooms.meeting.open_thread")}
          </button>
        )}
      </div>
    </div>
  );
};

const RoomCalendar = ({
  meetings = [],
  settings,
  members = [],
  topics = [],
  onCreate,
  onCancelMeeting,
  onOpenThread,
  onToggleAgentMeetings,
  onClose,
  topInset = 0,
}) => {
  const { c, button, primary } = useStyles();
  const { t, locale } = useTranslation();
  const [weekStart, setWeekStart] = useState(() => startOfWeek(Date.now()));
  const [sheet, setSheet] = useState(null);
  const [error, setError] = useState("");
  const gridRef = useRef(null);
  const membersById = useMemo(() => Object.fromEntries(members.map((m) => [m.member_id, m])), [members]);
  const agents = members.filter((m) => m.kind === "agent" && m.status === "active");
  const days = useMemo(() => weekBlocks(meetings, weekStart), [meetings, weekStart]);
  const selected = sheet?.meetingId ? meetings.find((m) => m.meeting_id === sheet.meetingId) : null;
  const now = Date.now();

  /* Opens an hour above the present, not at midnight. */
  useEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = Math.max(0, new Date().getHours() - 1) * HOUR_PX;
  }, []);

  const run = async (action) => {
    setError("");
    try {
      await action();
      return true;
    } catch (err) {
      setError(err?.message || t("rooms.meeting.failed"));
      return false;
    }
  };
  const create = async (meeting) => {
    await onCreate(meeting);
    setSheet(null);
  };

  return (
    <div
      role="dialog"
      aria-label={t("rooms.meeting.calendar")}
      data-testid="room-calendar"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        if (sheet) setSheet(null);
        else onClose();
      }}
      style={{
        position: "absolute",
        inset: 0,
        paddingTop: topInset,
        display: "flex",
        flexDirection: "column",
        background: `var(--ob-background, ${c.isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"})`,
        color: c.text,
        fontFamily: c.font,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, padding: "8px 16px" }}>
        <strong style={{ fontSize: 15 }}>{t("rooms.meeting.calendar")}</strong>
        <button type="button" aria-label={t("rooms.meeting.previous_week")} onClick={() => setWeekStart((w) => addDays(w, -7))} style={button}>
          ‹
        </button>
        <button type="button" onClick={() => setWeekStart(startOfWeek(Date.now()))} style={button}>
          {t("rooms.meeting.today")}
        </button>
        <button type="button" aria-label={t("rooms.meeting.next_week")} onClick={() => setWeekStart((w) => addDays(w, 7))} style={button}>
          ›
        </button>
        <span style={{ fontSize: 13, color: c.muted }}>
          {new Date(weekStart).toLocaleDateString(locale, { month: "short", day: "numeric" })}
          {" – "}
          {new Date(addDays(weekStart, 6)).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" })}
        </span>
        <span style={{ flex: 1 }} />
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: c.muted }}>
          <input
            type="checkbox"
            checked={settings?.agent_meetings !== false}
            onChange={(e) => run(() => onToggleAgentMeetings(e.target.checked))}
          />
          {t("rooms.meeting.agents_may_schedule")}
        </label>
        <button
          type="button"
          disabled={!agents.length}
          onClick={() => run(() => onCreate({ title: t("rooms.meeting.sync_title") }))}
          style={button}
        >
          {t("rooms.meeting.sync_now")}
        </button>
        <button type="button" disabled={!agents.length} onClick={() => setSheet({ at: Date.now() + 15 * MINUTE_MS })} style={primary}>
          {t("rooms.meeting.new")}
        </button>
        <button type="button" autoFocus aria-label={t("rooms.meeting.close")} onClick={onClose} style={button}>
          ×
        </button>
      </div>
      {error && (
        <div role="alert" style={{ padding: "0 16px 6px", fontSize: 12, color: statusColor("bad", c.isDark) }}>
          {error}
        </div>
      )}
      <div ref={gridRef} className="scrollable" style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        <div style={{ minWidth: 640 }}>
          <div
            style={{
              display: "flex",
              position: "sticky",
              top: 0,
              zIndex: 1,
              background: `var(--ob-background, ${c.isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"})`,
              borderBottom: `1px solid ${c.hairline}`,
            }}
          >
            <span style={{ width: GUTTER, flexShrink: 0 }} />
            {days.map((day) => {
              const today = startOfDayEquals(day.start, now);
              return (
                <span key={day.start} style={{ flex: 1, padding: "4px 6px", fontSize: 12, color: today ? c.accent : c.muted, fontWeight: today ? 600 : 400 }}>
                  {new Date(day.start).toLocaleDateString(locale, { weekday: "short", day: "numeric" })}
                </span>
              );
            })}
          </div>
          <div style={{ display: "flex", height: HOUR_PX * 24 }}>
            <div style={{ width: GUTTER, flexShrink: 0 }}>
              {Array.from({ length: 24 }, (_, hour) => (
                <div key={hour} style={{ height: HOUR_PX, fontSize: 10, color: c.muted, textAlign: "right", paddingRight: 6, boxSizing: "border-box" }}>
                  {`${String(hour).padStart(2, "0")}:00`}
                </div>
              ))}
            </div>
            {days.map((day) => (
              <div
                key={day.start}
                data-testid="room-calendar-day"
                onClick={(e) => {
                  if (e.target !== e.currentTarget || !agents.length) return;
                  const minutes = Math.floor(((e.clientY - e.currentTarget.getBoundingClientRect().top) / HOUR_PX) * 2) * 30;
                  setSheet({ at: day.start + minutes * MINUTE_MS });
                }}
                style={{
                  flex: 1,
                  position: "relative",
                  borderLeft: `1px solid ${c.hairline}`,
                  backgroundImage: `repeating-linear-gradient(to bottom, ${c.hairline} 0 1px, transparent 1px ${HOUR_PX}px)`,
                }}
              >
                {startOfDayEquals(day.start, now) && (
                  <span
                    aria-hidden="true"
                    style={{ position: "absolute", left: 0, right: 0, top: ((now - day.start) / 3600000) * HOUR_PX, height: 2, background: statusColor("bad", c.isDark), pointerEvents: "none" }}
                  />
                )}
                {day.blocks.map(({ meeting, at, preview, lane, lanes }) => {
                  const live = meeting.status === "live";
                  const dropped = meeting.status === "cancelled" || meeting.status === "missed";
                  return (
                    <button
                      key={`${meeting.meeting_id}-${at}`}
                      type="button"
                      data-testid="room-calendar-meeting"
                      data-status={meeting.status}
                      onClick={() => setSheet({ meetingId: meeting.meeting_id })}
                      style={{
                        position: "absolute",
                        top: ((at - day.start) / 3600000) * HOUR_PX,
                        height: (Math.max(20, meeting.duration_minutes) / 60) * HOUR_PX,
                        left: `${(lane / lanes) * 100}%`,
                        width: `calc(${100 / lanes}% - 3px)`,
                        boxSizing: "border-box",
                        overflow: "hidden",
                        textAlign: "left",
                        padding: "0 5px",
                        border: "none",
                        borderLeft: `3px solid ${live ? statusColor("busy", c.isDark) : c.accent}`,
                        borderRadius: 4,
                        background: c.mention,
                        color: c.text,
                        fontFamily: c.font,
                        fontSize: 11,
                        lineHeight: "14px",
                        opacity: preview || dropped || meeting.status === "ended" ? 0.55 : 1,
                        textDecoration: dropped ? "line-through" : "none",
                        cursor: "pointer",
                      }}
                    >
                      {meeting.repeat_minutes ? "↻ " : ""}
                      {meeting.title}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      {sheet?.at != null && (
        <MeetingForm key={sheet.at} at={sheet.at} agents={agents}
          topics={topics.filter((each) => each.status === "open")} onCreate={create} onCancel={() => setSheet(null)} />
      )}
      {selected && (
        <MeetingDetail
          meeting={selected}
          membersById={membersById}
          onCancelMeeting={(id) => run(() => onCancelMeeting(id))}
          onOpenThread={onOpenThread}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
};

const startOfDayEquals = (dayStart, ms) => ms >= dayStart && ms < addDays(dayStart, 1);

export default RoomCalendar;
