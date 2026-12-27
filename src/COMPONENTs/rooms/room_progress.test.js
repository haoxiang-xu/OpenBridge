import { fireEvent, render, screen } from "@testing-library/react";
import { ProgressPanel, progressDocument, rollUp } from "./room_progress";

const node = (member_id, key, extra = {}) => ({
  member_id,
  key,
  parent_key: null,
  title: key,
  state: "working",
  done: null,
  total: null,
  note: null,
  updated_at: Date.now(),
  ...extra,
});

describe("the room's progress arithmetic", () => {
  test("a node without a count takes its children's mean; members weigh the same", () => {
    const summary = rollUp([
      node("a", "kid1", { parent_key: "main", done: 1, total: 2 }),
      node("a", "main"),
      node("a", "kid2", { parent_key: "main", state: "done" }),
      node("b", "solo", { done: 1, total: 4 }),
      node("b", "no-number"),
    ]);
    const [a, b] = summary.members;
    expect(a.ratio).toBe(0.75);
    expect(a.rows.map((r) => [r.node.key, r.depth])).toEqual([
      ["main", 0],
      ["kid1", 1],
      ["kid2", 1],
    ]);
    expect(b.ratio).toBe(0.25);
    expect(summary.ratio).toBe(0.5);
  });

  test("nothing to count is unknown, not zero", () => {
    expect(rollUp([node("a", "main")]).ratio).toBeNull();
    expect(rollUp([]).ratio).toBeNull();
  });
});

test("an agent's markup keeps its drawing and loses what runs, navigates or loads", () => {
  const doc = progressDocument(
    '<style>b{color:red}</style><b onclick="x()">hi</b><script>x()</script>' +
      '<a href="https://evil.test">go</a><meta http-equiv="refresh" content="0"><iframe></iframe><svg><rect width="3"/></svg>',
    { isDark: false, font: "Jost", text: "#000", muted: "#555", accent: "#00f", track: "#eee" },
  );
  expect(doc).toContain("default-src 'none'");
  expect(doc).toContain("<b>hi</b>");
  expect(doc).toContain("<rect");
  expect(doc).toContain("b{color:red}");
  for (const gone of ["<script", "onclick", "href", "refresh", "<iframe"]) expect(doc).not.toContain(gone);
});

test("the panel draws the tree, frames custom views without scripts, and removes", () => {
  const onRemove = jest.fn();
  render(
    <ProgressPanel
      nodes={[node("a", "main", { done: 1, total: 4, html: "<b>x</b>" })]}
      settings={{ custom_views: true }}
      membersById={{ a: { member_id: "a", display_name: "Claude", kind: "agent" } }}
      onRemove={onRemove}
      onToggleViews={() => {}}
      onClose={() => {}}
    />,
  );
  expect(screen.getByText("1 / 4")).toBeInTheDocument();
  expect(screen.getByTestId("room-progress-view")).toHaveAttribute("sandbox", "");
  fireEvent.click(screen.getByRole("button", { name: "Remove main" }));
  expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ key: "main" }));
});
