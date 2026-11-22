// A orderForm-size document on Host's shape: S / O / A / P sections, fields as `recordField` blocks and about 40
// item lines as `medicationBlock`s, about 6,000 characters. Fictional content; nothing here is imported from Host.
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

export const MedicationBlock = Node.create({
  name: "medicationBlock",
  group: "block",
  content: "recordField+",
  addAttributes: () => ({ id: { default: "" } }),
  parseHTML: () => [{ tag: "div[data-item]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["div", mergeAttributes(HTMLAttributes, { class: "medication-block", "data-item": node.attrs.id }), 0],
});

const text = (value) => (value ? [{ type: "text", text: value }] : []);
const field = (name, label, value) => ({ type: "recordField", attrs: { field: name, label }, content: text(value) });
const heading = (value) => ({ type: "heading", attrs: { level: 3 }, content: text(value) });
const paragraph = (value) => ({ type: "paragraph", content: text(value) });

const PRODUCTS = ["Amlodipine", "Losartan", "Metformin", "Atorvastatin", "Omeprazole", "Esomeprazole", "Paracetamol", "Cefuroxime",
  "Azithromycin", "Montelukast", "Fexofenadine", "Salbutamol", "Levothyroxine", "Bisoprolol", "Clopidogrel", "Gliclazide",
  "Vitamin D3", "Calcium carbonate", "Folic acid", "Ferrous sulphate", "Domperidone", "Ondansetron", "Pantoprazole", "Rosuvastatin",
  "Telmisartan", "Furosemide", "Spironolactone", "Prednisolone", "Doxycycline", "Ciprofloxacin", "Metronidazole", "Ranitidine",
  "Cetirizine", "Loratadine", "Diclofenac", "Naproxen", "Tramadol", "Gabapentin", "Pregabalin", "Sertraline"];
const DOSES = ["5 mg", "50 mg", "500 mg", "10 mg", "20 mg", "40 mg", "1 g", "250 mg"];
const FREQUENCY = ["1+0+1", "1+1+1", "0+0+1", "1+0+0", "BD", "TDS"];
const MEAL = ["after meal", "before meal", "empty stomach"];
const DURATION = ["5 days", "7 days", "14 days", "1 month", "continue"];

export const ITEMS = PRODUCTS.length;

export function orderFormDocument() {
  const items = PRODUCTS.map((product, i) => ({
    type: "medicationBlock", attrs: { id: `med-${i + 1}` }, content: [
      field("name", "Item", `Tab. ${product}`),
      field("dose", "Dose", DOSES[i % DOSES.length]),
      field("frequency", "Frequency", FREQUENCY[i % FREQUENCY.length]),
      field("meal", "Meal", MEAL[i % MEAL.length]),
      field("duration", "Duration", DURATION[i % DURATION.length]),
    ],
  }));
  return { type: "doc", content: [
    heading("OrderForm"),
    field("customer.name", "Customer", "Fictional Customer A"),
    field("customer.age", "Age", "54 years"),
    field("customer.sex", "Sex", "Female"),
    field("date", "Date", "22 November 2026"),
    heading("S"),
    field("complaint", "Chief complaint", "Intermittent central chest tightness for three weeks, worse on climbing stairs and relieved by rest within five minutes. Associated shortness of breath on exertion, occasional palpitations at night, and ankle swelling by evening. No syncope, no fever, no cough with sputum."),
    field("history", "History", "Known hypertension for eight years and type 2 diabetes for five years, on irregular treatment. Father had a myocardial infarction at sixty. Non-smoker; no alcohol. Reports poor adherence to diet and missed doses during travel. Previous echocardiogram two years ago was reported as normal with preserved ejection fraction."),
    field("drugHistory", "Product history", "Amlodipine and metformin taken irregularly; over-the-counter antacids several times a week; no known product allergy."),
    heading("O"),
    field("bp", "BP", "158/96 mmHg"), field("pulse", "Pulse", "92 /min, regular"), field("temperature", "Temperature", "98.4 F"),
    field("weight", "Weight", "71 kg"), field("spo2", "SpO2", "97 % on room air"),
    field("examination", "On examination", "Mild pitting oedema of both ankles. Heart sounds normal with no murmur; chest clear on auscultation. Abdomen soft and non-tender, no organomegaly. Fundoscopy shows grade one hypertensive changes. Peripheral pulses present and equal."),
    heading("A"),
    field("diagnosis", "Diagnosis", "Stable angina, to be evaluated; uncontrolled essential hypertension; type 2 diabetes mellitus with suboptimal control; dyspepsia."),
    field("differential", "Differential", "Gastro-oesophageal reflux disease; anxiety-related chest pain; anaemia contributing to exertional breathlessness."),
    heading("P"),
    ...items,
    field("investigations", "Investigations", "ECG, troponin I, fasting lipid profile, HbA1c, serum creatinine and electrolytes, complete blood count, chest X-ray PA view, echocardiogram, exercise tolerance test after review."),
    field("nutrition", "Nutrition", "Low salt diet under five grams a day; reduce refined carbohydrate and sugary drinks; two portions of fruit and three of vegetables daily; small frequent meals."),
    field("advice", "Advice", "Walk thirty minutes a day on level ground; stop and rest if chest tightness starts; record home blood pressure twice daily; bring the readings to the next visit; seek emergency care for pain lasting more than fifteen minutes."),
    paragraph("Return earlier if the chest pain changes in character, comes at rest, or is accompanied by sweating or breathlessness."),
    field("followUp", "Follow-up", "Two weeks, with reports."),
  ] };
}
