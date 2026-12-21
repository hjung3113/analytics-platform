// ADR-0016 forbids @ap/ui from importing @ap/feature-shared. This file mirrors
// packages/feature/shared/src/rich-content/fixtures.ts; drift is pinned by
// __tests__/fixtures-drift.node.test.ts.

import type { TipTapDoc } from './RichEditor';
import type { UISurface } from './allowlist-local';

export const UI_RICH_CONTENT_ERROR_CODES = [
  'rich_content.disallowed_node',
  'rich_content.disallowed_attr',
  'rich_content.invalid_attr_value',
  'rich_content.missing_required_attr',
  'rich_content.external_image_forbidden',
] as const;

export type UIRichContentErrorCode = (typeof UI_RICH_CONTENT_ERROR_CODES)[number];

export interface UIInvalidRichContentFixture {
  doc: TipTapDoc;
  expectedCode: UIRichContentErrorCode;
}

const ATTACHMENT_ID = '00000000-0000-4000-8000-000000000001';
const ATTACHMENT_ID_2 = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';

const doc = (...content: unknown[]): TipTapDoc => ({ type: 'doc', content } as unknown as TipTapDoc);

const paragraph = (text: string, marks?: unknown[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});

export const UI_VALID_RICH_CONTENT_FIXTURES: Record<UISurface, TipTapDoc[]> = {
  'voc-description': [
    doc(
      paragraph('Tableau 대시보드가 월마감 중 504 오류를 반환합니다.', [
        { type: 'bold' },
        { type: 'link', attrs: { href: 'https://status.example.com/incidents/voc-44' } },
      ]),
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [paragraph('영향: Finance Ops 정산 검증 지연')] },
          { type: 'listItem', content: [paragraph('첨부 로그는 아래 reference를 확인')] },
        ],
      },
      { type: 'attachmentRef', attrs: { id: ATTACHMENT_ID } },
    ),
  ],
  'reporter-reply': [
    doc(
      paragraph('재현 시간은 09:12 KST이고 동일 화면에서 다시 시도해도 실패했습니다.', [
        { type: 'italic' },
      ]),
      { type: 'attachmentRef', attrs: { id: ATTACHMENT_ID_2 } },
    ),
  ],
  'public-update': [
    doc(
      paragraph('조사 중입니다. 원인 후보를 좁혔고 다음 업데이트는 15:00 KST에 공유합니다.', [
        { type: 'bold' },
      ]),
      {
        type: 'orderedList',
        content: [
          { type: 'listItem', content: [paragraph('영향 범위 확인')] },
          { type: 'listItem', content: [paragraph('우회 경로 검증')] },
        ],
      },
    ),
  ],
  'internal-comment': [
    doc(
      paragraph('SRE 확인 필요. actor mention과 로그 스니펫을 남깁니다.', [
        { type: 'link', attrs: { href: 'https://runbooks.example.com/warehouse-refresh' } },
      ]),
      { type: 'mention', attrs: { actor_id: ACTOR_ID } },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'select job_id, status from refresh_jobs where status = ' + "'failed';" }],
      },
      { type: 'attachmentRef', attrs: { id: ATTACHMENT_ID } },
    ),
  ],

  'comment': [
    doc(
      paragraph('재현 확인했습니다. 아래 로그를 참고하세요.', [
        { type: 'bold' },
        { type: 'link', attrs: { href: 'https://runbooks.example.com/warehouse-refresh' } },
      ]),
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [paragraph('같은 시간대에 두 번 실패')] },
          { type: 'listItem', content: [paragraph('다른 장비에서는 정상', [{ type: 'code' }])] },
        ],
      },
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'select job_id, status from refresh_jobs;' }],
      },
    ),
  ],
};

