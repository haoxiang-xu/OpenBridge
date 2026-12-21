import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import { FloatingTextField } from "../../../BUILTIN_COMPONENTs/input/textfield";
import CommandPalettePanel from "./command_palette_panel";
import InputActionButtons from "./input_action_buttons";
import EmojiPickerPanel, { EmojiPickerToggle } from "../../emoji/emoji_picker";
import { renderFluentEmoji } from "../../emoji/fluent_emoji";
import { useTranslation } from "../../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { captureSendOrigin } from "../send_morph/send_morph_origin";
import { detectMentionTrigger, mentionKey } from "../room_mentions";

/* How long the emptied composer hides its placeholder once the draft has
   left (the morph clears the composer's text row in about this time), and a
   ceiling in case the send never clears the composer at all. */
const PLACEHOLDER_HUSH_MS = 200;
const PLACEHOLDER_HUSH_MAX_MS = 1500;

/**
 * The room composer: a one-line pill that grows with what is typed, with
 * "@" member mentions, a Fluent emoji picker and the send morph. Plain text
 * only: no attachments, models, tools or "/" commands.
 *
 * mentionItems: rows of { name: "@Name", description, renderIcon?,
 * sourceLabel? }. A pick writes `${name} ` in place of the typed "@query".
 */
const ComposerField = ({
  value,
  onChange,
  onSend,
  sendDisabled = false,
  placeholder,
  disclaimer,
  mentionItems = null,
}) => {
  const { t } = useTranslation();
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const inputRef = useRef(null);
  const color = theme?.color || "#222";

  /* Send morph: record where the composer is right before the draft goes to
     onSend, so the message list can morph it into the new bubble. */
  const [placeholderHushed, setPlaceholderHushed] = useState(false);
  const hushTimerRef = useRef(null);
  const sendWithMorphOrigin = useCallback(() => {
    if (!onSend) return;
    const origin = captureSendOrigin({ textarea: inputRef.current, text: value });
    if (origin) {
      clearTimeout(hushTimerRef.current);
      setPlaceholderHushed(true);
      hushTimerRef.current = setTimeout(
        () => setPlaceholderHushed(false),
        PLACEHOLDER_HUSH_MAX_MS,
      );
    }
    onSend();
  }, [onSend, value]);
  useEffect(() => {
    if (!placeholderHushed || value) return undefined;
    const timer = setTimeout(() => setPlaceholderHushed(false), PLACEHOLDER_HUSH_MS);
    return () => clearTimeout(timer);
  }, [placeholderHushed, value]);
  useEffect(() => () => clearTimeout(hushTimerRef.current), []);
  const [focused, setFocused] = useState(false);

  /* ── "@" mention menu ── */
  const [trigger, setTrigger] = useState(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedAt, setDismissedAt] = useState(null);
  const [visibleIds, setVisibleIds] = useState([]);
  const pendingCaretRef = useRef(null);

  const updateTrigger = useCallback((text, field) => {
    const start = field?.selectionStart;
    const end = field?.selectionEnd;
    setTrigger(mentionItems && start === end ? detectMentionTrigger(text, start) : null);
  }, [mentionItems]);

  const handleValueChange = useCallback(
    (nextValue, event) => {
      updateTrigger(nextValue, event?.target);
      setDismissedAt(null);
      onChange?.(nextValue);
    },
    [onChange, updateTrigger],
  );

  const handleSelect = useCallback(({ currentTarget }) => {
    updateTrigger(currentTarget.value, currentTarget);
  }, [updateTrigger]);

  // restore the caret after a pick rewrote the value
  useEffect(() => {
    if (pendingCaretRef.current == null) return;
    const caret = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const el = inputRef.current;
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(caret, caret);
      } catch {
        /* detached or non-text state — ignore */
      }
    }
  }, [value]);

  const renderOverlay = useCallback((text) => renderFluentEmoji(text), []);

  const [emojiOpen, setEmojiOpen] = useState(false);
  /* Mounted from opening until the panel's exit animation ends. */
  const [emojiMounted, setEmojiMounted] = useState(false);
  const closeEmoji = useCallback(() => setEmojiOpen(false), []);
  const emojiExited = useCallback(() => setEmojiMounted(false), []);
  const toggleEmoji = useCallback(() => {
    setEmojiOpen((was) => {
      if (!was) setEmojiMounted(true);
      return !was;
    });
  }, []);
  /* Insert at the caret (the field keeps its selection while the picker
     has focus), then hand the caret back just after the emoji. */
  const insertEmoji = useCallback(
    (glyph) => {
      if (!onChange) return;
      const el = inputRef.current;
      const current = value || "";
      const start = Number.isFinite(el?.selectionStart) ? el.selectionStart : current.length;
      const end = Number.isFinite(el?.selectionEnd) ? el.selectionEnd : start;
      pendingCaretRef.current = start + glyph.length;
      onChange(current.slice(0, start) + glyph + current.slice(end));
    },
    [onChange, value],
  );

  /* Dictated text lands at the caret (or the end), with a space only where
     two Latin words would otherwise run together. */
  const valueRef = useRef(value);
  valueRef.current = value;
  const handleVoiceText = useCallback(
    (text) => {
      if (!onChange || !text) return;
      const current = valueRef.current || "";
      const field = inputRef.current;
      const focused = field && typeof document !== "undefined" && document.activeElement === field;
      const at = focused && Number.isInteger(field.selectionStart) ? field.selectionStart : current.length;
      const before = current.slice(0, at);
      const after = current.slice(at);
      const gap = /[A-Za-z0-9.,!?]$/.test(before) && /^[A-Za-z0-9]/.test(text) ? " " : "";
      onChange(`${before}${gap}${text}${after}`);
      requestAnimationFrame(() => {
        const node = inputRef.current;
        if (!node?.focus) return;
        node.focus();
        const caret = before.length + gap.length + text.length;
        node.setSelectionRange?.(caret, caret);
      });
    },
    [onChange],
  );

  const query = trigger ? mentionKey(trigger.query) : "";
  const items = useMemo(
    () =>
      trigger
        ? (mentionItems || []).filter((item) =>
            [item.name, ...(item.aliases || [])].some((name) => mentionKey(name).includes(query)),
          )
        : [],
    [trigger, mentionItems, query],
  );
  const menuOpen = !!trigger && dismissedAt !== trigger.start && items.length > 0;
  const rowIds = visibleIds.length > 0 ? visibleIds : items.map((item) => item.name);

  const triggerStart = trigger?.start;
  useEffect(() => setActiveIndex(0), [triggerStart, query]);

  // drop a stale trigger once the typed token is gone (e.g. cleared on send)
  useEffect(() => {
    if (!trigger) return;
    const tokenInText = value.slice(trigger.start, trigger.start + trigger.query.length);
    if (tokenInText !== trigger.query) setTrigger(null);
  }, [value, trigger]);

  const handlePick = useCallback(
    (item) => {
      if (!item) return;
      if (onChange && trigger) {
        const inserted = `${item.name} `;
        const nextValue =
          value.slice(0, trigger.start) +
          inserted +
          value.slice(trigger.start + trigger.query.length);
        pendingCaretRef.current = trigger.start + inserted.length;
        onChange(nextValue);
        setDismissedAt(trigger.start);
      }
      setTrigger(null);
      setActiveIndex(0);
    },
    [onChange, trigger, value],
  );

  const handleKeyDown = useCallback(
    (e) => {
      if (e.nativeEvent?.isComposing || e.isComposing) return;
      if (menuOpen) {
        const rowCount = rowIds.length;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIndex((i) => (i + 1) % rowCount);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIndex((i) => (i - 1 + rowCount) % rowCount);
          return;
        }
        if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
          e.preventDefault();
          const id = rowIds[activeIndex < rowCount ? activeIndex : 0];
          handlePick(items.find((candidate) => candidate.name === id));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setDismissedAt(trigger.start);
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (!sendDisabled && onSend) sendWithMorphOrigin();
      }
    },
    [menuOpen, rowIds, activeIndex, items, handlePick, trigger, sendDisabled, onSend, sendWithMorphOrigin],
  );

  /* One line is a pill: half the resting height, from the same textfield
     tokens FloatingTextField sizes itself with. */
  const tf = theme?.textfield || {};
  const composerRadius =
    (Math.round((tf.fontSize || 16) * (tf.lineHeight || 1.5)) + 2 * (tf.padding ?? 12)) / 2;

  return (
    <div
      style={{
        flexShrink: 0,
        padding: "0px 20px 16px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
      }}
    >
      <div style={{ width: "100%", maxWidth: 780, padding: "0 20px", boxSizing: "border-box" }}>
        <div style={{ position: "relative" }}>
          {(emojiOpen || emojiMounted) && (
            <EmojiPickerPanel
              open={emojiOpen}
              onPick={insertEmoji}
              onClose={closeEmoji}
              onExited={emojiExited}
            />
          )}
          <FloatingTextField
            textarea_ref={inputRef}
            aria_label={placeholder}
            value={value}
            min_rows={1}
            max_display_rows={6}
            set_value={handleValueChange}
            placeholder={placeholderHushed ? "" : placeholder}
            overlay_render={renderOverlay}
            on_focus={() => setFocused(true)}
            on_blur={() => {
              setFocused(false);
              setTrigger(null);
            }}
            on_key_down={handleKeyDown}
            on_select={handleSelect}
            content_section={
              menuOpen ? (
                <CommandPalettePanel
                  open={menuOpen}
                  query={trigger?.query || "@"}
                  items={items}
                  activeIndex={activeIndex}
                  onPick={handlePick}
                  onHoverId={(nodeId) => setActiveIndex(Math.max(0, rowIds.indexOf(nodeId)))}
                  onVisibleChange={setVisibleIds}
                  hintLabel="MEMBERS"
                  onOrganize={null}
                  visibleRowCount={visibleIds.length}
                  isDark={isDark}
                />
              ) : null
            }
            force_content_active={value.length > 0 || focused}
            functional_section={
              /* The pill's end is a half circle; the send circle sits on its
                 centre. InputActionButtons pulls itself out by 6px on every
                 side (margin -6); the 6px padding gives the field the
                 button's true size back. */
              <div style={{ display: "flex", alignItems: "center" }}>
                <EmojiPickerToggle
                  open={emojiOpen}
                  onToggle={toggleEmoji}
                  label={t("emoji.button")}
                  color={color}
                  style={{ marginRight: 12 }}
                />
                <div style={{ padding: 6 }}>
                  <InputActionButtons
                    value={value}
                    color={color}
                    isDark={isDark}
                    isStreaming={false}
                    sendDisabled={sendDisabled}
                    onClear={() => onChange && onChange("")}
                    onSend={sendWithMorphOrigin}
                    onVoiceText={onChange ? handleVoiceText : undefined}
                  />
                </div>
              </div>
            }
            style={{
              width: "100%",
              margin: 0,
              borderRadius: composerRadius,
              boxShadow: isDark
                ? "0 8px 32px rgba(0,0,0,0.35), 0 2px 8px rgba(0,0,0,0.18)"
                : "0 8px 32px rgba(0,0,0,0.06), 0 2px 8px rgba(0,0,0,0.04)",
              boxShadowFocus: isDark
                ? "0 14px 44px rgba(0,0,0,0.4), 0 4px 12px rgba(0,0,0,0.2)"
                : "0 14px 44px rgba(0,0,0,0.08), 0 4px 10px rgba(0,0,0,0.05)",
              position: "relative",
              zIndex: 2,
              backgroundColor: isDark
                ? "color-mix(in srgb, var(--ob-surface, rgb(30, 30, 30)) 60%, transparent)"
                : "color-mix(in srgb, var(--ob-surface, rgb(255, 255, 255)) 72%, transparent)",
              backdropFilter: "blur(20px) saturate(130%)",
            }}
          />
        </div>

        {/* The disclaimer's line is always kept, so the composer sits at the
            same height whether or not there is an error to show. */}
        <div
          style={{
            textAlign: "center",
            fontSize: 11,
            fontFamily: theme?.font?.fontFamily || "inherit",
            color,
            opacity: isDark ? 0.3 : 0.4,
            paddingTop: 8,
            userSelect: "none",
            WebkitUserSelect: "none",
          }}
        >
          {disclaimer || " "}
        </div>
      </div>
    </div>
  );
};

export default memo(ComposerField);
