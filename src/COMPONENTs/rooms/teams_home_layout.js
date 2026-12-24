/* The page furniture Teams' home is laid out with, in the App Store's
   terms: a page column, a large title and shelf headers. In PuPu these are
   the Plugins store's own (toolkit/components/store_layout, store_pill,
   store_detail_header); OpenBridge has no store, so the few pieces the home
   uses live here, unchanged. */

export const storeSecondary = (isDark) => (isDark ? "rgba(235,235,245,0.6)" : "rgba(60,60,67,0.6)");
export const storeBlue = (isDark) => (isDark ? "#0a84ff" : "#007aff");

export const STORE_PAGE_MAX_WIDTH = 1000;

export function StoreLargeTitle({ children, subtitle, isDark, trailing }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 12, marginBottom: 22 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: -0.6, lineHeight: 1.15 }}>{children}</div>
        {subtitle && <div style={{ fontSize: 14, color: `var(--ob-text-muted, ${storeSecondary(isDark)})`, marginTop: 4 }}>{subtitle}</div>}
      </div>
      {trailing}
    </div>
  );
}

/* A shelf's blue text action ("See All", "New Chat Room"); also a large
   title's `trailing`, when the title already names the shelf below it. */
export function StoreTextAction({ label, onAction, isDark, style }) {
  return (
    <button
      type="button"
      onClick={onAction}
      style={{
        border: "none",
        background: "none",
        padding: 0,
        fontSize: 14,
        fontFamily: "inherit",
        color: `var(--ob-accent, ${storeBlue(isDark)})`,
        cursor: "pointer",
        ...style,
      }}
    >
      {label}
    </button>
  );
}

export function StoreShelfHeader({ title, actionLabel, onAction, isDark }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", margin: "34px 0 6px" }}>
      <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: -0.3 }}>{title}</div>
      {actionLabel && onAction && (
        <StoreTextAction label={actionLabel} onAction={onAction} isDark={isDark} style={{ marginLeft: "auto" }} />
      )}
    </div>
  );
}
