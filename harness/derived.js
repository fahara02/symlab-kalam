// The derived work MedDesk runs per keystroke today, reproduced in cost and shape (not imported):
//  - normalize: the surface's pass over the whole getJSON() result (useRichDocumentEditor's `normalize`);
//  - textIndex: reportRange's documentTextIndex, which rebuilds a ProseMirror node from the JSON, walks it into spans
//    and checks the text against the JSON's own text (rich.ts documentTextIndex / nativeDocumentTextIndex);
//  - studioState: DocumentStudio's useEditorState selector (prescriptionSnapshot.ts and SigChips.tsx): word count over
//    the document text, dictationTargets' walk for investigations and nutrition, lastMedicine and currentMedicine.

/** A copy of the document with empty attributes dropped and adjacent same-mark text merged, as a surface normaliser does. */
export function normalize(node) {
  const out = { type: node.type };
  if (node.attrs) {
    const attrs = {};
    for (const [key, value] of Object.entries(node.attrs)) if (value !== null && value !== undefined) attrs[key] = value;
    out.attrs = attrs;
  }
  if (node.text !== undefined) out.text = node.text.normalize("NFC");
  if (node.marks) out.marks = node.marks.map((mark) => ({ ...mark }));
  if (node.content) {
    const content = [];
    for (const child of node.content) {
      const next = normalize(child), last = content.at(-1);
      if (last && last.type === "text" && next.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(next.marks ?? [])) {
        last.text += next.text;
      } else content.push(next);
    }
    out.content = content;
  }
  return out;
}

const INLINE = new Set(["paragraph", "heading", "recordField"]);

/** The document's plain text from its JSON, as documentText does. */
export function documentText(node) {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  const children = (node.content ?? []).map(documentText);
  const body = children.join(INLINE.has(node.type) ? "" : "\n");
  if (node.type === "recordField" && body) return `${node.attrs?.label || node.attrs?.field}: ${body}`;
  return body;
}

/** reportRange's index: JSON -> node -> spans -> text, verified, then the selection's offsets. */
export function textIndex(schema, json) {
  const doc = schema.nodeFromJSON(json);
  const spans = [], parts = [];
  let cursor = 0;
  const add = (text, from, to, literal) => { spans.push({ start: cursor, end: cursor + text.length, from, to, literal }); parts.push(text); cursor += text.length; };
  const edge = (node, position, end) => {
    if (node.isText || node.isLeaf) return position + (end ? node.nodeSize : 0);
    if (!node.childCount) return position + 1;
    if (!end) return edge(node.firstChild, position + 1, false);
    return edge(node.lastChild, position + node.nodeSize - 1 - node.lastChild.nodeSize, true);
  };
  const walk = (node, position) => {
    if (node.isText) { add(node.text, position, position + node.nodeSize, true); return; }
    if (node.type.name === "hardBreak") { add("\n", position, position + 1, true); return; }
    if (node.type.name === "recordField") {
      if (!documentText(node.toJSON())) { add("", position + 1, position + 1, true); return; }
      add(`${node.attrs.label || node.attrs.field}: `, position + 1, position + 1, false);
    }
    const inline = INLINE.has(node.type.name);
    let previous;
    node.forEach((child, offset) => {
      const at = position + 1 + offset;
      if (previous && !inline) add("\n", edge(previous.node, previous.position, true), edge(child, at, false), false);
      walk(child, at); previous = { node: child, position: at };
    });
    if (!node.childCount && node.isTextblock) add("", position + 1, position + 1, true);
  };
  walk(doc, -1);
  const text = parts.join("");
  if (text !== documentText(json)) throw new Error("The document's text positions could not be resolved.");
  return {
    text,
    offset(position, bias) {
      const span = spans.find((part) => part.literal && position >= part.from && position <= part.to)
        ?? spans.find((part) => (bias < 0 ? part.to : part.from) === position);
      if (!span) throw new Error("No text at this position");
      return span.literal ? span.start + (position - span.from) : bias < 0 ? span.start : span.end;
    },
  };
}

/** reportRange: the selection as offsets into the index, handed to the dictation target. */
export function reportRange(index, selection) {
  try {
    const start = index.offset(selection.from, 1), end = index.offset(selection.to, -1);
    return { start, end, text: index.text.slice(start, end), length: index.text.length };
  } catch { return { start: 0, end: 0, text: "", length: index.text.length }; }
}

function dictationTargets(doc) {
  const targets = [];
  let medicineNumber = 0;
  const medicines = new Map();
  doc.descendants((node, pos, parent) => {
    if (node.type.name === "medicationBlock") {
      medicineNumber++;
      medicines.set(node, `Rx ${medicineNumber} · ${node.children.find((child) => child.attrs.field === "name")?.textContent || "Unnamed medicine"}`);
    }
    if (node.type.name !== "recordField") return;
    const isMedicine = parent?.type.name === "medicationBlock";
    targets.push({ id: JSON.stringify([isMedicine ? String(parent.attrs.id) : null, node.attrs.field]),
      group: isMedicine ? medicines.get(parent) : "Clinical notes", value: node.textBetween(0, node.content.size, "", "\n"),
      from: pos + 1, to: pos + node.nodeSize - 1 });
  });
  const counts = new Map();
  for (const target of targets) counts.set(target.id, (counts.get(target.id) || 0) + 1);
  return targets.filter((target) => counts.get(target.id) === 1);
}

function lastMedicine(doc) {
  let last = null;
  doc.descendants((node) => {
    if (node.type.name === "medicationBlock" && node.attrs.id) {
      last = { id: String(node.attrs.id), label: node.children.find((child) => child.attrs.field === "name")?.textContent || "the last medicine" };
    }
  });
  return last;
}

function currentMedicine(state, fallback) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "medicationBlock" && node.attrs.id) {
      return { id: String(node.attrs.id), label: node.children.find((child) => child.attrs.field === "name")?.textContent || "this medicine" };
    }
  }
  return fallback();
}

const INVESTIGATIONS = JSON.stringify([null, "investigations"]), NUTRITION = JSON.stringify([null, "nutrition"]);

/** createPrescriptionSnapshotReader's value for one document (cache it per document node). */
export function prescriptionSnapshot(doc, json, generation) {
  const targets = dictationTargets(doc);
  return {
    generation,
    words: documentText(json).split(/\s+/).filter(Boolean).length,
    investigations: targets.find((target) => target.id === INVESTIGATIONS)?.value ?? "",
    nutrition: targets.find((target) => target.id === NUTRITION)?.value ?? "",
    lastMedicine: lastMedicine(doc),
  };
}

/** The Studio selector's result for a state and that document's snapshot. */
export function studioState(state, snapshot) {
  return {
    generation: snapshot.generation,
    words: snapshot.words,
    medicine: currentMedicine(state, () => snapshot.lastMedicine),
    investigations: snapshot.investigations,
    nutrition: snapshot.nutrition,
  };
}

/** fast-deep-equal's behaviour for plain data, as useEditorState compares selector results. */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => deepEqual(a[key], b[key]));
}
