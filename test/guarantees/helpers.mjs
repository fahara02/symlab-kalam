import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history } from "@tiptap/pm/history";

export const schema = new Schema({
  nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*", toDOM: () => ["p", 0] }, text: {} },
});

export function editorOf(text = "Rx") {
  const listeners = new Set();
  const doc = schema.node("doc", null, [schema.node("paragraph", null, text ? [schema.text(text)] : [])]);
  const editor = {
    state: EditorState.create({ doc, selection: TextSelection.atEnd(doc), plugins: [history()] }),
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
    getJSON() {
      return editor.state.doc.toJSON();
    },
    dispatch(transaction) {
      editor.state = editor.state.apply(transaction);
      for (const listener of [...listeners]) listener({ transaction });
    },
    type(chars) {
      for (const char of chars) editor.dispatch(editor.state.tr.insertText(char));
    },
  };
  return editor;
}

export function clock() {
  let now = 0;
  let seq = 0;
  const frames = new Map();
  const timers = new Map();
  return {
    scheduler: {
      now: () => now,
      frame: (run) => {
        const id = ++seq;
        frames.set(id, run);
        return () => frames.delete(id);
      },
      timeout: (run, ms) => {
        const id = ++seq;
        timers.set(id, { at: now + ms, run });
        return () => timers.delete(id);
      },
    },
    paint() {
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run();
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const next = [...timers.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].run();
      }
      now = until;
    },
  };
}

export const text = (snapshot) => snapshot.json.content[0].content?.map((node) => node.text).join("") ?? "";
