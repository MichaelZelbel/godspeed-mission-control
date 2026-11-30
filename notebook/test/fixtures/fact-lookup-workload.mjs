export const fact = (value, label = 'Phone', extra = {}) => ({type: 'add_claim', title: label + ': ' + value, payload: {label, attribute: label.toLowerCase().replace(/\W+/g, '_'), value, subject_type: 'self', subject_id: null, ...extra}, evidence_quote: String(value)});
export const factCounts = [200, 20_000];
export const lookupCount = 2000;
export const valueFor = number => 'Fictional value number ' + number;
export const claims = n => Array.from({length: n}, (_, i) => ({subject_type: 'self', attribute: 'fictional_kind_' + (i % 50), value: valueFor(i)}));
export const lookup = i => fact(valueFor(i * 7), 'Fictional kind ' + (i % 50));
