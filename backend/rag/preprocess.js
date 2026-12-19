import {renderText} from '@roj234/mdstream/text.js';
import {MathParser} from '@roj234/deltatex';

// Keep raw characters, not escaped MathML. DeltaTeX can replace an existing
// base when a later subscript/superscript wraps it, so flatten only at EOF.
const factory = {
	create(tag, text) { return {tag, text, children: []}; },
	setText(node, text) { node.text = text; },
	append(parent, child) { parent.children.push(child); },
	replaceLast(parent, child) { parent.children[parent.children.length - 1] = child; },
	attr(node, name, value) {
		if (name === 'linethickness' && value === '0') node.binomial = true;
		if (name === 'accent' || name === 'accentunder') node.accent = value === 'true';
	}
};

const script = value => /^(?:\p{L}|\d+)$/u.test(value) ? value : `(${value})`;
const group = (value, node) => node.tag === 'mfrac' || node.tag === 'mrow' && node.children.length > 1 ? `(${value})` : value;

function linearize({tag, text, children, binomial, accent}) {
	if (tag === 'merror' || accent) throw new Error('Preserve TeX');
	if (tag === 'mphantom') return '';
	if (tag === 'mspace') return ' ';
	if (text != null) return text;
	const parts = children.map(linearize);
	const [base, first, second] = parts;
	switch (tag) {
		case 'mfrac':
			if (!base || !first) throw new Error('Incomplete fraction');
			return binomial ? `${base} choose ${first}` : `(${base})/(${first})`;
		case 'msqrt': return `sqrt(${parts.join('')})`;
		case 'mroot': return `root(${first},${base})`;
		case 'msub': case 'munder': return `${group(base, children[0])}_${script(first)}`;
		case 'msup': case 'mover': return `${group(base, children[0])}^${script(first)}`;
		case 'msubsup': case 'munderover': return `${group(base, children[0])}_${script(first)}^${script(second)}`;
		case 'mtr': return parts.join(', ');
		case 'mtable': return parts.join('; ');
		default:
			// Separate a following operand from a limit or named function (sin x, ∑^n a).
			for (let i = 1; i < parts.length; i++) {
				const prev = children[i - 1];
				if ((prev.tag === 'munderover' || prev.tag === 'munder' ||
					prev.tag === 'mo' && /^[a-z]{2,}$/i.test(prev.text ?? '')) && /^[\p{L}\d]/u.test(parts[i])) {
					parts[i] = ' ' + parts[i];
				}
			}
			return parts.join('');
	}
}

const formatMath = (source, display) => {
	try {
		return linearize(new MathParser(factory, null, {display}).end(source)) || source;
	} catch {
		return source;
	}
};

// Use the same representation for documents and queries, before truncation.
export const embeddingText = markdown => {
	const text = renderText(markdown, {/*math: formatMath, */allowNestedBacktickFences: true}).trim();
	return text || markdown;
};