export const UI_INVALID_RICH_CONTENT_FIXTURES: Record<UISurface, UIInvalidRichContentFixture[]> = {
  'voc-description': [
    {
      doc: doc({ type: 'image', attrs: { src: 'https://cdn.example.com/evidence.png' } }),
      expectedCode: 'rich_content.external_image_forbidden',
    },
    {
      doc: doc({
        type: 'attachmentRef',
        attrs: { id: ATTACHMENT_ID },
        content: [{ type: 'text', text: 'leaf nodes must not carry inline notes' }],
      }),
      expectedCode: 'rich_content.disallowed_node',
    },
    {
      doc: doc({ type: 'paragraph', attrs: { onclick: 'alert(1)' }, content: [{ type: 'text', text: 'unsafe' }] }),
      expectedCode: 'rich_content.disallowed_attr',
    },
    {
      doc: doc(paragraph('click here', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
      expectedCode: 'rich_content.invalid_attr_value',
    },
    {
      doc: doc({ type: 'attachmentRef', attrs: {} }),
      expectedCode: 'rich_content.missing_required_attr',
    },
  ],
  'reporter-reply': [
    {
      doc: doc({ type: 'mention', attrs: { actor_id: ACTOR_ID } }),
      expectedCode: 'rich_content.disallowed_node',
    },
    {
      doc: doc(paragraph('첨부 확인 부탁드립니다.', [{ type: 'link', attrs: { href: 'https://example.com', target: '_blank' } }])),
      expectedCode: 'rich_content.disallowed_attr',
    },
    {
      doc: doc({ type: 'attachmentRef', attrs: { id: 'not-a-uuid' } }),
      expectedCode: 'rich_content.invalid_attr_value',
    },
    {
      doc: doc(paragraph('링크만 다시 보냅니다.', [{ type: 'link', attrs: {} }])),
      expectedCode: 'rich_content.missing_required_attr',
    },
  ],
  'public-update': [
    {
      doc: doc({ type: 'image', attrs: { src: 'https://cdn.example.com/public.png' } }),
      expectedCode: 'rich_content.external_image_forbidden',
    },
    {
      doc: doc({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'internal stack trace' }] }),
      expectedCode: 'rich_content.disallowed_node',
    },
    {
      doc: doc({ type: 'paragraph', attrs: { dataPrivate: 'jira-ops-778' }, content: [{ type: 'text', text: 'update' }] }),
      expectedCode: 'rich_content.disallowed_attr',
    },
  ],
  'internal-comment': [
    {
      doc: doc({
        type: 'mention',
        attrs: { actor_id: ACTOR_ID },
        content: [{ type: 'text', text: '@mention label must stay external to the atom' }],
      }),
      expectedCode: 'rich_content.disallowed_node',
    },
    {
      doc: doc({ type: 'mention', attrs: { actor_id: ACTOR_ID, label: '<script>alert(1)</script>' } }),
      expectedCode: 'rich_content.disallowed_attr',
    },
    {
      doc: doc({ type: 'codeBlock', attrs: { language: 'x'.repeat(33) }, content: [{ type: 'text', text: 'select 1' }] }),
      expectedCode: 'rich_content.invalid_attr_value',
    },
    {
      doc: doc({ type: 'mention', attrs: {} }),
      expectedCode: 'rich_content.missing_required_attr',
    },
  ],

  'comment': [
    {
      doc: doc({ type: 'mention', attrs: { actor_id: ACTOR_ID } }),
      expectedCode: 'rich_content.disallowed_node',
    },
    {
      doc: doc({ type: 'attachmentRef', attrs: { id: ATTACHMENT_ID } }),
      expectedCode: 'rich_content.disallowed_node',
    },
    {
      doc: doc({ type: 'codeBlock', attrs: { language: 'x'.repeat(33) }, content: [{ type: 'text', text: 'select 1' }] }),
      expectedCode: 'rich_content.invalid_attr_value',
    },
    {
      doc: doc(paragraph('링크', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
      expectedCode: 'rich_content.invalid_attr_value',
    },
    {
      doc: doc(paragraph('링크', [{ type: 'link', attrs: {} }])),
      expectedCode: 'rich_content.missing_required_attr',
    },
    {
      doc: doc({ type: 'paragraph', attrs: { onclick: 'alert(1)' }, content: [{ type: 'text', text: 'unsafe' }] }),
      expectedCode: 'rich_content.disallowed_attr',
    },
  ],
};

// ADR-0127 bounded attribute fixtures (also consumed directly by the server suites).
UI_VALID_RICH_CONTENT_FIXTURES['voc-description'].push(doc(
  { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: '개요' }] },
  { type: 'image', attrs: { id: ATTACHMENT_ID, width: 320 } },
  { type: 'horizontalRule' }, { type: 'tableOfContents' },
  { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [paragraph('확인')] }] },
  { type: 'details', attrs: { open: true }, content: [{ type: 'detailsSummary', content: [{ type: 'text', text: '설명' }] }, { type: 'detailsContent', content: [paragraph('내용')] }] },
  { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 1, rowspan: 1, colwidth: [120] }, content: [paragraph('머리')] }] }] },
  { type: 'codeBlock', attrs: { language: 'sql' }, content: [{ type: 'text', text: 'select 1' }] },
  paragraph('팔레트', [{ type: 'strike' }, { type: 'highlight', attrs: { color: 'warning' } }, { type: 'textStyle', attrs: { color: 'info' } }]),
));
for (const node of [
  { type: 'heading', attrs: { level: 4 } },
  { type: 'image', attrs: { id: ATTACHMENT_ID, width: 4097 } },
  { type: 'taskItem', attrs: { checked: 'false' } },
  { type: 'details', attrs: { open: 1 } },
  { type: 'tableCell', attrs: { colwidth: [0] } },
  { type: 'tableCell', attrs: { colspan: 21 } },
  { type: 'tableCell', attrs: { colwidth: Array.from({ length: 21 }, () => 120) } },
  { type: 'codeBlock', attrs: { language: 'x'.repeat(33) } },
  paragraph('색', [{ type: 'highlight', attrs: { color: '#ffffff' } }]),
  paragraph('색', [{ type: 'textStyle', attrs: { color: 'red' } }]),
]) UI_INVALID_RICH_CONTENT_FIXTURES['voc-description'].push({ doc: doc(node), expectedCode: 'rich_content.invalid_attr_value' });

