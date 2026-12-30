import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonical,
  checkBook,
  dispatch,
  emptyBook,
  initials,
  matches,
  newLetter,
  normalizeText,
  order,
  ready,
  resetRecipient,
  textProblem,
  uniqueName,
} from "../src/lib/contacts.ts";

function friend(name, id) {
  return {
    name,
    id,
    groups: ["lab"],
    peer: {
      identity: "h:" + id,
      session: "real-session-" + id,
      directory: "~/home/abc",
    },
  };
}
test("unique names, real addresses and cross-machine search", () => {
  assert.equal(canonical(" ＵＸ "), "ux");
  assert.equal(uniqueName("ux", ["UX"]), "ux 2");
  assert.equal(initials("studio-lead"), "SL");
  const book = emptyBook();
  book.groups.push("lab");
  const mk = friend("UX", "1");
  book.friends.push(mk);
  checkBook(book);
  for (const query of ["HOME", "ux", "LAB", "Orion", "real-session"])
    assert.ok(matches(mk, "orion", query));
  for (const bad of [
    friend(" UX ", "2"),
    friend("Other", "1"),
    friend("", "3"),
  ]) {
    assert.throws(() => checkBook({ ...book, friends: [mk, bad] }));
  }
  const rows = [
    { pin: 0, recent: 3 },
    { pin: 50, recent: 0 },
    { pin: 0, recent: 4 },
    { pin: 80, recent: 1 },
  ];
  assert.deepEqual(
    rows.sort(order).map((r) => r.recent),
    [1, 0, 4, 3],
  );
});
test("file/selection text preserves whitespace and rejects control bytes", () => {
  assert.equal(normalizeText("\uFEFF a\r\n b \n"), " a\n b \n");
  for (const bad of ["\u001b[201~", "\u0000", "x\ry", "  ", "中".repeat(90000)])
    assert.ok(textProblem(bad));
  assert.equal(textProblem("示例文本\t$x\n"), "");
});
function letter(to) {
  const l = newLetter("UX", "文稿 " + to, "文件");
  return Object.assign(l, {
    to,
    connection: to,
    identity: "peer-" + to,
    preview: { token: "unique", screen: "❯", problem: null },
    status: "ready",
  });
}
test("single and batch confirm read only ready items, independent results, no repeat submit", async () => {
  const a = letter("one"),
    b = letter("two"),
    c = letter("three"),
    d = letter("four");
  b.preview.problem = "等待授权";
  const calls = [];
  const deliver = async (l) => {
    calls.push(l.to);
    if (l.to === "three") throw Error("结果未知");
    if (l.to === "four") throw Error("连接已更改");
  };
  const all = [a, b, c, d, letter("UX")];
  await Promise.all([dispatch(all, deliver), dispatch(all, deliver)]);
  await dispatch(all, deliver);
  assert.deepEqual(calls, ["one", "three", "four"]);
  assert.deepEqual(
    [a.status, c.status, d.status],
    ["sent", "unknown", "blocked"],
  );
  assert.equal(b.text, "文稿 two");
  assert.equal(ready(b), false);
  resetRecipient(c, "other");
  assert.equal(c.to, "three");
  resetRecipient(b, "new");
  assert.equal(b.preview, undefined);
  assert.equal(b.status, "draft");
});
test("one recipient per batch and an immutable send snapshot", async () => {
  const a = letter("one"),
    b = letter("one");
  const sent = [];
  const operation = dispatch([a, b], async (snap) => {
    await Promise.resolve();
    sent.push(snap.text);
  });
  a.text = "changed";
  await operation;
  assert.deepEqual(sent, ["文稿 one"]);
  assert.equal(b.status, "blocked");
});
