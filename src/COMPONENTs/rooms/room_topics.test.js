import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { detectTopicTrigger } from "./room_mentions";
import {
  TopicChips,
  TopicPanel,
  chipsBySeq,
  filterByTopic,
  groupTopics,
  taggedThreadRoots,
  topicNodes,
} from "./room_topics";

const topic = (topic_id, extra = {}) => ({
  topic_id,
  name: topic_id,
  summary: null,
  status: "open",
  pinned: false,
  message_count: 1,
  last_activity_at: Date.now(),
  ...extra,
});

test("a topic's timeline keeps its messages, its threads and what is being sent", () => {
  const message = (seq, extra = {}) => ({ type: "message", key: `m-${seq}`, seq, grouped: false, ...extra });
  const items = [
    message(1),
    message(2, { grouped: true }),
    { type: "system", key: "s-3", seq: 3 },
    message(4),
    message(5, { grouped: true }),
    message(null, { key: "pending" }),
  ];
  const events = [
    { type: "message.posted", seq: 6, payload: { thread_root: 4 } },
    { type: "message.posted", seq: 7, payload: { thread_root: 1 } },
  ];
  const tags = { 2: ["a"], 5: ["a"], 6: ["a"], 7: ["b"] };
  const threadRoots = taggedThreadRoots(events, tags, "a");
  expect([...threadRoots]).toEqual([4]);
  const kept = filterByTopic(items, { topicId: "a", tags, threadRoots });
  expect(kept.map((i) => i.key)).toEqual(["m-2", "m-4", "m-5", "pending"]);
  // Its neighbour went: it names its sender again.
  expect(kept[0].grouped).toBe(false);
  expect(kept[2]).toBe(items[4]);
});

test("chips, a topic's progress nodes and the folded groups", () => {
  expect(chipsBySeq([topic("a")], { 1: ["a", "gone"], 2: ["gone"] })).toEqual({ 1: [{ id: "a", name: "a" }] });

  const node = (key, parent_key, topic_id) => ({ member_id: "m", key, parent_key, topic_id });
  const nodes = [node("main", null, "a"), node("kid", "main"), node("other", "main", "b"), node("loose", null)];
  expect(topicNodes(nodes, "a").map((n) => n.key)).toEqual(["main", "kid"]);
  expect(topicNodes(nodes, "b").map((n) => n.key)).toEqual(["other"]);

  const now = Date.now();
  const old = now - 30 * 24 * 60 * 60 * 1000;
  const groups = groupTopics(
    [
      topic("new"),
      topic("quiet", { last_activity_at: old }),
      topic("pinned", { last_activity_at: old, pinned: true }),
      topic("done", { status: "closed" }),
    ],
    now,
  );
  expect(groups.active.map((t) => t.name)).toEqual(["pinned", "new"]);
  expect(groups.quiet.map((t) => t.name)).toEqual(["quiet"]);
  expect(groups.closed.map((t) => t.name)).toEqual(["done"]);
});

test("\"#\" offers topics only where a tag can start", () => {
  expect(detectTopicTrigger("see #exp")).toEqual({ start: 4, query: "#exp" });
  expect(detectTopicTrigger("讨论#导")).toEqual({ start: 2, query: "#导" });
  expect(detectTopicTrigger("C#")).toBeNull();
  expect(detectTopicTrigger("#done now")).toBeNull();
  expect(detectTopicTrigger("x.test/a#frag")).toBeNull();
});

test("the panel shows where each topic stands, filters and saves the owner's changes", async () => {
  const onFilter = jest.fn();
  const onUpdate = jest.fn(() => Promise.resolve());
  render(
    <TopicPanel
      topics={[topic("export", { summary: "API done" }), topic("csv")]}
      onFilter={onFilter}
      onUpdate={onUpdate}
      onClose={() => {}}
    />,
  );
  expect(screen.getByText("API done")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "#export" }));
  expect(onFilter).toHaveBeenCalledWith("export");

  fireEvent.click(screen.getByRole("button", { name: "Edit csv" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Merge into…" }), { target: { value: "export" } });
  fireEvent.click(screen.getByRole("button", { name: "Merge" }));
  await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ name: "csv", merge_into: "export" }));

  fireEvent.change(screen.getByRole("textbox", { name: "New topic name" }), { target: { value: "ui" } });
  fireEvent.submit(screen.getByRole("textbox", { name: "New topic name" }).closest("form"));
  await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ name: "ui" }));
});

test("a chip opens its topic", () => {
  const onOpen = jest.fn();
  render(<TopicChips topics={[{ id: "a", name: "export" }]} onOpen={onOpen} />);
  fireEvent.click(screen.getByRole("button", { name: "#export" }));
  expect(onOpen).toHaveBeenCalledWith("a");
});