// One `document` format (#3764): the structural set on the internal reader surfaces, tables and code blocks on the
// external ones. The bounded-attribute rules above apply to every surface that carries the node.
const docTable = {
  type: 'table',
  content: [{ type: 'tableRow', content: [
    { type: 'tableHeader', attrs: { colspan: 1 }, content: [paragraph('장비')] },
    { type: 'tableHeader', content: [paragraph('상태')] },
  ] }, { type: 'tableRow', content: [
    { type: 'tableCell', content: [paragraph('EQ-A')] },
    { type: 'tableCell', content: [paragraph('정상')] },
  ] }],
};
const docCode = { type: 'codeBlock', attrs: { language: 'kotlin' }, content: [{ type: 'text', text: 'val x = 1' }] };
const docStructure = [
  { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '개요' }] },
  { type: 'blockquote', content: [paragraph('인용')] },
  { type: 'horizontalRule' }, { type: 'tableOfContents' },
  { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [paragraph('확인')] }] },
  { type: 'details', attrs: { open: false }, content: [{ type: 'detailsSummary', content: [{ type: 'text', text: '요약' }] }, { type: 'detailsContent', content: [paragraph('내용')] }] },
  docTable, docCode,
  paragraph('표시', [{ type: 'underline' }, { type: 'strike' }, { type: 'highlight', attrs: { color: 'warning' } }, { type: 'textStyle', attrs: { color: 'info' } }]),
];
for (const surface of ['internal-comment', 'comment'] as const) UI_VALID_RICH_CONTENT_FIXTURES[surface].push(doc(...docStructure));
for (const surface of ['public-update', 'reporter-reply'] as const) {
  UI_VALID_RICH_CONTENT_FIXTURES[surface].push(doc(docTable, docCode));
  UI_INVALID_RICH_CONTENT_FIXTURES[surface].push(
    { doc: doc({ type: 'tableCell', attrs: { colspan: 21 } }), expectedCode: 'rich_content.invalid_attr_value' },
    { doc: doc({ type: 'codeBlock', attrs: { language: 'x'.repeat(33) } }), expectedCode: 'rich_content.invalid_attr_value' },
    { doc: doc({ type: 'heading', attrs: { level: 1 } }), expectedCode: 'rich_content.disallowed_node' },
  );
}

