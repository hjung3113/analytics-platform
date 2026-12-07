function rich(text: string, mark = { type: 'bold' }) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, marks: [mark] }] }] };
}

const document = rich('  Evidence  ');
const limitText = '🧪'.repeat(4000);

export const itemCommentDocuments = [
  { name: 'normal document', input: document, saved: { body: 'Evidence', bodyRichContent: document } },
  {
    name: 'link without href',
    input: rich('Evidence', { type: 'link' }),
    error: { path: ['bodyRichContent'], code: 'missing_required_attr' },
  },
  {
    name: 'unknown node key',
    input: { ...document, content: document.content.map((node) => ({ ...node, extra: true })) },
    saved: { body: 'Evidence', bodyRichContent: document },
  },
  {
    name: '4000 Unicode code points',
    input: rich(limitText),
    saved: { body: limitText, bodyRichContent: rich(limitText) },
  },
  {
    name: '4001 Unicode code points',
    input: rich(limitText + 'x'),
    error: { path: ['body'], code: 'too_long' },
  },
];
