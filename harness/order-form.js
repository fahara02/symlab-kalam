// An order-form-size document: Request and Details sections, fields as `recordField` blocks, about 40 item lines as
// `itemBlock`s, then a Notes section; about 6,000 characters. Fictional content; nothing here is imported.
import { Node, mergeAttributes } from "@tiptap/core";

export const RecordField = Node.create({
  name: "recordField",
  group: "block",
  content: "inline*",
  addAttributes: () => ({ field: { default: "" }, label: { default: "" } }),
  parseHTML: () => [{ tag: "div[data-field]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["div", mergeAttributes(HTMLAttributes, {
    class: "record-field", "data-field": node.attrs.field, "data-label": node.attrs.label,
  }), 0],
});

export const ItemBlock = Node.create({
  name: "itemBlock",
  group: "block",
  content: "recordField+",
  addAttributes: () => ({ id: { default: "" } }),
  parseHTML: () => [{ tag: "div[data-item]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["div", mergeAttributes(HTMLAttributes, { class: "item-block", "data-item": node.attrs.id }), 0],
});

const text = (value) => (value ? [{ type: "text", text: value }] : []);
const field = (name, label, value) => ({ type: "recordField", attrs: { field: name, label }, content: text(value) });
const heading = (value) => ({ type: "heading", attrs: { level: 3 }, content: text(value) });
const paragraph = (value) => ({ type: "paragraph", content: text(value) });

const PRODUCTS = ["Copier paper", "Ballpoint pens", "Stapler", "Staple refills", "Box files", "Ring binders", "Sticky notes", "Desk lamp",
  "Whiteboard", "Board markers", "Cable ties", "Extension lead", "Packing tape", "Bubble wrap", "Shipping boxes", "Label rolls",
  "Hand towels", "Floor cleaner", "Bin liners", "Coffee beans", "Paper cups", "Tea bags", "Water filters", "Batteries AA",
  "Batteries AAA", "USB drives", "Keyboard", "Mouse pads", "Monitor stand", "Office chair", "Footrest", "Desk organiser",
  "Envelopes C4", "Envelopes DL", "Scissors", "Glue sticks", "Highlighters", "Notebooks A5", "Clipboards", "Paper clips"];
const QUANTITIES = ["5 boxes", "50 units", "500 sheets", "10 packs", "20 units", "40 rolls", "1 pallet", "250 units"];
const SCHEDULE = ["weekly", "monthly", "once", "quarterly", "daily", "fortnightly"];
const PACKING = ["boxed", "loose", "on pallet"];
const TERM = ["5 days", "7 days", "14 days", "1 month", "continue"];

export const ITEMS = PRODUCTS.length;

export function orderFormDocument() {
  const items = PRODUCTS.map((product, i) => ({
    type: "itemBlock", attrs: { id: `item-${i + 1}` }, content: [
      field("name", "Item", `No. ${product}`),
      field("quantity", "Quantity", QUANTITIES[i % QUANTITIES.length]),
      field("schedule", "Schedule", SCHEDULE[i % SCHEDULE.length]),
      field("packing", "Packing", PACKING[i % PACKING.length]),
      field("term", "Term", TERM[i % TERM.length]),
    ],
  }));
  return { type: "doc", content: [
    heading("Order form"),
    field("customer.name", "Customer", "Fictional Customer A"),
    field("customer.account", "Account", "54-1182"),
    field("customer.region", "Region", "North"),
    field("date", "Date", "22 November 2026"),
    heading("Request"),
    field("summary", "Summary", "A restock of the second-floor office supplies for three weeks, larger than usual because of the new team joining on Monday. Associated request for packing material for the archive move, extra cleaning supplies by evening, and kitchen stock. No furniture, no printers, no software licences this time."),
    field("background", "Background", "A regular customer for eight years with a standing monthly order for five years, on irregular delivery days. Head office places a larger order at year end. Prefers recycled paper; no plastic cups. Reports late deliveries and missed items during holidays. Previous audit two years ago was reported as clean with complete paperwork."),
    field("previousOrders", "Previous orders", "Copier paper and pens ordered irregularly; small top-up orders several times a week; no open complaints."),
    heading("Details"),
    field("budget", "Budget", "1,580 per month"), field("contact", "Contact", "Front desk, weekdays"), field("dock", "Dock", "Bay 4"),
    field("weight", "Weight", "71 kg"), field("access", "Access", "Lift to second floor"),
    field("site", "Site notes", "The loading bay is shared with the neighbouring unit until noon. Lift holds a single pallet at a time; stairs are clear on weekdays. Reception signs for parcels, no signature for pallets. Visitor parking is free and close to the door. Security desk opens at eight."),
    field("decision", "Decision", "Approved, to be confirmed; recurring items split into a standing order; stationery bundled with the monthly delivery; kitchen stock."),
    field("alternatives", "Alternatives", "Collect from the depot; split delivery across two days; a smaller order now and a top-up after review."),
    heading("Items"),
    ...items,
    heading("Notes"),
    field("instructions", "Instructions", "Call ahead, check the dock, sign for the pallet, count boxes against the list, photograph any damage, leave the delivery note at reception, collect empty crates, confirm by email after unloading."),
    field("packaging", "Packaging", "Low plastic packing under five kilograms a box; reduce filler and loose wrapping; two layers of card for glassware and three for screens daily; small frequent drops."),
    field("advice", "Advice", "Deliver between nine and eleven on weekdays; stop and call if the dock is blocked; record the number of boxes twice; bring the signed copy to the next visit; raise a ticket for any delay of more than fifteen minutes."),
    paragraph("Return earlier if the order changes in size, comes at short notice, or is accompanied by a change of delivery address."),
    field("followUp", "Follow-up", "Two weeks, with invoice."),
  ] };
}