// `{ doc, text }` pairs for `richContentPlainText` (plain-text.ts); copied from
// `PLAIN_TEXT_FIXTURES` in the feature-shared fixtures.
export interface UIPlainTextFixture {
  doc: TipTapDoc;
  text: string;
}

export const UI_RICH_CONTENT_PLAIN_TEXT_FIXTURES: readonly UIPlainTextFixture[] = [
  { doc: { type: 'doc', content: [] }, text: '' },
  {
    doc: doc(paragraph('  간단한 문단  ', [{ type: 'bold' }, { type: 'italic' }])),
    text: '간단한 문단',
  },
  {
    doc: doc(
      paragraph('첫째 문단', [{ type: 'link', attrs: { href: 'https://example.com' } }]),
      paragraph('둘째 문단', [{ type: 'code' }]),
    ),
    text: '첫째 문단\n둘째 문단',
  },
  {
    doc: doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: '윗줄' },
        { type: 'hardBreak' },
        { type: 'text', text: '아랫줄' },
      ],
    }),
    text: '윗줄\n아랫줄',
  },
  {
    doc: doc(
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [paragraph('항목 A')] },
          { type: 'listItem', content: [paragraph('항목 B'), {
            type: 'orderedList',
            content: [{ type: 'listItem', content: [paragraph('B-1')] }],
          }] },
        ],
      },
      paragraph('목록 뒤'),
    ),
    text: '항목 A\n항목 B\nB-1\n목록 뒤',
  },
  {
    doc: doc(
      {
        type: 'codeBlock',
        attrs: { language: 'sql' },
        content: [{ type: 'text', text: 'select 1' }, { type: 'hardBreak' }, { type: 'text', text: 'select 2' }],
      },
    ),
    text: 'select 1\nselect 2',
  },
  {
    // Atoms carry no text of their own.
    doc: doc(
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '담당 ' },
          { type: 'mention', attrs: { actor_id: ACTOR_ID } },
          { type: 'text', text: ' 확인' },
          { type: 'attachmentRef', attrs: { id: ATTACHMENT_ID } },
        ],
      },
    ),
    text: '담당  확인',
  },
  {
    doc: doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '제목' }] }, paragraph('본문')),
    text: '제목\n본문',
  },
  {
    // An empty paragraph in the middle is an empty line; at the ends it is trimmed.
    doc: doc(
      { type: 'paragraph' },
      paragraph('첫째 문단'),
      { type: 'paragraph' },
      { type: 'paragraph' },
      paragraph('둘째 문단'),
      { type: 'paragraph' },
    ),
    text: '첫째 문단\n\n\n둘째 문단',
  },
  {
    // List items add no separators of their own around their paragraphs.
    doc: doc(
      paragraph('목록 앞'),
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [paragraph('항목 A'), paragraph('항목 A-둘째줄')] },
          {
            type: 'listItem',
            content: [{
              type: 'orderedList',
              content: [{ type: 'listItem', content: [paragraph('B-1')] }],
            }],
          },
        ],
      },
      paragraph('목록 뒤'),
    ),
    text: '목록 앞\n항목 A\n항목 A-둘째줄\nB-1\n목록 뒤',
  },
  {
    // Only `text` nodes give text; a stray `text` field on a paragraph is ignored.
    doc: doc({ type: 'paragraph', text: '메모', content: [{ type: 'text', text: '본문' }] } as unknown as TipTapDoc),
    text: '본문',
  },
  {
    // Structural blocks other than tables extract like paragraphs: one block per line (pin, unchanged by the table rule).
    doc: doc(
      { type: 'blockquote', content: [paragraph('인용 A'), paragraph('인용 B')] },
      { type: 'horizontalRule' },
      { type: 'taskList', content: [
        { type: 'taskItem', attrs: { checked: true }, content: [paragraph('할 일 1')] },
        { type: 'taskItem', attrs: { checked: false }, content: [paragraph('할 일 2')] },
      ] },
      { type: 'tableOfContents' },
      {
        type: 'details',
        attrs: { open: true },
        content: [
          { type: 'detailsSummary', content: [{ type: 'text', text: '요약' }] },
          { type: 'detailsContent', content: [paragraph('내용 A'), paragraph('내용 B')] },
        ],
      },
      paragraph('끝'),
    ),
    text: '인용 A\n인용 B\n할 일 1\n할 일 2\n요약\n내용 A\n내용 B\n끝',
  },
  {
    // Edge whitespace: tabs at the ends of plain text are trimmed like any whitespace (pin, unchanged by the table rule).
    doc: doc(paragraph('\t앞뒤 탭\t')),
    text: '앞뒤 탭',
  },
  {
    // A table extracts as TSV: a TAB between cells, a NEWLINE between rows (header cells like body cells).
    doc: doc(
      paragraph('앞'),
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [
            { type: 'tableHeader', content: [paragraph('장비')] },
            { type: 'tableHeader', content: [paragraph('상태', [{ type: 'bold' }])] },
          ] },
          { type: 'tableRow', content: [
            { type: 'tableCell', content: [paragraph('EQ-A')] },
            { type: 'tableCell', content: [paragraph('정상')] },
          ] },
        ],
      },
      paragraph('뒤'),
    ),
    text: '앞\n장비\t상태\nEQ-A\t정상\n뒤',
  },
  {
    // Empty cells keep their TAB, including a leading one at the start of the text, so columns never shift.
    doc: doc({
      type: 'table',
      content: [
        { type: 'tableRow', content: [
          { type: 'tableHeader', content: [{ type: 'paragraph' }] },
          { type: 'tableHeader', content: [paragraph('Q1')] },
        ] },
        { type: 'tableRow', content: [
          { type: 'tableCell', content: [paragraph('a')] },
          { type: 'tableCell', content: [{ type: 'paragraph' }] },
        ] },
      ],
    }),
    text: '\tQ1\na\t',
  },
  {
    // A cell stays on one line: paragraphs, hard breaks and TABs inside a cell become single spaces.
    doc: doc({
      type: 'table',
      content: [{ type: 'tableRow', content: [
        { type: 'tableCell', content: [paragraph('줄1'), paragraph('줄2')] },
        { type: 'tableCell', content: [{
          type: 'paragraph',
          content: [{ type: 'text', text: 'x\ty' }, { type: 'hardBreak' }, { type: 'text', text: 'z' }],
        }] },
        { type: 'tableCell', content: [paragraph('  끝  ')] },
      ] }],
    }),
    text: '줄1 줄2\tx y z\t끝',
  },
  {
    // A table whose cells are all empty has no text: its TABs and newlines alone must not read as content.
    doc: doc({
      type: 'table',
      content: [
        { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }, { type: 'tableCell', content: [{ type: 'paragraph' }] }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }, { type: 'tableCell', content: [{ type: 'paragraph' }] }] },
      ],
    }),
    text: '',
  },
];
