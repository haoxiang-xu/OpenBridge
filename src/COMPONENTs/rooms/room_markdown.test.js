import { render } from "@testing-library/react";
import { RoomMarkdown } from "./room_atoms";

describe("room messages are Markdown (#484)", () => {
  const chips = (container) => [...container.querySelectorAll("span[style]")].filter((el) => el.style.borderRadius).map((el) => el.textContent);

  test("a table renders as a table, with mention chips in its cells", () => {
    const text = "@Codex 结果如下\n\n| 项 | 状态 |\n| --- | --- |\n| 构建 | 通过 |\n| Codex | 待办 |";
    const { container } = render(<RoomMarkdown text={text} mentionNames={["Codex"]} />);
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect([...table.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["项", "状态"]);
    expect(container.textContent).not.toContain("|");
    expect(chips(container)).toEqual(["@Codex"]);
  });

  test("single newlines stay line breaks; code keeps its text verbatim", () => {
    const { container } = render(<RoomMarkdown text={"第一行\n第二行 `@Codex`"} mentionNames={["Codex"]} />);
    expect(container.querySelector("br")).not.toBeNull();
    expect(container.querySelector("code").textContent).toBe("@Codex");
    expect(chips(container)).toEqual([]);
  });

  test("links never navigate the app: web links open outside, a local file opens in its app", () => {
    const text =
      "[网页](https://example.com/a) 和 [文稿](/Users/red/Desktop/RS.docx) 和 [相对](out/a.pdf) 和 [锚点](#x)";
    const { container } = render(<RoomMarkdown text={text} />);
    const web = [...container.querySelectorAll("a[href]")];
    expect(web.map((a) => [a.getAttribute("href"), a.getAttribute("target")])).toEqual([["https://example.com/a", "_blank"]]);
    const files = [...container.querySelectorAll('[data-local-file-link="open"]')];
    expect(files.map((el) => [el.textContent, el.getAttribute("title"), el.getAttribute("href")])).toEqual([
      ["文稿", "/Users/red/Desktop/RS.docx", null],
    ]);
    const relative = [...container.querySelectorAll('[data-local-file-link="inert"]')];
    expect(relative.map((el) => [el.textContent, el.getAttribute("title")])).toEqual([["相对", "out/a.pdf"]]);
    const inert = [...container.querySelectorAll('[data-room-link="inert"]')];
    expect(inert.map((el) => [el.textContent, el.getAttribute("title")])).toEqual([["锚点", "#x"]]);
  });

  test("an unnamed mentioned member leads the text, on its own line before a block", () => {
    const inline = render(<RoomMarkdown text="请补充进度" mentionNames={["Code Owner"]} />);
    expect(chips(inline.container)).toEqual(["@Code Owner"]);
    expect(inline.container.textContent.trim()).toBe("@Code Owner 请补充进度");
    inline.unmount();
    const block = render(<RoomMarkdown text={"| a |\n| - |\n| 1 |"} mentionNames={["Code Owner"]} />);
    expect(chips(block.container)).toEqual(["@Code Owner"]);
    expect(block.container.querySelector("table")).not.toBeNull();
  });
});
